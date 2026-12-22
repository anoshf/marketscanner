import { queryOptions, useQueries, useQuery } from "@tanstack/react-query";
import { newsAge } from "./cache";
import type { ScanResults } from "./StockResults";
import { useState, type ReactNode } from "react";
import { Check, Copy, Flame, Snowflake } from "lucide-react";
import { reader } from "./reader";
import { PriceSparkline } from "./PriceSparkline";

export type NewsItem = { title: string; url: string; source: string; published: number };
const sources: Record<string, string> = { "benzinga.com": "Benzinga", "stocktwits.com": "Stocktwits", "finviz.com": "Finviz" };
const newsQueue: { priority: () => number; start: () => void }[] = [];
let activeRequests = 0;

function startNewsRequests() {
  newsQueue.sort((a, b) => b.priority() - a.priority());
  while (activeRequests < 6 && newsQueue.length) {
    activeRequests++;
    newsQueue.shift()!.start();
  }
}

function queueNews<T>(priority: () => number, request: () => Promise<T>) {
  return new Promise<T>((resolve, reject) => {
    newsQueue.push({
      priority,
      start: () => {
        void request().then(resolve, reject).finally(() => {
          activeRequests--;
          startNewsRequests();
        });
      },
    });
    // Let all rows register before choosing which ticker to start first.
    if (newsQueue.length === 1) queueMicrotask(startNewsRequests);
  });
}

async function fetchNews(signal: AbortSignal, ticker: string, exchange: string | null | undefined, priority: () => number): Promise<NewsItem[]> {
  const market = ({ NMS: "NASDAQ", NGM: "NASDAQ", NCM: "NASDAQ", NYQ: "NYSE", ASE: "AMEX", PCX: "AMEX", NYSEARCA: "AMEX" } as Record<string, string>)[exchange ?? ""] ?? exchange;
  const symbol = market ? `${market}:${ticker.replace(/-/g, ".")}` : ticker;
  const url = `https://news-headlines.tradingview.com/v2/view/headlines/symbol?client=web&lang=en&symbol=${encodeURIComponent(symbol)}`;
  const json = await queueNews(priority, async () => {
    signal.throwIfAborted();
    const response = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]) });
    if (!response.ok) throw new Error("News feed unavailable.");
    const data = await response.json();
    if (!Array.isArray(data.items)) throw new Error("News feed unavailable.");
    return data;
  }).catch(async () => {
    const text = await reader(url, signal, false, priority);
    return JSON.parse(text.slice(text.indexOf("{")));
  });
  if (!Array.isArray(json.items) || !json.items.length || !json.items.some((item: { title: string; published: number; link: string }) => typeof item?.title === "string" && item.title.trim() && Number.isFinite(item.published) && typeof item.link === "string")) throw new Error("News feed unavailable.");
  return json.items.flatMap((item: { title: string; link: string; published: number; relatedSymbols?: { symbol: string }[] }) => {
    if (typeof item.title !== "string" || !Number.isFinite(item.published)
      || !item.relatedSymbols?.some(({ symbol }) => symbol.split(":").pop()?.replace(/\./g, "-") === ticker.replace(/\./g, "-"))) return [];
    try {
      const url = new URL(item.link);
      const source = sources[url.hostname.replace(/^www\./, "")];
      return source && url.protocol === "https:" ? [{ title: item.title, url: url.href, source, published: item.published * 1000 }] : [];
    } catch {
      return [];
    }
  });
}

function newsOptions(ticker: string, exchange?: string | null, turnover?: number | null) {
  return queryOptions({
    queryKey: ["news", "tradingview", exchange ?? "", ticker],
    staleTime: newsAge,
    queryFn: ({ signal }) => fetchNews(signal, ticker, exchange, () => turnover ?? -Infinity),
  });
}

function useNews(ticker: string, exchange?: string | null, turnover?: number | null) {
  const result = useQuery(newsOptions(ticker, exchange, turnover));
  return { items: result.data, error: result.isError };
}

export function useTurnoverNews(...scans: (ScanResults | undefined)[]): ScanResults | undefined {
  const base = scans.find(scan => scan !== undefined);
  const candidates = new Map<string, ScanResults["stocks"][number]>();
  for (const scan of scans) {
    for (const stock of [...(scan?.stocks ?? []), ...(scan?.price_gain_rows ?? [])]) {
      if (!candidates.has(stock.ticker) || stock.has_catalyst) candidates.set(stock.ticker, stock);
    }
  }
  const rows = [...candidates.values()];
  const results = useQueries({
    queries: rows.map(stock => newsOptions(stock.ticker, stock.exchange, stock.turnover_pct)),
  });
  if (!base) return;
  const stocks = rows.filter((stock, index) =>
    stock.has_catalyst || results[index].data?.some(isRecentHeadline));
  const pending = results.filter(result => result.isPending).length;
  const unavailable = results.filter(result => result.isError).length;
  return {
    ...base, stocks, price_gain_rows: [], match_count: stocks.length,
    candidate_count: rows.length,
    scan_note: `Headlines from the past 36 hours. ${pending ? "Checking " + pending + " tickers. " : ""}${unavailable ? "Feed unavailable for " + unavailable + " tickers." : ""}`,
  };
}

const up = /\b(?:rise[sn]?|rising|rose|rall(?:y|ies|ied)|jump\w*|surge\w*|soar\w*|climb\w*|spik\w*|gain\w*|pop\w*|up|higher)\b/i;
const down = /\b(?:fall\w*|fell|drop\w*|sink\w*|sank|slid\w*|slump\w*|plung\w*|tumbl\w*|down|lower)\b/i;
const relatedMove = /\b(?:on|after|amid|following|as|because|due to|here(?:'s| is) why|what(?:'s| is) driving)\b/i;

export function TickerTools({ ticker, name, exchange, gain, session, price, checkedAt, turnover, children }: {
  ticker: string; name: string; exchange?: string | null; gain: number | null;
  session?: "premarket" | "regular" | "afterhours" | "overnight"; price: number; checkedAt?: string; turnover?: number | null; children: ReactNode;
}) {
  const [copied, setCopied] = useState<string>();
  const { items } = useNews(ticker, exchange, turnover);
  const direction = gain === null ? 0 : Math.sign(gain);
  const article = direction && items?.find(({ title, published }) =>
    published >= Date.now() - 36 * 3_600_000 && published <= Date.now() + 300_000
    && (new RegExp(`\\b${ticker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(title)
      || (name.split(/\s/)[0].length >= 4 && title.toLowerCase().includes(name.split(/\s/)[0].toLowerCase())))
    && relatedMove.test(title) && (direction > 0 ? up.test(title) && !down.test(title) : down.test(title) && !up.test(title)));

  async function copy() {
    try {
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(ticker);
    } catch {
      const previousFocus = document.activeElement;
      const field = document.createElement("textarea");
      field.value = ticker;
      field.style.position = "fixed";
      field.style.opacity = "0";
      document.body.append(field);
      field.select();
      let success = false;
      try { success = document.execCommand("copy"); } catch { /* Clipboard permission denied. */ }
      field.remove();
      if (previousFocus instanceof HTMLElement) previousFocus.focus();
      setCopied(success ? "Copied" : "Could not copy");
      return;
    }
    setCopied("Copied");
  }

  return <div className="ticker-tools">
    <h3 className="detail-company"><strong className="stock-symbol">{ticker}</strong> <span>{name}</span></h3>
    <PriceSparkline ticker={ticker} session={session} price={price} checkedAt={checkedAt} />
    <span className="detail-actions">
      <button className="stock-provider" type="button" onClick={() => void copy()} title={copied ?? "Copy ticker"} aria-label={`Copy ${ticker}`}>
        {copied === "Copied" ? <Check size={15} /> : <Copy size={15} />}
      </button>
      {children}
    </span>
    {article && <span className={direction > 0 ? "ticker-fire" : "ticker-snow"} role="img"
      aria-label={direction > 0 ? "Recent news-linked rise" : "Recent news-linked decline"} title={article.title}>
      {direction > 0 ? <Flame size={16} /> : <Snowflake size={16} />}
    </span>}
    <span className="ticker-copy-status" role="status">{copied}</span>
  </div>;
}

export function isRecentHeadline({ published }: NewsItem) {
  return published >= Date.now() - 36 * 3_600_000 && published <= Date.now() + 300_000;
}

export function DipperSymbol({ ticker, exchange, has_catalyst, turnover_pct }: {
  ticker: string; exchange?: string | null; has_catalyst: boolean | null; turnover_pct: number | null;
}) {
  const { items } = useNews(ticker, exchange, turnover_pct);
  const marked = has_catalyst || items?.some(isRecentHeadline);
  return <span className="stock-symbol" title={marked ? "Recent news or catalyst" : undefined}>
    {marked ? "* " : ""}{ticker}
  </span>;
}

export function NewsSignal({ ticker, exchange, legacy, turnover }: { ticker: string; exchange?: string | null; legacy: boolean | null; turnover?: number | null }) {
  const { items, error } = useNews(ticker, exchange, turnover);
  if (legacy || items?.some(isRecentHeadline))
    return <>Recent headline found</>;
  if (items || legacy === false) return <>N/A</>;
  return <>{error ? "Unavailable" : "Checking news…"}</>;
}

async function finvizNews(ticker: string, signal: AbortSignal): Promise<NewsItem[]> {
  const html = await reader(`https://finviz.com/stock?t=${encodeURIComponent(ticker.replace(/\./g, "-"))}`, signal, true);
  const page = new DOMParser().parseFromString(html, "text/html");
  const articles: NewsItem[] = [];
  let day = "";
  for (const row of page.querySelectorAll("#news-table tr")) {
    const stamp = row.firstElementChild?.textContent?.trim() ?? "";
    const parts = stamp.match(/^(?:(Today|[A-Z][a-z]{2}-\d{2}-\d{2})\s+)?(\d{1,2}:\d{2})\s*(AM|PM)$/i);
    if (!parts) continue;
    if (parts[1]) day = parts[1];
    const link = row.querySelector<HTMLAnchorElement>("a.tab-link-news");
    if (!day || !link?.textContent) continue;
    const url = new URL(link.getAttribute("href") || "", "https://finviz.com");
    const source = sources[url.hostname.replace(/^www\./, "")];
    if (!source || url.protocol !== "https:" || url.pathname === "/") continue;
    const easternDate = day === "Today" ? new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York", month: "short", day: "numeric", year: "numeric",
    }).format(new Date()) : day;
    // Finviz labels its news timestamps in Eastern time.
    const approximate = Date.parse(`${easternDate} ${parts[2]} ${parts[3]} GMT-0500`);
    if (!Number.isFinite(approximate)) continue;
    const offset = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York", timeZoneName: "shortOffset",
    }).formatToParts(approximate).find(({ type }) => type === "timeZoneName")?.value;
    const published = Date.parse(`${easternDate} ${parts[2]} ${parts[3]} ${offset || "GMT-5"}`);
    if (Number.isFinite(published)) articles.push({ title: link.textContent.trim(), url: url.href, source, published });
  }
  if (!page.querySelector("#news-table tr a.tab-link-news")) throw new Error("Missing Finviz news table.");
  return articles;
}

const googleExchanges: Record<string, string> = {
  NASDAQ: "NASDAQ",
  NYSE: "NYSE",
  AMEX: "NYSEAMERICAN",
  ARCA: "NYSEARCA",
  BATS: "BATS",
  OTC: "OTCMKTS",
};

const exchangeAliases: Record<string, string> = {
  NMS: "NASDAQ", NGM: "NASDAQ", NCM: "NASDAQ", NAS: "NASDAQ",
  NYQ: "NYSE", ASE: "AMEX", NYSEAMERICAN: "AMEX", PCX: "ARCA", NYSEARCA: "ARCA",
  BTS: "BATS", PNK: "OTC", OTCMKTS: "OTC",
};

export function normalizeExchange(exchange?: string | null) {
  const market = exchange?.replace(/\s/g, "").toUpperCase() ?? "";
  return exchangeAliases[market] ?? market;
}

export function googleFinanceUrl(ticker: string, exchange?: string | null) {
  const listing = googleExchanges[normalizeExchange(exchange)];
  const symbol = ticker.replace(/-/g, ".");
  return listing
    ? `https://www.google.com/finance/quote/${encodeURIComponent(`${symbol}:${listing}`)}?hl=en`
    : `https://www.google.com/search?q=${encodeURIComponent(`site:google.com/finance/quote "${symbol}"`)}`;
}

export function StockNews({ ticker, exchange, turnover }: { ticker: string; exchange?: string | null; turnover?: number | null }) {
  const { items, error } = useNews(ticker, exchange, turnover);
  const extra = useQuery({
    queryKey: ["news", "finviz", ticker],
    staleTime: newsAge,
    queryFn: ({ signal }) => finvizNews(ticker, signal),
  });
  const additional = extra.data ?? (extra.isError ? [] : null);
  const symbol = encodeURIComponent(ticker);
  const merged = [...new Map([...(items ?? []), ...(additional ?? [])].map(item => [item.url, item])).values()];
  const recent = merged.filter(({ published }) => published >= Date.now() - 7 * 86_400_000 && published <= Date.now() + 300_000)
    .sort((a, b) => b.published - a.published).slice(0, 5);
  return <section className="detail-group stock-news">
    <h3>Recent news</h3>
    {recent?.length ? <ul>{recent.map((item) => <li key={item.url}>
      <p>{item.title}</p>
      <small>{item.source} · {new Date(item.published).toLocaleString()}</small>
      <a href={item.url} target="_blank" rel="noopener noreferrer">Read more</a>
    </li>)}</ul> : <p>{!additional || (!items && !error) ? "Loading recent news…" : error ? "The headline feed is unavailable. Browse news sources below." : "No recent stories found from the selected sources."}</p>}
    <nav aria-label={`${ticker} news sources`}>
      <a href={`https://finance.yahoo.com/quote/${encodeURIComponent(ticker.replace(/\./g, "-"))}/news/`} target="_blank" rel="noopener noreferrer">Yahoo Finance news</a>
      <a href={googleFinanceUrl(ticker, exchange)} target="_blank" rel="noopener noreferrer">Google Finance news</a>
      <a href={`https://www.benzinga.com/quote/${symbol}/news`} target="_blank" rel="noopener noreferrer">Benzinga</a>
      <a href={`https://stocktwits.com/symbol/${symbol}`} target="_blank" rel="noopener noreferrer">Stocktwits</a>
      <a href={`https://finviz.com/stock?t=${symbol}#news-table`} target="_blank" rel="noopener noreferrer">Finviz</a>
    </nav>
  </section>;
}
