import { Fragment, useState, type ReactNode } from "react";
import { Activity, ArrowDown, ArrowUp, ChevronDown, ChevronsUpDown, Search } from "lucide-react";

import benzingaLogo from "./provider-icons/benzinga.png";
import finvizLogo from "./provider-icons/finviz.png";
import googleLogo from "./provider-icons/google.ico";
import ibkrLogo from "./provider-icons/ibkr.ico";
import stockAnalysisLogo from "./provider-icons/stockanalysis.png";
import stocktwitsLogo from "./provider-icons/stocktwits.png";
import tradingViewLogo from "./provider-icons/tradingview.ico";
import webullLogo from "./provider-icons/webull.png";
import yahooLogo from "./provider-icons/yahoo.png";

import { NewsSignal, StockNews, TickerTools } from "./stockNews";

type Session = "regular" | "afterhours" | "premarket" | "overnight";

type Stock = {
  ticker: string;
  exchange?: string | null;
  name: string;
  price: number;
  day_change_pct: number | null;
  regular_change_pct?: number | null;
  regular_change?: number | null;
  prior_close?: number | null;
  afterhours_price?: number | null;
  afterhours_change_pct?: number | null;
  volume?: number | null;
  market_cap?: number | null;
  open?: number | null;
  high?: number | null;
  low?: number | null;
  avg_vol_3m?: number | null;
  average_volume?: number | null;
  session?: Session;
  rel_volume: number | null;
  free_float: number | null;
  turnover_pct: number | null;
  bounced_off: string | null;
  support_checked?: boolean;
  has_catalyst: boolean | null;
  catalyst_headline?: string;
  matched_at?: string;
  checked_at?: string;
};

export type ScanResults = {
  stocks: Stock[];
  last_scan: string | null;
  candidate_count?: number;
  match_count?: number;
  session?: Session | "paused" | null;
  scan_note?: string | null;
  price_gain_rows?: Stock[];
  alert_delivery?: Partial<Record<"SLACK_ENABLED" | "SMS_ENABLED" | "EMAIL_ENABLED", "accepted" | "failed">>;
};

const numberFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
const compactFormat = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 2 });

const priceFormat = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 });
const formatPrice = (value: number | null | undefined) => value == null ? "Unavailable" : `$${priceFormat.format(value)}`;
const formatVolume = (value: number | null | undefined) => value == null ? "Unavailable" : compactFormat.format(value);

function Change({ value, suffix = "%" }: { value?: number | null; suffix?: string }) {
  if (value == null) return <>Unavailable</>;
  return <span className={value >= 0 ? "positive" : "negative"}>
    {value > 0 ? "+" : ""}{suffix === "%" ? numberFormat.format(value) : priceFormat.format(value)}{suffix}
  </span>;
}

const sessionLabels = { regular: "Regular hours", afterhours: "After hours", premarket: "Premarket", overnight: "Overnight" };
const formatPercent = (value: number | null | undefined) => value == null ? "Unavailable" : `${numberFormat.format(value)}%`;
const formatTime = (value: string | undefined) => value ? new Date(value).toLocaleTimeString() : "Unavailable";

type Column = {
  label: string;
  text?: boolean;
  render: (stock: Stock) => ReactNode;
};

const exchanges: Record<string, { google: string; tradingView: string; webull: string }> = {
  NASDAQ: { google: "NASDAQ", tradingView: "NASDAQ", webull: "nasdaq" },
  NYSE: { google: "NYSE", tradingView: "NYSE", webull: "nyse" },
  AMEX: { google: "NYSEAMERICAN", tradingView: "AMEX", webull: "amex" },
  ARCA: { google: "NYSEARCA", tradingView: "AMEX", webull: "nysearca" },
  BATS: { google: "BATS", tradingView: "CBOE", webull: "bats" },
  OTC: { google: "OTCMKTS", tradingView: "OTC", webull: "otcmkts" },
};

const exchangeAliases: Record<string, string> = {
  NMS: "NASDAQ", NGM: "NASDAQ", NCM: "NASDAQ", NAS: "NASDAQ",
  NYQ: "NYSE", ASE: "AMEX", NYSEAMERICAN: "AMEX", PCX: "ARCA", NYSEARCA: "ARCA",
  BTS: "BATS", PNK: "OTC", OTCMKTS: "OTC",
};

function TickerLinks({ ticker, name, exchange, day_change_pct, session, price, checked_at, matched_at }: Stock) {
  const market = exchange?.replace(/\s/g, "").toUpperCase() ?? "";
  const listing = exchanges[exchangeAliases[market] ?? market];
  const symbol = encodeURIComponent(ticker.replace(/\./g, "-"));
  const classSymbol = ticker.replace(/-/g, ".");
  const webullTicker = encodeURIComponent(ticker.toLowerCase().replace(/\./g, "-"));
  const ibkrTicker = encodeURIComponent(classSymbol.replace(/\./g, " "));
  const links = [
    { name: "Webull", icon: webullLogo, href: listing
      ? `https://www.webull.com/quote/${listing.webull}-${webullTicker}`
      : `https://www.google.com/search?q=${encodeURIComponent(`site:webull.com/quote/ "${ticker}"`)}` },
    { name: "Interactive Brokers", icon: ibkrLogo,
      href: `https://www.interactivebrokers.com/en/trading/products-exchanges.php#/products/${ibkrTicker}?product=STK&region=US` },
    { name: "Yahoo Finance", icon: yahooLogo, href: `https://finance.yahoo.com/quote/${symbol}/` },
    { name: "Google Finance", icon: googleLogo, href: listing
      ? `https://www.google.com/finance/quote/${encodeURIComponent(`${classSymbol}:${listing.google}`)}?hl=en`
      : `https://www.google.com/search?q=${encodeURIComponent(`${ticker} stock Google Finance`)}` },
    { name: "Benzinga", icon: benzingaLogo, href: `https://www.benzinga.com/quote/${symbol}` },
    { name: "Stock Analysis", icon: stockAnalysisLogo,
      href: `https://stockanalysis.com/stocks/${encodeURIComponent(classSymbol.toLowerCase())}/` },
    { name: "Stocktwits", icon: stocktwitsLogo, href: `https://stocktwits.com/symbol/${encodeURIComponent(classSymbol)}` },
    { name: "Finviz", icon: finvizLogo, href: `https://finviz.com/stock?t=${symbol}` },
    { name: "TradingView", icon: tradingViewLogo, href:
      `https://www.tradingview.com/chart/?symbol=${encodeURIComponent(listing ? `${listing.tradingView}:${classSymbol}` : classSymbol)}` },
  ];
  return (
    <span className="stock-heading">
      <TickerTools ticker={ticker} name={name} exchange={exchange} gain={day_change_pct}
        session={session} price={price} checkedAt={matched_at ?? checked_at} />
      {links.map(({ name, icon, href }) => (
        <a key={name} className="stock-provider" href={href} target="_blank" rel="noopener noreferrer"
          aria-label={`${ticker} on ${name} (opens in a new tab)`} title={name}>
          <img src={icon} alt="" width={15} height={15} />
        </a>
      ))}
    </span>
  );
}

const stockColumns = {
  ticker: { label: "Symbol", text: true, render: (stock) => <TickerLinks {...stock} /> },
  name: { label: "Name", text: true, render: (stock) => stock.name },
  price: { label: "Price", render: (stock) => formatPrice(stock.price) },
  day_change_pct: { label: "Session change", render: (stock) => (
    <>
      <Change value={stock.day_change_pct} />
      {stock.session && <div className="session-name">{sessionLabels[stock.session]}</div>}
    </>
  ) },
  regular_change_pct: { label: "Regular change %", render: (stock) => <Change value={stock.regular_change_pct} /> },
  regular_change: { label: "Regular change $", render: (stock) => <Change value={stock.regular_change} suffix="" /> },
  prior_close: { label: "Previous close", render: (stock) => formatPrice(stock.prior_close) },
  open: { label: "Open", render: (stock) => formatPrice(stock.open) },
  high: { label: "High", render: (stock) => formatPrice(stock.high) },
  low: { label: "Low", render: (stock) => formatPrice(stock.low) },
  afterhours_change_pct: { label: "After-hours change", render: (stock) => <Change value={stock.afterhours_change_pct} /> },
  afterhours_price: { label: "After-hours price", render: (stock) => formatPrice(stock.afterhours_price) },
  volume: { label: "Volume", render: (stock) => formatVolume(stock.volume) },
  avg_vol_3m: { label: "Avg volume (3M)", render: (stock) => formatVolume(stock.avg_vol_3m ?? stock.average_volume) },
  rel_volume: { label: "Relative volume", render: (stock) => stock.rel_volume == null ? "Unavailable" : `${numberFormat.format(stock.rel_volume)}x` },
  turnover_pct: { label: "Turnover", render: (stock) => formatPercent(stock.turnover_pct) },
  free_float: { label: "Free float", render: (stock) => formatVolume(stock.free_float) },
  market_cap: { label: "Market cap", render: (stock) => stock.market_cap == null ? "Unavailable" : `$${formatVolume(stock.market_cap)}` },
  bounced_off: { label: "Support bounce", text: true, render: (stock) => stock.bounced_off ?? (stock.support_checked ? "No bounce" : "Unavailable") },
  has_catalyst: { label: "Catalyst", render: (stock) => <NewsSignal ticker={stock.ticker} exchange={stock.exchange} legacy={stock.has_catalyst} /> },
  matched_at: { label: "Last matched", render: (stock) => formatTime(stock.matched_at ?? stock.checked_at) },
} satisfies Partial<Record<keyof Stock, Column>>;

type ColumnKey = keyof typeof stockColumns;

const views: { label: string; columns: ColumnKey[] }[] = [
  { label: "Overview", columns: ["price", "day_change_pct", "volume", "rel_volume", "matched_at"] },
  { label: "Prices", columns: ["price", "prior_close", "open", "high", "low", "regular_change"] },
  { label: "Sessions", columns: ["regular_change_pct", "day_change_pct", "afterhours_change_pct", "afterhours_price"] },
  { label: "Volume & float", columns: ["volume", "avg_vol_3m", "rel_volume", "turnover_pct", "free_float", "market_cap"] },
  { label: "Signals", columns: ["bounced_off", "has_catalyst", "matched_at"] },
];

export default function StockResults({ scan }: { scan: ScanResults }) {
  const { stocks: fullMatches, last_scan: lastScan, candidate_count: candidates, match_count: matches, session, scan_note: note } = scan;
  const priceGainRows = scan.price_gain_rows ?? [];
  const [resultsMode, setResultsMode] = useState<"full" | "price-gain" | null>(null);
  const showingPriceGain = resultsMode === "price-gain" || (resultsMode === null && !fullMatches.length && priceGainRows.length > 0);
  const stocks = showingPriceGain ? priceGainRows : fullMatches;
  const summary = session === "paused"
    ? "Scanner paused. Showing any results from the last completed scan."
    : lastScan && candidates !== undefined && matches !== undefined
      ? `${session ? `${sessionLabels[session]} · ` : ""}${matches} full-filter matches among ${candidates} candidates in the last scan.`
      : "Stocks passing your scanner criteria";
  const [view, setView] = useState(0);
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [sort, setSort] = useState<{ key: ColumnKey; direction: "ascending" | "descending" }>({
    key: "day_change_pct",
    direction: "descending",
  });
  const visibleColumns: ColumnKey[] = ["ticker", ...views[view].columns];
  const columnLabel = (key: ColumnKey) => {
    if (showingPriceGain && key === "matched_at") return "Last checked";
    if (showingPriceGain && key === "avg_vol_3m") return "Average volume";
    return stockColumns[key].label;
  };
  const sortValue = (stock: Stock, key: ColumnKey) => {
    if (key === "matched_at") return stock.matched_at ?? stock.checked_at;
    if (key === "avg_vol_3m") return stock.avg_vol_3m ?? stock.average_volume;
    return stock[key];
  };
  const sortButton = (key: ColumnKey) => {
    const { text }: Column = stockColumns[key];
    const active = sort.key === key;
    const SortIcon = active ? (sort.direction === "ascending" ? ArrowUp : ArrowDown) : ChevronsUpDown;
    return (
      <button type="button" className="sort-button" data-active={active} onClick={() => setSort({
        key,
        direction: active
          ? (sort.direction === "ascending" ? "descending" : "ascending")
          : (text ? "ascending" : "descending"),
      })}>
        {columnLabel(key)}<SortIcon size={12} aria-hidden />
      </button>
    );
  };
  const search = query.trim().toLowerCase();
  const visibleStocks = stocks.filter((stock) => (
    stock.ticker.toLowerCase().includes(search) || stock.name.toLowerCase().includes(search)
  )).sort((a, b) => {
    const left = sortValue(a, sort.key);
    const right = sortValue(b, sort.key);
    if (left == null || right == null) {
      return left == null ? (right == null ? a.ticker.localeCompare(b.ticker) : 1) : -1;
    }
    const comparison = typeof left === "string" && typeof right === "string"
      ? left.localeCompare(right)
      : Number(left) - Number(right);
    return comparison * (sort.direction === "ascending" ? 1 : -1) || a.ticker.localeCompare(b.ticker);
  });

  return (
    <section className="panel stocks-panel" aria-labelledby="stocks-heading">
      <div className="stocks-heading">
        <div>
          <div className="title-with-count">
            <h2 id="stocks-heading">{showingPriceGain ? "Price, gain & volume candidates" : "Matching stocks"}</h2>
            <span className="count-badge">{search ? `${visibleStocks.length} / ${stocks.length}` : stocks.length}</span>
          </div>
          <p>{summary}</p>
          {showingPriceGain && <p className="scan-note">These quotes pass the enabled price, gain, and minimum volume checks. Full-filter checks and Slack alerts use the scanner’s verified results.</p>}
          {note && session !== "paused" && <p className="scan-note">{note}</p>}
        </div>
        <span className="auto-refresh"><span className="live-dot" /> Auto-refreshes every 15 sec</span>
      </div>
      {(priceGainRows.length > 0 || resultsMode !== null) && (
        <div className="results-toolbar">
          <div className="results-views" role="group" aria-label="Result filters">
            <button type="button" aria-pressed={!showingPriceGain} onClick={() => setResultsMode("full")}>
              All filters ({fullMatches.length})
            </button>
            <button type="button" aria-pressed={showingPriceGain} onClick={() => setResultsMode("price-gain")}>
              Price, gain & volume ({priceGainRows.length})
            </button>
          </div>
        </div>
      )}
      <div className="results-toolbar">
        <div className="results-views" role="group" aria-label="Result columns">
          {views.map(({ label, columns }, index) => (
            <button key={label} type="button" aria-pressed={index === view} onClick={() => {
              setView(index);
              if (sort.key !== "ticker" && sort.key !== "name" && !columns.includes(sort.key)) {
                const first: Column = stockColumns[columns[0]];
                setSort({ key: columns[0], direction: first.text ? "ascending" : "descending" });
              }
            }}>{label}</button>
          ))}
        </div>
        <label className="stock-search">
          <Search size={15} aria-hidden />
          <input type="search" aria-label="Search matching stocks" placeholder="Search symbol or name" value={query}
            onChange={(event) => setQuery(event.target.value)} />
        </label>
      </div>
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th scope="col" className="stock-column" aria-sort={sort.key === "ticker" || sort.key === "name" ? sort.direction : undefined}>
                <div className="stock-sort">{sortButton("ticker")}{sortButton("name")}</div>
              </th>
              {views[view].columns.map((key) => (
                <th key={key} scope="col" aria-sort={sort.key === key ? sort.direction : undefined}>
                  {sortButton(key)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visibleStocks.map((stock) => {
              const isExpanded = stock.ticker === expanded;
              const detailsId = `stock-details-${stock.ticker}`;
              return (
                <Fragment key={stock.ticker}>
                  <tr className="stock-row" data-expanded={isExpanded}>
                    <th className="stock-column" scope="row">
                      <div className="stock-cell">
                        <button className="stock-expand" type="button" aria-expanded={isExpanded}
                          aria-controls={isExpanded ? detailsId : undefined}
                          aria-label={`${isExpanded ? "Hide" : "Show"} details for ${stock.ticker}`}
                          onClick={() => setExpanded(isExpanded ? null : stock.ticker)}>
                          <ChevronDown size={14} aria-hidden />
                        </button>
                        <span className="stock-identity">
                          {stockColumns.ticker.render(stock)}
                          <span className="stock-name" title={stock.name}>{stock.name}</span>
                        </span>
                      </div>
                    </th>
                    {visibleColumns.slice(1).map((key) => <td key={key}>{stockColumns[key].render(stock)}</td>)}
                  </tr>
                  {isExpanded && (
                    <tr className="stock-detail-row">
                      <td colSpan={visibleColumns.length}>
                        <div className="stock-details" id={detailsId}>
                          <h3 className="detail-company"><strong className="stock-symbol">{stock.ticker}</strong> <span>{stock.name}</span></h3>
                          {views.slice(1).map(({ label, columns }) => (
                            <section className="detail-group" key={label}>
                              <h3>{label}</h3>
                              <dl>
                                {columns.map((key) => (
                                  <div key={key}>
                                    <dt>{columnLabel(key)}</dt>
                                    <dd>{stockColumns[key].render(stock)}</dd>
                                  </div>
                                ))}
                              </dl>
                            </section>
                          ))}
                          <StockNews ticker={stock.ticker} exchange={stock.exchange} />
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
            {!visibleStocks.length && (
              <tr>
                <td className="empty-state" colSpan={visibleColumns.length}>
                  <div className="empty-icon"><Activity size={20} /></div>
                  <strong>{search && stocks.length ? "No results for this search" : session === "paused" ? "Scanning is paused" : lastScan ? "No stocks match these settings" : "Waiting for scanner results"}</strong>
                  {search && stocks.length > 0 && <button type="button" className="button button-secondary" onClick={() => setQuery("")}>Clear search</button>}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
