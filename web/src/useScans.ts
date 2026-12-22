import { useEffect, useState } from "react";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { gainersLimits, marketClock, scanMarket, type Config } from "./scanner";
import { marketDate, scanAge, extended, DAY, newsAge } from "./cache";
import type { ScanResults, Stock } from "./StockResults";

type View = "turnover" | "gainers" | "dipped";
function period() {
  const now = new Date();
  return { date: marketDate(now.getTime()), session: marketClock(now) };
}

// One visible-tab clock handles session boundaries and all stale observers.
export function useMarketPeriod() {
  const [current, setCurrent] = useState(period);
  const client = useQueryClient();
  useEffect(() => {
    function check() {
      if (document.hidden) return;
      const next = period();
      if (current.date !== next.date || current.session !== next.session) {
        setCurrent(next);
      } else if (extended()) {
        void client.refetchQueries({ type: "active", stale: true,
          predicate: q => Date.now() - q.state.errorUpdatedAt >= (q.queryKey[0] === "news" ? newsAge() : 20_000),
        }, { cancelRefetch: false });
      }
    }
    const timer = window.setInterval(check, 1000);
    document.addEventListener("visibilitychange", check);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [client, current]);
  return current;
}

function latest(client: QueryClient, view: View) {
  return client.getQueriesData<ScanResults>({ queryKey: ["scanner", view] })
    .map(([, data]) => data).filter(data => data?.last_scan)
    .sort((a, b) => Date.parse(b!.last_scan!) - Date.parse(a!.last_scan!))[0];
}

// Reference columns ride on the quote POST. Keep a per-listing fallback for
// incomplete rows, after screening so it cannot change membership or sorting.
function rememberReferences(client: QueryClient, scan: ScanResults) {
  type Reference = Pick<Stock, "name" | "sector" | "free_float" | "shares_outstanding" | "average_volume">;
  for (const stock of [...scan.stocks, ...(scan.price_gain_rows ?? [])]) {
    const key = ["reference", stock.exchange, stock.ticker];
    const prior = client.getQueryState<Reference>(key);
    const old = prior && Date.now() - prior.dataUpdatedAt < DAY ? prior.data : undefined;
    const { name, sector, free_float, shares_outstanding, average_volume } = stock;
    if ((!old || name !== old.name || sector !== old.sector
      || free_float !== old.free_float || shares_outstanding !== old.shares_outstanding || average_volume !== old.average_volume)
      && name !== stock.ticker && free_float != null && shares_outstanding != null) {
      client.setQueryData(key, { name, sector, free_float, shares_outstanding, average_volume });
    }
    if (old) {
      if (name === stock.ticker) stock.name = old.name;
      stock.sector ??= old.sector;
      stock.free_float ??= old.free_float;
      stock.shares_outstanding ??= old.shares_outstanding;
      stock.average_volume ??= old.average_volume;
    }
  }
  return scan;
}

export function useScan(view: View, config: Config, current: ReturnType<typeof period>) {
  const client = useQueryClient();
  const paused = current.session === "paused";
  const filters = view === "gainers" ? { ...gainersLimits, sort: "change|5" }
    : { ...config, DISABLED_SETTINGS: [...config.DISABLED_SETTINGS].sort() };
  const result = useQuery<ScanResults>({
    queryKey: ["scanner", view, current, filters],
    enabled: !paused,
    staleTime: scanAge,
    placeholderData: previous => previous ?? latest(client, view),
    queryFn: async ({ signal }) => {
      const scan = await scanMarket(config, new Date(), signal, view);
      signal.throwIfAborted();
      return rememberReferences(client, scan);
    },
  });
  const data: ScanResults | undefined = paused ? {
    stocks: [], last_scan: null, ...result.data, session: "paused",
    scan_note: "US stock scanning resumes Sunday at 8 p.m. Eastern.",
  } : result.data ?? (result.isError ? latest(client, view) : undefined);
  return { data, error: result.error?.message, fetching: result.isFetching };
}
