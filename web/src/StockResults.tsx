import { Fragment, useState, type ReactNode } from "react";
import { Activity, ArrowDown, ArrowUp, ChevronDown, ChevronsUpDown, Search } from "lucide-react";

import { PriceSparkline } from "./PriceSparkline";
import googleLogo from "./provider-icons/google.ico";
import stockAnalysisLogo from "./provider-icons/stockanalysis.png";
import tradingViewLogo from "./provider-icons/tradingview.ico";

import { DipperSymbol, googleFinanceUrl, normalizeExchange, NewsSignal, StockNews, TickerTools } from "./stockNews";

type Session = "regular" | "afterhours" | "premarket" | "overnight";

export type Stock = {
  ticker: string;
  exchange?: string | null;
  name: string;
  price: number;
  day_change_pct: number | null;
  change_5m_pct?: number | null;
  regular_change_pct?: number | null;
  regular_change?: number | null;
  prior_close?: number | null;
  afterhours_price?: number | null;
  afterhours_change_pct?: number | null;
  volume?: number | null;
  market_cap?: number | null;
  sector?: string | null;
  analyst_rating?: string | null;
  ema_20?: number | null;
  rsi_14?: number | null;
  pe_ttm?: number | null;
  eps_diluted_ttm?: number | null;
  eps_diluted_growth_pct?: number | null;
  dividend_yield_pct?: number | null;
  open?: number | null;
  high?: number | null;
  distance_pct?: number;
  low?: number | null;
  avg_vol_3m?: number | null;
  average_volume?: number | null;
  session?: Session;
  rel_volume: number | null;
  free_float: number | null;
  shares_outstanding?: number | null;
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
};

const numberFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
const compactFormat = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 2 });

const priceFormat = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 });
const formatPrice = (value: number | null | undefined) => value == null ? "Unavailable" : `$${priceFormat.format(value)}`;
const formatVolume = (value: number | null | undefined) => value == null ? "Unavailable" : compactFormat.format(value);

function Change({ value, suffix = "%" }: { value?: number | null; suffix?: string }) {
  if (value == null) return "Unavailable";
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

const tradingViewExchanges: Record<string, string> = { ARCA: "AMEX", BATS: "CBOE" };

function ExpandedStockHeader({ ticker, name, exchange, day_change_pct, session, price, checked_at, matched_at, turnover_pct }: Stock) {
  const market = normalizeExchange(exchange);
  const listing = tradingViewExchanges[market] ?? market;
  const classSymbol = ticker.replace(/-/g, ".");
  const links = [
    { name: "Google Finance", icon: googleLogo, href: googleFinanceUrl(ticker, exchange) },
    { name: "Stock Analysis", icon: stockAnalysisLogo,
      href: `https://stockanalysis.com/stocks/${encodeURIComponent(classSymbol.toLowerCase())}/` },
    { name: "TradingView", icon: tradingViewLogo, href:
      `https://www.tradingview.com/chart/?symbol=${encodeURIComponent(listing ? `${listing}:${classSymbol}` : classSymbol)}` },
  ];
  return (
    <TickerTools ticker={ticker} name={name} exchange={exchange} gain={day_change_pct}
      session={session} price={price} turnover={turnover_pct} checkedAt={matched_at ?? checked_at}>
      {links.map(({ name, icon, href }) => (
        <a key={name} className="stock-provider" href={href} target="_blank" rel="noopener noreferrer"
          aria-label={`${ticker} on ${name} (opens in a new tab)`} title={name}>
          <img src={icon} alt="" width={15} height={15} />
        </a>
      ))}
    </TickerTools>
  );
}

const formatNumber = (value: number | null | undefined) => value == null ? "Unavailable" : numberFormat.format(value);

const stockColumns = {
  ticker: { label: "Symbol", text: true, render: (stock) => <span className="stock-symbol">{stock.ticker}</span> },
  price: { label: "Price", render: (stock) => formatPrice(stock.price) },
  change_5m_pct: { label: "5m change", render: (stock) => stock.change_5m_pct == null
    ? <span aria-label="Five-minute change unavailable">—</span>
    : <Change value={stock.change_5m_pct} /> },
  regular_change_pct: { label: "Regular change %", render: (stock) => <Change value={stock.regular_change_pct} /> },
  regular_change: { label: "Regular change $", render: (stock) => <Change value={stock.regular_change} suffix="" /> },
  prior_close: { label: "Previous close", render: (stock) => formatPrice(stock.prior_close) },
  open: { label: "Open", render: (stock) => formatPrice(stock.open) },
  high: { label: "High", render: (stock) => formatPrice(stock.high) },
  distance_pct: { label: "% above low", render: (stock) => formatPercent(stock.distance_pct ?? null) },
  low: { label: "Low", render: (stock) => formatPrice(stock.low) },
  afterhours_change_pct: { label: "After-hours change", render: (stock) => <Change value={stock.afterhours_change_pct} /> },
  afterhours_price: { label: "After-hours price", render: (stock) => formatPrice(stock.afterhours_price) },
  volume: { label: "Volume", render: (stock) => formatVolume(stock.volume) },
  avg_vol_3m: { label: "Avg volume (3M)", render: (stock) => formatVolume(stock.avg_vol_3m ?? stock.average_volume) },
  rel_volume: { label: "Relative volume", render: (stock) => stock.rel_volume == null ? "Unavailable" : `${numberFormat.format(stock.rel_volume)}x` },
  turnover_pct: { label: "Turnover", render: (stock) => formatPercent(stock.turnover_pct) },
  free_float: { label: "Free float", render: (stock) => formatVolume(stock.free_float) },
  market_cap: { label: "Market cap", render: (stock) => stock.market_cap == null ? "Unavailable" : `$${formatVolume(stock.market_cap)}` },
  pe_ttm: { label: "P/E", render: (stock) => formatNumber(stock.pe_ttm) },
  eps_diluted_ttm: { label: "Diluted EPS (TTM)", render: (stock) => formatPrice(stock.eps_diluted_ttm) },
  eps_diluted_growth_pct: { label: "Diluted EPS growth (TTM YoY)", render: (stock) => <Change value={stock.eps_diluted_growth_pct} /> },
  dividend_yield_pct: { label: "Dividend yield (TTM)", render: (stock) => formatPercent(stock.dividend_yield_pct) },
  sector: { label: "Sector", text: true, render: (stock) => stock.sector ?? "Unavailable" },
  analyst_rating: { label: "Analyst rating", text: true, render: (stock) => stock.analyst_rating || "No rating" },
  ema_20: { label: "Daily EMA (20)", render: (stock) => formatPrice(stock.ema_20) },
  rsi_14: { label: "Daily RSI (14)", render: (stock) => formatNumber(stock.rsi_14) },
  bounced_off: { label: "Support bounce", text: true, render: (stock) => stock.bounced_off ?? (stock.support_checked ? "No bounce" : "Unavailable") },
  has_catalyst: { label: "Catalyst", render: (stock) => <NewsSignal ticker={stock.ticker} exchange={stock.exchange} legacy={stock.has_catalyst} turnover={stock.turnover_pct} /> },
  matched_at: { label: "Last matched", render: (stock) => formatTime(stock.matched_at ?? stock.checked_at) },
} satisfies Partial<Record<keyof Stock, Column>>;

type ColumnKey = keyof typeof stockColumns;

function renderCell(stock: Stock, key: ColumnKey, compact: boolean) {
  const value = stockColumns[key].render(stock);
  return compact && value === "Unavailable" ? <span aria-label="Unavailable">—</span> : value;
}

const detailViews: { label: string; columns: ColumnKey[] }[] = [
  { label: "Prices", columns: ["price", "prior_close", "open", "high", "low", "regular_change"] },
  { label: "Sessions", columns: ["regular_change_pct", "change_5m_pct", "afterhours_change_pct", "afterhours_price"] },
  { label: "Volume & float", columns: ["volume", "avg_vol_3m", "rel_volume", "turnover_pct", "free_float", "market_cap"] },
  { label: "Signals", columns: ["bounced_off", "has_catalyst", "matched_at"] },
];

const overviewLead: ColumnKey[] = [
  "change_5m_pct", "price", "volume", "rel_volume", "turnover_pct", "has_catalyst",
  "free_float", "market_cap", "sector", "analyst_rating", "avg_vol_3m",
  "pe_ttm", "eps_diluted_ttm", "eps_diluted_growth_pct", "dividend_yield_pct", "ema_20", "rsi_14",
];
const standardViews = [
  { label: "Overview", columns: [...new Set([...overviewLead, ...detailViews.flatMap(({ columns }) => columns)])] },
  ...detailViews,
];

const dipperViews = standardViews.map(({ label, columns }) => {
  const lead: ColumnKey[] = label === "Overview" ? ["price", "low", "distance_pct"] : ["distance_pct"];
  return { label, columns: [...new Set([...lead, ...columns])] };
});

export type ResultsMode = "full" | "news" | "price-gain" | null;

export function showCandidates(scan: ScanResults, mode: ResultsMode) {
  return mode === "price-gain" || (mode === null && !scan.stocks.length && !!scan.price_gain_rows?.length);
}

export default function StockResults({ scan, expanded, toggleDetails, refreshing, news, gainers, dippers, resultsMode, setResultsMode }: {
  scan: ScanResults;
  expanded: ReadonlySet<string>;
  toggleDetails: (ticker: string) => void;
  refreshing: boolean;
  news?: ScanResults | null;
  gainers: boolean;
  dippers: boolean;
  resultsMode: ResultsMode;
  setResultsMode: (mode: ResultsMode) => void;
}) {
  const views = dippers ? dipperViews : standardViews;
  const { stocks: fullMatches, last_scan: lastScan, candidate_count: candidates, match_count: matches, session } = scan;
  const showingNews = resultsMode === "news";
  const note = showingNews ? news?.scan_note : scan.scan_note;
  const priceGainRows = scan.price_gain_rows ?? [];
  const showingPriceGain = showCandidates(scan, resultsMode);
  const stocks = showingNews ? news?.stocks ?? [] : showingPriceGain ? priceGainRows : fullMatches;
  const summary = session === "paused"
    ? "Scanner paused. Showing any results from the last completed scan."
    : showingNews ? `${stocks.length} of ${news?.candidate_count ?? 0} scanned tickers have recent news or a catalyst.`
    : dippers && lastScan ? `Showing ${fullMatches.length} of ${candidates} stocks ranked by distance from the daily low.`
    : lastScan && candidates !== undefined && matches !== undefined
      ? `${session ? `${sessionLabels[session]} · ` : ""}${matches} full-filter matches among ${candidates} candidates in the last scan.`
      : "Stocks passing your scanner criteria";
  const [view, setView] = useState(0);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<{ key: ColumnKey; direction: "ascending" | "descending" }>({
    key: dippers ? "distance_pct" : gainers ? "change_5m_pct" : "turnover_pct",
    direction: dippers ? "ascending" : "descending",
  });
  const columnCount = 2 + views[view].columns.length;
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
    let comparison = 0;
    if (left == null || right == null) {
      if (left != null) return -1;
      if (right != null) return 1;
    } else {
      comparison = typeof left === "string" && typeof right === "string"
        ? left.localeCompare(right)
        : Number(left) - Number(right);
    }
    const fiveMinuteChange = sort.key === "turnover_pct"
      ? (b.change_5m_pct ?? -Infinity) - (a.change_5m_pct ?? -Infinity) : 0;
    return comparison * (sort.direction === "ascending" ? 1 : -1) || fiveMinuteChange || a.ticker.localeCompare(b.ticker);
  });

  return (
    <section id="scanner-results" className="panel stocks-panel" aria-labelledby="stocks-heading">
      <div className="stocks-heading">
        <div>
          <div className="title-with-count">
            <h2 id="stocks-heading">{showingNews ? "Stocks with news" : showingPriceGain ? "Price, gain & volume candidates" : "Matching stocks"}</h2>
            <span className="count-badge">{search ? `${visibleStocks.length} / ${stocks.length}` : stocks.length}</span>
          </div>
          <p>{summary}</p>
          {showingPriceGain && <p className="scan-note">These quotes pass the enabled price, gain, and minimum volume checks.</p>}
          {note && <p className="scan-note">{note}</p>}
        </div>
        <span className="auto-refresh" role="status">
          {lastScan && `Updated at ${new Date(lastScan).toLocaleTimeString()}`}
          {refreshing && <span>Refreshing…</span>}
        </span>
      </div>
      {(news !== undefined || priceGainRows.length > 0 || resultsMode !== null) && (
        <div className="results-toolbar">
          <div className="results-views" role="group" aria-label="Result filters">
            <button type="button" aria-pressed={!showingPriceGain && !showingNews} onClick={() => setResultsMode("full")}>
              All filters ({fullMatches.length})
            </button>
            {news !== undefined && (
              <button type="button" aria-pressed={showingNews} onClick={() => setResultsMode("news")}>
                News ({news?.stocks.length ?? 0})
              </button>
            )}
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
              if (sort.key !== "ticker" && !columns.includes(sort.key)) {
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
      <div className="table-scroll" tabIndex={0} role="region" aria-label={`${views[view].label} stock results`}>
        <table className={view === 0 ? "overview-table" : undefined}>
          <thead>
            <tr>
              <th scope="col" className="stock-column" aria-sort={sort.key === "ticker" ? sort.direction : undefined}>
                {sortButton("ticker")}
              </th>
              <th scope="col">Sparkline</th>
              {views[view].columns.map((key) => (
                <th key={key} scope="col" data-numeric={!("text" in stockColumns[key])} aria-sort={sort.key === key ? sort.direction : undefined}>
                  {sortButton(key)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visibleStocks.map((stock) => {
              const isExpanded = expanded.has(stock.ticker);
              const detailsId = `stock-details-${stock.ticker}`;
              return (
                <Fragment key={stock.ticker}>
                  <tr className="stock-row" data-expanded={isExpanded}>
                    <th className="stock-column" scope="row">
                      <div className="stock-cell">
                        <button className="stock-expand" type="button" aria-expanded={isExpanded}
                          aria-controls={isExpanded ? detailsId : undefined}
                          aria-label={`${isExpanded ? "Hide" : "Show"} details for ${stock.ticker}`}
                          onClick={() => toggleDetails(stock.ticker)}>
                          <ChevronDown size={14} aria-hidden />
                        </button>
                        {dippers ? <DipperSymbol {...stock} /> : stockColumns.ticker.render(stock)}
                      </div>
                    </th>
                    <td>
                      <PriceSparkline ticker={stock.ticker} session={stock.session}
                        price={stock.price} checkedAt={stock.checked_at} />
                    </td>
                    {views[view].columns.map((key) => (
                      <td key={key} data-numeric={!("text" in stockColumns[key])}>
                        {renderCell(stock, key, view === 0)}
                      </td>
                    ))}
                  </tr>
                  {isExpanded && (
                    <tr className="stock-detail-row">
                      <td colSpan={columnCount}>
                        <div className="stock-details" id={detailsId}>
                          <ExpandedStockHeader {...stock} />
                          {detailViews.map(({ label, columns }) => (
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
                          <StockNews ticker={stock.ticker} exchange={stock.exchange} turnover={stock.turnover_pct} />
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
            {!visibleStocks.length && (
              <tr>
                <td className="empty-state" colSpan={columnCount}>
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
