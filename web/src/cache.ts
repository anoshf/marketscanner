import { dehydrate, QueryClient, type Query } from "@tanstack/react-query";
import { createAsyncStoragePersister } from "@tanstack/query-async-storage-persister";
import type { PersistedClient } from "@tanstack/react-query-persist-client";
import { createStore, get, set, del } from "idb-keyval";
import { marketClock } from "./scanner";

export const DAY = 86_400_000;
const maxAge = 10 * DAY;
const eastern = new Intl.DateTimeFormat("sv-SE", { timeZone: "America/New_York" });
export const marketDate = (time = Date.now()) => eastern.format(time);

export function extended(now = new Date()) {
  const session = marketClock(now);
  return session !== "paused" && session !== "overnight";
}

export const scanAge = () => extended() ? 20_000 : 300_000;
export const newsAge = () => extended() ? 300_000 : 900_000;

export const client = new QueryClient({
  defaultOptions: { queries: { gcTime: maxAge, retry: false, refetchIntervalInBackground: false } },
});
client.setQueryDefaults(["reference"], { staleTime: DAY });

const key = "momentum-scanner-query-cache";
const buster = "scanner-v3";
function validRows(rows: unknown) {
  return Array.isArray(rows) && rows.every(row => typeof row?.ticker === "string"
    && typeof row.name === "string" && Number.isFinite(row.price) && row.price > 0);
}

function deserialize(raw: string): PersistedClient {
  const saved: PersistedClient = JSON.parse(raw);
  if (!Number.isFinite(saved.timestamp) || !Array.isArray(saved.clientState?.queries)
    || !Array.isArray(saved.clientState.mutations)) throw new Error("Invalid cache");
  saved.clientState.queries = saved.clientState.queries.filter(({ queryKey, state }) => {
    if (!Array.isArray(queryKey) || state?.status !== "success" || !Number.isFinite(state.dataUpdatedAt)
      || Date.now() - state.dataUpdatedAt > maxAge) return false;
    const data = state.data;
    switch (queryKey[0]) {
      case "scanner": {
        // Older Gainers snapshots lack the volume and relative-volume thresholds.
        if (queryKey[1] === "gainers" && !Object.prototype.hasOwnProperty.call(queryKey[3] ?? {}, "rvol")) return false;
        const scan = data as Partial<import("./StockResults").ScanResults>;
        return Number.isFinite(Date.parse(scan?.last_scan ?? "")) && validRows(scan.stocks)
          && (scan.price_gain_rows === undefined || validRows(scan.price_gain_rows));
      }
      case "news": return Array.isArray(data) && data.every(item => typeof item?.url === "string" && item.url.startsWith("https://")
        && typeof item.title === "string" && Number.isFinite(item.published));
      case "candles": return Array.isArray(data) && data.length && data.every(p => Number.isFinite(p?.time) && Number.isFinite(p.price));
      case "reference": return !!data && typeof data === "object" && "name" in data && typeof data.name === "string" && Date.now() - state.dataUpdatedAt < DAY;
      default: return false;
    }
  });
  return saved;
}

const store = createStore("momentum-scanner", "cache");
let connection: IDBDatabase | undefined;
const storage = {
  getItem: (key: string) => get<string>(key, (mode, operation) => store(mode, objectStore => {
    connection = objectStore.transaction.db;
    return operation(objectStore);
  })),
  setItem: (key: string, value: string) => set(key, value, store),
  removeItem: (key: string) => del(key, store).catch(() => undefined),
};
const persister = createAsyncStoragePersister({ storage, key, deserialize, throttleTime: 1000 });
export const persistOptions = {
  buster, maxAge, persister,
  dehydrateOptions: {
    shouldDehydrateQuery: (q: Query) => q.state.status === "success" && q.state.data !== undefined,
    shouldDehydrateMutation: () => false,
  },
};

// Start and commit the transaction synchronously. An async persister can be
// suspended on navigation before its first await resumes.
window.addEventListener("pagehide", () => {
  if (!connection) return;
  const clientState = dehydrate(client, persistOptions.dehydrateOptions);
  if (!clientState.queries.length) return;
  try {
    const transaction = connection.transaction("cache", "readwrite");
    transaction.objectStore("cache").put(JSON.stringify({ buster, timestamp: Date.now(), clientState }), key);
    transaction.commit?.();
  } catch {
    // A browser can close its database connection before pagehide.
  }
});
