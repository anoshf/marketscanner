import type { ScanResults, Stock } from "./StockResults";
import { reader } from "./reader";

export const defaults = {
  MIN_PRICE: 2,
  MAX_PRICE: 20,
  MIN_DAY_CHANGE_PCT: 10,
  MIN_VOLUME: 1_000_000,
  MIN_REL_VOLUME: 5,
  MAX_FREE_FLOAT: 20_000_000,
  MIN_TURNOVER_PCT: 20,
  SUPPORT_TOLERANCE_PCT: 0.015,
  SCAN_INTERVAL_SEC: 15,
};

export const gainersLimits = { cap: 50_000_000_000, volume: 10_000_000, rvol: 3 } as const;
export type ScanTab = "turnover" | "news" | "gainers" | "dipped";
export type NumericSetting = keyof typeof defaults;
const numericSettings = Object.keys(defaults) as NumericSetting[];
export type Config = typeof defaults & { DISABLED_SETTINGS: NumericSetting[] };

const initial: Config = {
  ...defaults,
  MAX_PRICE: 500,
  MIN_VOLUME: 500_000,
  DISABLED_SETTINGS: ["MIN_VOLUME", "MAX_FREE_FLOAT", "MIN_TURNOVER_PCT"],
};
export const settingsKey = "momentum-scanner-settings-v2";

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
  const weekdays = ["Mon", "Tue", "Wed", "Thu", "Fri"];
  if ((weekdays.includes(date.weekday) && minute < 240)
    || (["Sun", "Mon", "Tue", "Wed", "Thu"].includes(date.weekday) && minute >= 1200)) return "overnight";
  if (weekdays.includes(date.weekday)) {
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
  "premarket_open", "premarket_high", "premarket_low", "postmarket_open", "postmarket_high", "postmarket_low",
  "update_mode",
  "sector", "AnalystRating.tr", "EMA20", "RSI", "price_earnings_ttm",
  "earnings_per_share_diluted_ttm", "earnings_per_share_diluted_yoy_growth_ttm", "dividends_yield_current",
] as const;
type Column = typeof columns[number];
type ScreenerRow = { s: string; d: unknown[] };
const finite = (value: unknown): number | null => typeof value === "number" && Number.isFinite(value) ? value : null;

type OvernightQuote = { ticker: string; name: string; price: number; gain: number; volume: number };

function quoteNumber(text: string) {
  const match = text.trim().replace(/[$,%]/g, "").replace(/−/g, "-").match(/^([+-]?\d+(?:\.\d+)?)([KMB])?$/);
  if (!match) return NaN;
  const scale = { K: 1_000, M: 1_000_000, B: 1_000_000_000 };
  return Number(match[1]) * (scale[match[2] as keyof typeof scale] ?? 1);
}

// Different scan views can compile to the same POST. Cancel the shared transport
// only when the last TanStack observer has stopped waiting for it.
const requests = new Map<string, { promise: Promise<unknown>; controller: AbortController; users: number }>();
async function shared<T>(key: string, signal: AbortSignal, load: (signal: AbortSignal) => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  let request = requests.get(key);
  if (!request) {
    const controller = new AbortController();
    request = { controller, users: 0, promise: load(controller.signal) };
    requests.set(key, request);
  }
  const entry = request;
  entry.users++;
  const release = () => {
    if (--entry.users === 0) {
      requests.delete(key);
      entry.controller.abort();
    }
  };
  signal.addEventListener("abort", release, { once: true });
  try {
    const result = await entry.promise;
    signal.throwIfAborted();
    return result as T;
  } finally {
    signal.removeEventListener("abort", release);
    if (!signal.aborted) release();
  }
}

async function overnightQuotes(signal: AbortSignal) {
  const boards = await Promise.allSettled(["gainers", "losers", "most-active"].map(async ranking => {
    const url = `https://www.finsuba.com/us-stocks/leaderboards/overnight-${ranking}-today/`;
    const html = await reader(url, signal, true, true);
    const page = new DOMParser().parseFromString(html, "text/html");
    const headers = [...page.querySelectorAll(".leaderboardHeaderRow > div")].map(cell => cell.textContent?.trim());
    if (!headers.includes("Price") || !headers.includes("Volume") || !headers.includes("Change %"))
      throw new Error("Unexpected overnight leaderboard format.");
    return [...page.querySelectorAll(".leaderboardRow")].flatMap(row => {
      const ticker = row.querySelector(".leaderboardTicker")?.textContent?.trim();
      const cells = [...row.children].map(cell => cell.textContent?.trim() || "");
      const price = quoteNumber(cells[headers.indexOf("Price")] ?? "");
      const gain = quoteNumber(cells[headers.indexOf("Change %")] ?? "");
      const volume = Math.round(quoteNumber(cells[headers.indexOf("Volume")] ?? ""));
      if (!ticker || price <= 0 || ![price, gain, volume].every(Number.isFinite)) return [];
      return [{ ticker, price, gain, volume, name: row.querySelector(".leaderboardName")?.textContent?.trim() || ticker }];
    });
  }));
  if (signal.aborted) throw signal.reason;
  if (boards.every(board => board.status === "rejected")) throw new Error("The overnight data feed is unavailable.");
  const quotes = new Map<string, OvernightQuote>();
  for (const board of boards) {
    if (board.status === "fulfilled") for (const quote of board.value) quotes.set(quote.ticker.replace(/\./g, "-"), quote);
  }
  if (!quotes.size) throw new Error("No valid overnight quotes.");
  return quotes;
}

type TickPoint = { time: number; price: number };
const sessionTicks = new Map<string, TickPoint[]>();

function recordTick(session: Session, ticker: string, price: number, nowMs: number) {
  const key = `${session}:${ticker}`;
  const cutoff = nowMs - 15 * 60_000;
  const ticks = (sessionTicks.get(key) ?? []).filter((point) => point.time >= cutoff);
  if (!ticks.length || ticks[ticks.length - 1].price !== price || nowMs - ticks[ticks.length - 1].time >= 10_000) {
    ticks.push({ time: nowMs, price });
  }
  if (sessionTicks.size > 2000) sessionTicks.delete(sessionTicks.keys().next().value!);
  sessionTicks.set(key, ticks);
  return ticks;
}

function deriveTickSignals(ticks: TickPoint[], nowMs: number) {
  const window5m = ticks.filter((point) => point.time >= nowMs - 5 * 60_000);
  const trend5m = window5m.length >= 2 && window5m[window5m.length - 1].price !== window5m[0].price
    ? window5m[window5m.length - 1].price - window5m[0].price
    : null;
  // Extended sessions need a full five-minute history, allowing for polling jitter.
  const target = nowMs - 5 * 60_000;
  const baseline = ticks.slice().reverse().find(point => point.time <= target);
  const trend5mPct = baseline && baseline.price > 0 && target - baseline.time <= 30_000
    ? (ticks[ticks.length - 1].price - baseline.price) / baseline.price * 100
    : null;
  const minPrice = ticks.length ? Math.min(...ticks.map((point) => point.price)) : null;
  return { trend5m, trend5mPct, minPrice };
}

async function screener(body: object, signal: AbortSignal): Promise<ScreenerRow[]> {
  const payload = JSON.stringify({ columns, ...body });
  return shared(payload, signal, async signal => {
    const response = await fetch("https://scanner.tradingview.com/america/scan", {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: payload,
      signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    });
    if (!response.ok) throw new Error(`TradingView returned HTTP ${response.status}.`);
    const result = await response.json();
    if (!Array.isArray(result.data)) throw new Error("TradingView returned an unexpected response.");
    if (!result.data.length || !result.data.every((row: ScreenerRow) =>
      typeof row?.s === "string" && Array.isArray(row.d) && row.d.length >= columns.length
        && typeof row.d[0] === "string" && row.d[0].trim())) throw new Error("No valid scanner rows.");
    return result.data;
  });
}

export async function scanMarket(config: Config, now: Date, signal: AbortSignal, tab: Exclude<ScanTab, "news"> = "turnover"): Promise<ScanResults> {
  const currentSession = marketClock(now);
  const dippers = tab === "dipped";
  const gainers = tab === "gainers";
  const session = dippers && currentSession !== "paused" ? "regular" : currentSession;
  if (session === "paused") {
    return { stocks: [], last_scan: null, session, scan_note: "US stock scanning resumes Sunday at 8 p.m. Eastern." };
  }

  const enabled = (key: NumericSetting) => !gainers && !config.DISABLED_SETTINGS.includes(key);
  const gainField = session === "regular" ? "change" : session === "premarket" ? "premarket_change" : "postmarket_change";
  const priceField = session === "regular" ? "close" : session === "premarket" ? "premarket_close" : "postmarket_close";
  const volumeField = session === "regular" ? "volume" : session === "premarket" ? "premarket_volume" : "postmarket_volume";
  const minPrice = enabled("MIN_PRICE") ? config.MIN_PRICE : 0;
  const maxPrice = enabled("MAX_PRICE") ? config.MAX_PRICE : Infinity;
  let rows: ScreenerRow[];
  const overnight = session === "overnight" ? await shared("overnight", signal, overnightQuotes) : null;
  if (overnight) {
    const names = [...overnight.values()].map(({ ticker }) => ticker.replace(/-/g, "."));
    const details = names.length ? await screener({
      filter: [{ left: "is_primary", operation: "equal", right: true }, { left: "name", operation: "in_range", right: names }],
      range: [0, names.length],
    }, signal) : [];
    const byTicker = new Map(details.map(row => [String(row.d[0]).replace(/\./g, "-"), row]));
    rows = [...overnight].map(([key, quote]) => byTicker.get(key) ?? { s: quote.ticker, d: [quote.ticker, quote.name] });
  } else {
    const filters: { left: string; operation: string; right: number | boolean }[] = [
      { left: "is_primary", operation: "equal", right: true },
      { left: priceField, operation: "greater", right: 0 },
    ];
    if (dippers) filters.push({ left: "low", operation: "greater", right: 0 });
    if (minPrice > 0) filters.push({ left: priceField, operation: "egreater", right: minPrice });
    if (Number.isFinite(maxPrice)) filters.push({ left: priceField, operation: "eless", right: maxPrice });
    if (enabled("MIN_DAY_CHANGE_PCT")) filters.push({ left: gainField, operation: "egreater", right: config.MIN_DAY_CHANGE_PCT });
    if (gainers) filters.push(
      { left: "market_cap_basic", operation: "greater", right: gainersLimits.cap },
      { left: volumeField, operation: "egreater", right: gainersLimits.volume },
    );
    if (enabled("MIN_VOLUME")) filters.push({ left: volumeField, operation: "egreater", right: config.MIN_VOLUME });
    const sortBy = gainers ? "change|5" : enabled("MIN_DAY_CHANGE_PCT") ? gainField : volumeField;
    rows = await screener({
      filter: filters, range: [0, dippers || gainers ? 10000 : 100],
      sort: { sortBy, sortOrder: "desc" },
    }, signal);
  }

  if (!overnight && !rows.some(row => (finite(row.d[columns.indexOf(priceField)]) ?? 0) > 0))
    throw new Error("No valid scanner prices.");
  const checkedAtDate = new Date();
  const checkedAtMs = checkedAtDate.getTime();
  const checkedAt = checkedAtDate.toISOString();
  const stocks: Stock[] = [];
  const priceGain: Stock[] = [];
  let delayed = false;
  for (const row of rows) {
    if (typeof row?.s !== "string" || !Array.isArray(row.d)) continue;
    const values = Object.fromEntries(columns.map((key, index) => [key, row.d[index]]));
    const number = (key: Column) => finite(values[key]);
    const ticker = typeof values.name === "string" ? values.name : row.s.slice(row.s.lastIndexOf(":") + 1);
    if (gainers && (number("market_cap_basic") ?? 0) <= gainersLimits.cap) continue;
    const overnightQuote = overnight?.get(ticker.replace(/\./g, "-"));
    const price = overnightQuote?.price ?? number(priceField);
    const gain = overnightQuote?.gain ?? number(gainField);
    if (price === null || price <= 0 || price < minPrice || price > maxPrice
      || (enabled("MIN_DAY_CHANGE_PCT") && (gain === null || gain < config.MIN_DAY_CHANGE_PCT))) continue;

    const volume = overnightQuote?.volume ?? number(volumeField);
    if (enabled("MIN_VOLUME") && (volume === null || volume < config.MIN_VOLUME)) continue;
    const ticks = dippers ? [] : recordTick(session, ticker, price, checkedAtMs);
    const { trend5m, trend5mPct, minPrice: tickMinPrice } = deriveTickSignals(ticks, checkedAtMs);
    const average = number("average_volume_90d_calc");
    const float = number("float_shares_outstanding");
    const shares = number("total_shares_outstanding_fundamental") || float;
    const relative = volume !== null && average ? volume / average : null;
    if (gainers && (volume === null || volume < gainersLimits.volume
      || relative === null || relative < gainersLimits.rvol)) continue;
    const turnover = volume !== null && shares ? volume / shares * 100 : null;
    const floatTurnover = volume !== null && float ? volume / float * 100 : null;
    const recentLow = number("low|5");
    const change5 = number("change|5");
    const sessionOpen = session === "regular"
      ? number("open")
      : session === "premarket"
      ? number("premarket_open")
      : session === "afterhours"
      ? number("postmarket_open")
      : null;
    const extendedLow = session === "premarket"
      ? number("premarket_low")
      : session === "afterhours"
      ? number("postmarket_low")
      : tickMinPrice;
    const dailyLow = number("low");
    if (dippers && (dailyLow === null || dailyLow <= 0 || dailyLow > price)) continue;
    const weeklyLow = number("low|1W");
    const supportChecked = session === "regular" && recentLow !== null && change5 !== null;
    const supportTolerance = gainers ? defaults.SUPPORT_TOLERANCE_PCT : config.SUPPORT_TOLERANCE_PCT;
    let support: readonly [string, number | null] | undefined;
    if (supportChecked && change5 > 0 && price > recentLow) {
      support = ([["Session low", dailyLow], ["Weekly low", weeklyLow]] as const)
        .find(([, level]) => level !== null && level > 0 && Math.abs(recentLow - level) / level <= supportTolerance);
    } else if (session !== "regular") {
      const lowRef = extendedLow !== null && extendedLow > 0 && price > extendedLow ? extendedLow : null;
      const bounceUp = trend5m !== null ? trend5m > 0 : (sessionOpen !== null ? price > sessionOpen : (gain !== null && gain > 0));
      if (bounceUp) {
        const levels = [
          ["Daily low", dailyLow] as const,
          ["Weekly low", weeklyLow] as const,
        ];
        const anchor = lowRef ?? price;
        support = levels.find(([, level]) => level !== null && level > 0
          && price > level && Math.abs(anchor - level) / level <= supportTolerance);
      }
    }
    const close = number("close");
    const regularGain = number("change");
    const change = number("change_abs") ?? (close !== null && regularGain !== null && regularGain > -100
      ? close - close / (1 + regularGain / 100) : null);
    delayed ||= typeof values.update_mode === "string" && values.update_mode.startsWith("delayed");
    const stock: Stock = {
      ticker, exchange: row.s.includes(":") ? row.s.split(":")[0] : null, name: typeof values.description === "string" ? values.description : ticker,
      distance_pct: dippers && dailyLow ? (price - dailyLow) / dailyLow * 100 : undefined,
      price, day_change_pct: gain, change_5m_pct: session === "regular" ? change5 : trend5mPct, session, checked_at: checkedAt, volume, average_volume: average,
      rel_volume: relative, free_float: float, shares_outstanding: number("total_shares_outstanding_fundamental"), turnover_pct: turnover, market_cap: number("market_cap_basic"),
      sector: typeof values.sector === "string" ? values.sector : null,
      analyst_rating: typeof values["AnalystRating.tr"] === "string" ? values["AnalystRating.tr"] : null,
      ema_20: number("EMA20"),
      rsi_14: number("RSI"),
      pe_ttm: number("price_earnings_ttm"),
      eps_diluted_ttm: number("earnings_per_share_diluted_ttm"),
      eps_diluted_growth_pct: number("earnings_per_share_diluted_yoy_growth_ttm"),
      dividend_yield_pct: number("dividends_yield_current"),
      regular_change_pct: regularGain, regular_change: change,
      prior_close: close !== null && change !== null ? close - change : null,
      open: number("open"), high: number("high"), low: number("low"),
      afterhours_price: number("postmarket_close"), afterhours_change_pct: number("postmarket_change"),
      bounced_off: support?.[0] ?? null, support_checked: supportChecked || Boolean(support), has_catalyst: null,
    };
    if (!gainers) {
      if (!dippers) priceGain.push(stock);
      if (enabled("MIN_REL_VOLUME") && (relative === null || relative < config.MIN_REL_VOLUME)) continue;
      if (enabled("MAX_FREE_FLOAT") && (!float || float >= config.MAX_FREE_FLOAT)) continue;
      if (enabled("MIN_TURNOVER_PCT") && ![turnover, floatTurnover].some((value) => value !== null && value >= config.MIN_TURNOVER_PCT)) continue;
      if (enabled("SUPPORT_TOLERANCE_PCT") && supportChecked && !support) continue;
    } else if ((stock.change_5m_pct ?? 0) <= 0) continue;
    stocks.push({ ...stock, matched_at: checkedAt });
  }
  if (tab === "turnover") {
    stocks.sort((a, b) => (b.turnover_pct ?? -Infinity) - (a.turnover_pct ?? -Infinity) || (b.day_change_pct ?? -Infinity) - (a.day_change_pct ?? -Infinity));
  } else if (tab === "gainers") {
    stocks.sort((a, b) => b.change_5m_pct! - a.change_5m_pct! || a.ticker.localeCompare(b.ticker));
    return {
      stocks, last_scan: checkedAt, session, match_count: stocks.length,
      scan_note: `${delayed ? "Some quotes are delayed. " : ""}Market cap above $50B · RVOL ≥ 3× · Volume ≥ 10M · Positive 5-minute change, highest first.${session === "regular" ? "" : " Requires five minutes of observed prices."}`,
    };
  } else if (dippers) {
    stocks.sort((a, b) => a.distance_pct! - b.distance_pct! || a.ticker.localeCompare(b.ticker));
    const ranked = stocks.slice(0, 100);
    const period = currentSession === "regular" ? "Since the 9:30 a.m. ET open" : "Latest regular session at close";
    return {
      stocks: ranked, last_scan: checkedAt, session, candidate_count: stocks.length, match_count: ranked.length,
      scan_note: `${delayed ? "Some quotes are delayed. " : ""}${period} · Closest 100 matching stocks by % above daily low · * Recent news or catalyst`,
    };
  }
  const note = session === "overnight"
    ? "Overnight session active (8 p.m.–4 a.m. ET). Quotes come from overnight leaderboards with TradingView fundamentals and live scan momentum."
    : session === "regular"
    ? "Regular session active. Support uses 5-minute bars and session or weekly lows."
    : `${session === "premarket" ? "Premarket" : "After-hours"} session active. Uses extended-hours quotes, session/weekly lows, and live scan momentum.`;
  return {
    stocks, last_scan: checkedAt, session, candidate_count: priceGain.length,
    match_count: stocks.length, price_gain_rows: priceGain,
    scan_note: `${delayed ? "Some quotes are delayed. " : ""}${note}`,
  };
}
