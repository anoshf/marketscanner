import type { ScanResults, Stock } from "./StockResults";

export const defaults = {
  MIN_PRICE: 2,
  MAX_PRICE: 20,
  MIN_DAY_CHANGE_PCT: 15,
  MIN_VOLUME: 1_000_000,
  MIN_REL_VOLUME: 5,
  MAX_FREE_FLOAT: 20_000_000,
  MIN_TURNOVER_PCT: 20,
  SUPPORT_TOLERANCE_PCT: 0.015,
  SCAN_INTERVAL_SEC: 60,
};

export type NumericSetting = keyof typeof defaults;
const numericSettings = Object.keys(defaults) as NumericSetting[];
export type Config = typeof defaults & { DISABLED_SETTINGS: NumericSetting[] };

const initial: Config = {
  ...defaults, MIN_PRICE: 1, MAX_PRICE: 1500,
  DISABLED_SETTINGS: [],
};
export const settingsKey = "momentum-scanner-settings-v1";

export function validate(config: Config) {
  if (!numericSettings.every((key) => Number.isFinite(config[key]) && config[key] >= 0))
    throw new Error("Settings must be finite, nonnegative numbers.");
  if (!config.MIN_PRICE || !config.MAX_PRICE) throw new Error("Price limits must be positive.");
  if (!config.DISABLED_SETTINGS.some((key) => key === "MIN_PRICE" || key === "MAX_PRICE") && config.MAX_PRICE <= config.MIN_PRICE)
    throw new Error("Maximum price must be greater than minimum price.");
  if (!Number.isSafeInteger(config.MAX_FREE_FLOAT) || config.MAX_FREE_FLOAT < 1)
    throw new Error("Maximum free float must be a positive whole number.");
  if (!Number.isSafeInteger(config.MIN_VOLUME))
    throw new Error("Minimum volume must be a whole number of shares.");
  if (config.SCAN_INTERVAL_SEC < 1 || config.SCAN_INTERVAL_SEC > 86_400)
    throw new Error("Scan interval must be between 1 and 86,400 seconds.");
  if (config.SUPPORT_TOLERANCE_PCT > 1) throw new Error("Support tolerance must be between 0 and 1.");
  return config;
}

export function loadConfig(): Config {
  try {
    const raw = JSON.parse(localStorage.getItem(settingsKey) ?? "null");
    if (raw && Array.isArray(raw.DISABLED_SETTINGS)) {
      const config = {
        ...initial,
        DISABLED_SETTINGS: numericSettings.filter((key) => raw.DISABLED_SETTINGS.includes(key)),
      };
      for (const key of numericSettings) {
        if (Object.prototype.hasOwnProperty.call(raw, key)) config[key] = raw[key];
      }
      return validate(config);
    }
  } catch {
    return initial;
  }
  return initial;
}

const eastern = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
type Session = NonNullable<Stock["session"]>;

export function marketClock(now: Date) {
  const date = Object.fromEntries(eastern.formatToParts(now).map(({ type, value }) => [type, value]));
  const minute = Number(date.hour) * 60 + Number(date.minute);
  let session: Session | "paused" = "paused";
  if (date.weekday !== "Sat" && date.weekday !== "Sun") {
    if (minute >= 240 && minute < 570) session = "premarket";
    if (minute >= 570 && minute < 960) session = "regular";
    if (minute >= 960 && minute < 1200) session = "afterhours";
  }
  return session;
}

const columns = [
  "name", "description", "close", "change", "volume", "average_volume_90d_calc",
  "float_shares_outstanding", "total_shares_outstanding_fundamental", "market_cap_basic",
  "open", "high", "low", "postmarket_close", "postmarket_change", "premarket_close", "premarket_change",
  "change|5", "low|5", "low|1W", "change_abs", "postmarket_volume", "premarket_volume",
  "update_mode",
] as const;
type Column = typeof columns[number];
type ScreenerRow = { s: string; d: unknown[] };
const finite = (value: unknown): number | null => typeof value === "number" && Number.isFinite(value) ? value : null;

export async function scanMarket(config: Config, now: Date, signal: AbortSignal): Promise<ScanResults> {
  const session = marketClock(now);
  if (session === "paused") {
    return { stocks: [], last_scan: null, session, scan_note: "TradingView coverage runs from 4 a.m. to 8 p.m. Eastern on weekdays." };
  }

  const enabled = (key: NumericSetting) => !config.DISABLED_SETTINGS.includes(key);
  const gainField = session === "regular" ? "change" : session === "premarket" ? "premarket_change" : "postmarket_change";
  const priceField = session === "regular" ? "close" : session === "premarket" ? "premarket_close" : "postmarket_close";
  const filters = [
    { left: "is_primary", operation: "equal", right: true },
    { left: priceField, operation: "greater", right: 0 },
  ] as { left: string; operation: string; right: number | boolean }[];
  if (enabled("MIN_PRICE")) filters.push({ left: priceField, operation: "egreater", right: config.MIN_PRICE });
  if (enabled("MAX_PRICE")) filters.push({ left: priceField, operation: "eless", right: config.MAX_PRICE });
  if (enabled("MIN_DAY_CHANGE_PCT")) filters.push({ left: gainField, operation: "egreater", right: config.MIN_DAY_CHANGE_PCT });

  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener("abort", abort, { once: true });
  if (signal.aborted) abort();
  const timeout = window.setTimeout(abort, 15_000);
  let rows: ScreenerRow[];
  try {
    const response = await fetch("https://scanner.tradingview.com/america/scan", {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: JSON.stringify({
        columns, filter: filters, range: [0, 100],
        sort: { sortBy: enabled("MIN_DAY_CHANGE_PCT") ? gainField : "volume", sortOrder: "desc" },
      }),
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`TradingView returned HTTP ${response.status}.`);
    const body = await response.json();
    if (!Array.isArray(body.data)) throw new Error("TradingView returned an unexpected response.");
    rows = body.data;
  } finally {
    window.clearTimeout(timeout);
    signal.removeEventListener("abort", abort);
  }

  const checkedAt = new Date().toISOString();
  const stocks: Stock[] = [];
  const priceGain: Stock[] = [];
  let delayed = false;
  for (const row of rows) {
    if (typeof row?.s !== "string" || !Array.isArray(row.d)) continue;
    const values = Object.fromEntries(columns.map((key, index) => [key, row.d[index]]));
    const number = (key: Column) => finite(values[key]);
    const ticker = typeof values.name === "string" ? values.name : row.s.slice(row.s.lastIndexOf(":") + 1);
    const price = number(priceField);
    const gain = number(gainField);
    if (price === null || price <= 0 || (enabled("MIN_PRICE") && price < config.MIN_PRICE)
      || (enabled("MAX_PRICE") && price > config.MAX_PRICE)
      || (enabled("MIN_DAY_CHANGE_PCT") && (gain === null || gain < config.MIN_DAY_CHANGE_PCT))) continue;

    const volume = number(session === "regular" ? "volume" : session === "premarket" ? "premarket_volume" : "postmarket_volume");
    if (enabled("MIN_VOLUME") && (volume === null || volume < config.MIN_VOLUME)) continue;
    const average = number("average_volume_90d_calc");
    const float = number("float_shares_outstanding");
    const shares = number("total_shares_outstanding_fundamental") || float;
    const relative = volume !== null && average ? volume / average : null;
    const turnover = volume !== null && shares ? volume / shares * 100 : null;
    const floatTurnover = volume !== null && float ? volume / float * 100 : null;
    const recentLow = number("low|5");
    const change5 = number("change|5");
    const supportChecked = session === "regular" && recentLow !== null && change5 !== null;
    const support = supportChecked && change5 > 0 && price > recentLow
      ? ([["Session low", number("low")], ["Weekly low", number("low|1W")]] as const)
        .find(([, level]) => level !== null && level > 0 && Math.abs(recentLow - level) / level <= config.SUPPORT_TOLERANCE_PCT)
      : undefined;
    const close = number("close");
    const change = number("change_abs");
    delayed ||= typeof values.update_mode === "string" && values.update_mode.startsWith("delayed");
    const stock: Stock = {
      ticker, exchange: row.s.split(":")[0], name: typeof values.description === "string" ? values.description : ticker,
      price, day_change_pct: gain, session, checked_at: checkedAt, volume, average_volume: average,
      rel_volume: relative, free_float: float, turnover_pct: turnover, market_cap: number("market_cap_basic"),
      regular_change_pct: number("change"), regular_change: change,
      prior_close: close !== null && change !== null ? close - change : null,
      open: number("open"), high: number("high"), low: number("low"),
      afterhours_price: number("postmarket_close"), afterhours_change_pct: number("postmarket_change"),
      bounced_off: support?.[0] ?? null, support_checked: supportChecked, has_catalyst: null,
    };
    priceGain.push(stock);
    if (enabled("MIN_REL_VOLUME") && (relative === null || relative < config.MIN_REL_VOLUME)) continue;
    if (enabled("MAX_FREE_FLOAT") && (!float || float >= config.MAX_FREE_FLOAT)) continue;
    if (enabled("MIN_TURNOVER_PCT") && ![turnover, floatTurnover].some((value) => value !== null && value >= config.MIN_TURNOVER_PCT)) continue;
    if (enabled("SUPPORT_TOLERANCE_PCT") && !support) continue;
    stocks.push({ ...stock, matched_at: checkedAt });
  }
  const note = session === "regular"
    ? "Support uses the current five-minute bar and session or weekly lows."
    : "Support bounce data is unavailable in extended hours. Turn off that filter to see full matches.";
  return {
    stocks, last_scan: checkedAt, session, candidate_count: priceGain.length,
    match_count: stocks.length, price_gain_rows: priceGain,
    scan_note: `TradingView screener snapshots. ${delayed ? "Some quotes are delayed. " : ""}${note}`,
  };
}
