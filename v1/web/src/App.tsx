import { useCallback, useEffect, useRef, useState } from "react";
import { Activity, ArrowDown, ArrowUp, ChevronsUpDown, RotateCcw, SlidersHorizontal } from "lucide-react";

type Config = {
  MIN_PRICE: number;
  MAX_PRICE: number;
  MIN_DAY_CHANGE_PCT: number;
  MIN_REL_VOLUME: number;
  MAX_FREE_FLOAT: number;
  MIN_TURNOVER_PCT: number;
  SUPPORT_TOLERANCE_PCT: number;
  SCAN_INTERVAL_SEC: number;
  ALERT_COOLDOWN_SEC: number;
  DISABLED_SETTINGS: NumericSetting[];
};

type NumericSetting = Exclude<keyof Config, "DISABLED_SETTINGS">;

type Stock = {
  ticker: string;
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
  session?: "regular" | "premarket" | "afterhours";
  rel_volume: number;
  free_float: number | null;
  turnover_pct: number | null;
  bounced_off: string | null;
  has_catalyst: boolean;
  matched_at?: string;
};

type ScanResults = {
  stocks: Stock[];
  last_scan: string | null;
  candidate_count?: number;
  match_count?: number;
};

type Setting = {
  key: NumericSetting;
  label: string;
  description: string;
  step: number;
  integer?: boolean;
};

const settings: Setting[] = [
  { key: "MIN_PRICE", label: "Minimum price", description: "Lowest stock price to consider", step: 0.01 },
  { key: "MAX_PRICE", label: "Maximum price", description: "Highest stock price to consider", step: 0.01 },
  { key: "MIN_DAY_CHANGE_PCT", label: "Minimum gain (%)", description: "Minimum price increase for the current session", step: 0.1 },
  { key: "MIN_REL_VOLUME", label: "Minimum relative volume", description: "Volume compared with 3-month average", step: 0.1 },
  { key: "MAX_FREE_FLOAT", label: "Maximum free float", description: "Shares available to trade", step: 1, integer: true },
  { key: "MIN_TURNOVER_PCT", label: "Minimum turnover", description: "Minimum share turnover (%)", step: 0.1 },
  { key: "SUPPORT_TOLERANCE_PCT", label: "Support tolerance", description: "Decimal fraction; 0.015 equals 1.5%", step: 0.001 },
  { key: "SCAN_INTERVAL_SEC", label: "Scan interval", description: "Seconds between scans. Uses 60 seconds when off.", step: 1, integer: true },
  { key: "ALERT_COOLDOWN_SEC", label: "Alert cooldown", description: "Time before a ticker can alert again (seconds)", step: 1, integer: true },
];

const numberFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
const compactFormat = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 2 });

const columns: { key: keyof Stock; label: string; text?: boolean }[] = [
  { key: "ticker", label: "Symbol", text: true },
  { key: "name", label: "Name", text: true },
  { key: "price", label: "Price" },
  { key: "regular_change_pct", label: "Regular change %" },
  { key: "day_change_pct", label: "Session change %" },
  { key: "volume", label: "Volume" },
  { key: "turnover_pct", label: "Turnover %" },
  { key: "market_cap", label: "Market cap" },
  { key: "prior_close", label: "Prev close" },
  { key: "regular_change", label: "Regular change $" },
  { key: "open", label: "Open" },
  { key: "high", label: "High" },
  { key: "low", label: "Low" },
  { key: "afterhours_change_pct", label: "After-hours change %" },
  { key: "afterhours_price", label: "After-hours price" },
  { key: "avg_vol_3m", label: "Avg vol (3M)" },
  { key: "rel_volume", label: "Rel. volume" },
  { key: "free_float", label: "Free float" },
  { key: "bounced_off", label: "Support bounce", text: true },
  { key: "has_catalyst", label: "Catalyst" },
  { key: "matched_at", label: "Last matched" },
];

const priceFormat = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 });
const formatPrice = (value: number | null | undefined) => value == null ? "—" : `$${priceFormat.format(value)}`;
const formatVolume = (value: number | null | undefined) => value == null ? "—" : compactFormat.format(value);

function Change({ value, suffix = "%" }: { value?: number | null; suffix?: string }) {
  if (value == null) return <>—</>;
  return <span className={value >= 0 ? "positive" : "negative"}>
    {value > 0 ? "+" : ""}{suffix === "%" ? numberFormat.format(value) : priceFormat.format(value)}{suffix}
  </span>;
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const payload = await response.json();
  if (!response.ok) {
    throw new Error(payload.error || "Request failed.");
  }
  return payload as T;
}

function App() {
  const [config, setConfig] = useState<Config | null>(null);
  const [defaults, setDefaults] = useState<Config | null>(null);
  const [scan, setScan] = useState<ScanResults>({ stocks: [], last_scan: null });
  const { stocks, last_scan: lastScan, candidate_count: candidates, match_count: matches } = scan;
  const [sort, setSort] = useState<{ key: keyof Stock; direction: "ascending" | "descending" }>({
    key: "matched_at",
    direction: "descending",
  });
  const sortedStocks = [...stocks].sort((a, b) => {
    const left = a[sort.key];
    const right = b[sort.key];
    if (left == null || right == null) {
      return left == null ? (right == null ? a.ticker.localeCompare(b.ticker) : 1) : -1;
    }
    const comparison = typeof left === "string" && typeof right === "string"
      ? left.localeCompare(right)
      : Number(left) - Number(right);
    return comparison * (sort.direction === "ascending" ? 1 : -1) || a.ticker.localeCompare(b.ticker);
  });
  const [loading, setLoading] = useState(true);
  const savedConfig = useRef<Config | null>(null);
  const saveQueue = useRef(Promise.resolve());
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const refreshStocks = useCallback(async () => {
    try {
      setScan(await fetchJson<ScanResults>("/api/stocks"));
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not load stock results.");
    }
  }, []);

  useEffect(() => {
    let active = true;
    fetchJson<{ config: Config; defaults: Config }>("/api/config")
      .then((result) => {
        if (active) {
          savedConfig.current = result.config;
          setConfig(result.config);
          setDefaults(result.defaults);
        }
      })
      .catch((requestError: unknown) => {
        if (active) setError(requestError instanceof Error ? requestError.message : "Could not load settings.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    void refreshStocks();
    const timer = window.setInterval(() => void refreshStocks(), 15_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [refreshStocks]);

  const saveConfig = (update: (current: Config) => Config) => {
    const pending = saveQueue.current.then(async () => {
      if (!savedConfig.current) return false;
      const nextConfig = update(savedConfig.current);
      if (nextConfig === savedConfig.current) return true;
      setNotice("Saving…");
      setError("");
      try {
        const result = await fetchJson<{ config: Config }>("/api/config", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(nextConfig),
        });
        savedConfig.current = result.config;
        setConfig(result.config);
        setNotice("Settings saved.");
        return true;
      } catch (requestError) {
        setNotice("");
        setError(requestError instanceof Error ? requestError.message : "Could not update settings.");
        return false;
      }
    });
    saveQueue.current = pending.then(() => undefined);
    return pending;
  };

  if (loading) {
    return <main className="loading">Loading scanner dashboard…</main>;
  }

  if (!config || !defaults) {
    return <main className="error-screen">{error || "Could not connect to the scanner."}</main>;
  }

  return (
    <main className="app-shell">
      <header className="topbar">
        <a className="brand" href="/" aria-label="Momentum Scanner home">
          <span className="brand-icon"><Activity size={21} strokeWidth={2.5} /></span>
          <span>Momentum<span className="brand-light">Scanner</span></span>
        </a>
        <div className="connection"><span className="live-dot" /> Scanner dashboard</div>
      </header>

      <div className="page-content">
        <section className="page-heading">
          <div>
            <p className="eyebrow">MARKET MONITOR</p>
            <h1>Scanner dashboard</h1>
            <p className="subtitle">Tune your criteria and keep an eye on stocks matching your setup.</p>
          </div>
          <div className="scan-status">
            <span className="status-pulse" />
            <span>{lastScan ? `Last scan ${new Date(lastScan).toLocaleTimeString()}` : "Waiting for first scan"}</span>
          </div>
        </section>

        <section className="panel settings-panel" aria-labelledby="settings-heading">
          <div className="panel-heading">
            <div className="heading-icon"><SlidersHorizontal size={19} /></div>
            <div>
              <h2 id="settings-heading">Scan settings</h2>
              <p>Changes save automatically when you leave a field.</p>
            </div>
          </div>
          <div className="settings-grid">
            {settings.map((setting) => {
              const { key, label, description, step } = setting;
              const enabled = !config.DISABLED_SETTINGS.includes(key);
              return (
                <div className="setting-field" key={key}>
                  <div className="field-heading">
                    <label className="field-label" htmlFor={key}>{label}</label>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={enabled}
                      aria-label={label}
                      className="field-toggle"
                      onClick={() => void saveConfig((current) => ({
                        ...current,
                        DISABLED_SETTINGS: current.DISABLED_SETTINGS.includes(key)
                          ? current.DISABLED_SETTINGS.filter((item) => item !== key)
                          : [...current.DISABLED_SETTINGS, key],
                      }))}
                    >{enabled ? "On" : "Off"}</button>
                  </div>
                  <span className="input-wrap">
                    <input
                      key={config[key]}
                      id={key}
                      type="number"
                      inputMode="decimal"
                      step={step}
                      min={key === "SCAN_INTERVAL_SEC" ? 1 : 0}
                      disabled={!enabled}
                      defaultValue={config[key]}
                      onBlur={(event) => {
                        const input = event.currentTarget;
                        const value = input.valueAsNumber;
                        if (!Number.isFinite(value)) {
                          input.value = String(config[key]);
                          return;
                        }
                        void saveConfig((current) => value === current[key] ? current : { ...current, [key]: value }).then((saved) => {
                          if (!saved && input.valueAsNumber === value) {
                            input.value = String(savedConfig.current?.[key] ?? config[key]);
                          }
                        });
                      }}
                    />
                  </span>
                  <span className="field-description">{description}</span>
                </div>
              );
            })}
          </div>
          <div className="settings-footer">
            <span className="feedback" role="status">{error || notice}</span>
            <div className="actions">
              <button className="button button-secondary" onClick={() => void saveConfig(() => defaults)}>
                <RotateCcw size={16} /> Reset
              </button>
            </div>
          </div>
        </section>

        <section className="panel stocks-panel" aria-labelledby="stocks-heading">
          <div className="stocks-heading">
            <div>
              <div className="title-with-count">
                <h2 id="stocks-heading">Matching stocks</h2>
                <span className="count-badge">{stocks.length}</span>
              </div>
              <p>{lastScan && candidates !== undefined && matches !== undefined
                ? `Last scan found ${matches} of ${candidates} candidates. Showing matches from this session.`
                : "Stocks passing your scanner criteria"}</p>
            </div>
            <span className="auto-refresh"><span className="live-dot" /> Auto-refreshes every 15 sec</span>
          </div>
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  {columns.map(({ key, label, text }) => {
                    const active = sort.key === key;
                    return (
                      <th key={key} scope="col" aria-sort={active ? sort.direction : undefined}>
                        <button type="button" className="sort-button" onClick={() => setSort({
                          key,
                          direction: active
                            ? (sort.direction === "ascending" ? "descending" : "ascending")
                            : (text ? "ascending" : "descending"),
                        })}>
                          {label}
                          {active
                            ? (sort.direction === "ascending" ? <ArrowUp size={12} aria-hidden /> : <ArrowDown size={12} aria-hidden />)
                            : <ChevronsUpDown size={12} aria-hidden />}
                        </button>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {sortedStocks.length > 0 ? sortedStocks.map((stock) => (
                  <tr key={stock.ticker}>
                    <td className="stock-symbol">{stock.ticker}</td>
                    <td><div className="stock-name" title={stock.name}>{stock.name}</div></td>
                    <td>{formatPrice(stock.price)}</td>
                    <td><Change value={stock.regular_change_pct} /></td>
                    <td>
                      <Change value={stock.day_change_pct} />
                      {stock.session === "premarket" && <div className="stock-name">Premarket</div>}
                      {stock.session === "afterhours" && <div className="stock-name">After hours</div>}
                    </td>
                    <td>{formatVolume(stock.volume)}</td>
                    <td>{stock.turnover_pct === null ? "—" : `${numberFormat.format(stock.turnover_pct)}%`}</td>
                    <td>{stock.market_cap == null ? "—" : `$${formatVolume(stock.market_cap)}`}</td>
                    <td>{formatPrice(stock.prior_close)}</td>
                    <td><Change value={stock.regular_change} suffix="" /></td>
                    <td>{formatPrice(stock.open)}</td>
                    <td>{formatPrice(stock.high)}</td>
                    <td>{formatPrice(stock.low)}</td>
                    <td><Change value={stock.afterhours_change_pct} /></td>
                    <td>{formatPrice(stock.afterhours_price)}</td>
                    <td>{formatVolume(stock.avg_vol_3m)}</td>
                    <td>{numberFormat.format(stock.rel_volume)}x</td>
                    <td>{formatVolume(stock.free_float)}</td>
                    <td><span className="support-tag">{stock.bounced_off || "—"}</span></td>
                    <td><span className={stock.has_catalyst ? "catalyst yes" : "catalyst no"}>{stock.has_catalyst ? "Detected" : "None"}</span></td>
                    <td>{stock.matched_at ? new Date(stock.matched_at).toLocaleTimeString() : "—"}</td>
                  </tr>
                )) : (
                  <tr>
                    <td className="empty-state" colSpan={columns.length}>
                      <div className="empty-icon"><Activity size={20} /></div>
                      <strong>{lastScan ? "No stocks match these settings" : "Waiting for scanner results"}</strong>
                      <span>{lastScan ? "Matching stocks will appear here after the next scan." : "Results will appear after the scanner completes its first scan."}</span>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
        <footer className="page-footer">Stock results update after each scanner cycle.</footer>
      </div>
    </main>
  );
}

export default App;
