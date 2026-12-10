import { useEffect, useRef, useState } from "react";
import { Activity, Bell, ChevronDown, RotateCcw, SlidersHorizontal, X } from "lucide-react";
import StockResults, { type ScanResults } from "./StockResults";
import {
  dispatchExternalAlerts,
  formatAlert,
  initAudioUnlock,
  isNotificationsEnabled,
  playAlertSound,
  showBrowserNotification,
  type StockAlert,
} from "./alerts";

import { defaults, loadConfig, scanMarket, settingsKey, validate, type Config, type NumericSetting, type ScanTab } from "./scanner";

const tabs: { key: ScanTab; label: string }[] = [
  { key: "turnover", label: "Turnover" },
  { key: "gainers", label: "Gainers" },
  { key: "dipped", label: "Dippers" },
];

type Setting = {
  key: NumericSetting;
  label: string;
  description: string;
  step: number;
  displayUnit?: number;
};

const settings: Setting[] = [
  { key: "MIN_PRICE", label: "Minimum price", description: "Lowest stock price to consider", step: 0.01 },
  { key: "MAX_PRICE", label: "Maximum price", description: "Highest stock price to consider", step: 0.01 },
  { key: "MIN_DAY_CHANGE_PCT", label: "Minimum gain (%)", description: "Minimum price increase for the current session", step: 0.1 },
  { key: "MIN_VOLUME", label: "Minimum volume (millions)", description: "Shares traded. Enter 1 for 1 million shares.", step: 0.000001, displayUnit: 1_000_000 },
  { key: "MIN_REL_VOLUME", label: "Minimum relative volume", description: "Volume compared with 3-month average", step: 0.1 },
  { key: "MAX_FREE_FLOAT", label: "Maximum free float (millions)", description: "Shares available to trade. Enter 2.5 for 2.5 million shares.", step: 0.000001, displayUnit: 1_000_000 },
  { key: "MIN_TURNOVER_PCT", label: "Minimum turnover", description: "Minimum share turnover (%)", step: 0.1 },
  { key: "SUPPORT_TOLERANCE_PCT", label: "Support tolerance", description: "Requires a bounce near a daily or weekly low. 0.015 means 1.5%.", step: 0.001 },
];

function formatActiveFilters(config: Config) {
  const off = new Set(config.DISABLED_SETTINGS);
  const parts: string[] = [];
  if (!off.has("MIN_PRICE")) parts.push(`Min $${config.MIN_PRICE}`);
  if (!off.has("MAX_PRICE")) parts.push(`Max $${config.MAX_PRICE}`);
  if (!off.has("MIN_DAY_CHANGE_PCT")) parts.push(`Gain ≥ ${config.MIN_DAY_CHANGE_PCT}%`);
  if (!off.has("MIN_VOLUME")) parts.push(`Vol ≥ ${config.MIN_VOLUME / 1_000_000}M`);
  if (!off.has("MIN_REL_VOLUME")) parts.push(`RelVol ≥ ${config.MIN_REL_VOLUME}x`);
  if (!off.has("MAX_FREE_FLOAT")) parts.push(`Float < ${config.MAX_FREE_FLOAT / 1_000_000}M`);
  if (!off.has("MIN_TURNOVER_PCT")) parts.push(`Turnover ≥ ${config.MIN_TURNOVER_PCT}%`);
  if (!off.has("SUPPORT_TOLERANCE_PCT")) parts.push(`Support ≤ ${Number((config.SUPPORT_TOLERANCE_PCT * 100).toFixed(2))}%`);
  return parts.length ? parts.join(" · ") : "No active filters";
}

function App() {
  const [config, setConfig] = useState(loadConfig);
  const [activeTab, setActiveTab] = useState<ScanTab>("turnover");
  const [scan, setScan] = useState<ScanResults>({ stocks: [], last_scan: null });
  const [tabCounts, setTabCounts] = useState<Record<ScanTab, number | null>>({
    turnover: null,
    gainers: null,
    dipped: null,
  });
  const [settingsExpanded, setSettingsExpanded] = useState(true);
  const [scanError, setScanError] = useState("");
  const [notice, setNotice] = useState("");
  const [scanning, setScanning] = useState(false);
  const [alerts, setAlerts] = useState<StockAlert[]>([]);
  const savedConfig = useRef(config);
  const alertedRef = useRef(new Map<string, number>());

  const selectTab = (tab: ScanTab) => {
    if (tab === activeTab) return;
    setActiveTab(tab);
    setScan({ stocks: [], last_scan: null });
  };

  useEffect(() => {
    initAudioUnlock();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    let timer: number;
    const interval = defaults.SCAN_INTERVAL_SEC;
    async function refresh() {
      setScanning(true);
      try {
        const now = new Date();
        const [turnoverResult, gainersResult, dippedResult] = await Promise.allSettled([
          scanMarket(config, now, controller.signal, "turnover"),
          scanMarket(config, now, controller.signal, "gainers"),
          scanMarket(config, now, controller.signal, "dipped"),
        ]);
        if (controller.signal.aborted) return;
        const results = {
          turnover: turnoverResult,
          gainers: gainersResult,
          dipped: dippedResult,
        };
        const count = (result: PromiseSettledResult<ScanResults>) => result.status === "fulfilled"
          ? result.value.match_count ?? result.value.stocks.length
          : null;
        setTabCounts({
          turnover: count(turnoverResult),
          gainers: count(gainersResult),
          dipped: count(dippedResult),
        });
        const activeResult = results[activeTab];
        if (activeResult.status === "rejected") throw activeResult.reason;
        const result = activeResult.value;
        setScan((previous) => result.session === "paused" && previous.last_scan
          ? { ...previous, session: "paused", scan_note: result.scan_note } : result);
        if (isNotificationsEnabled() && result.stocks.length && result.session && result.session !== "paused") {
          const nowMs = Date.now();
          const cooldownMs = 10 * 60_000;
          const freshAlerts: StockAlert[] = [];
          for (const stock of result.stocks) {
            const key = `${activeTab}:${stock.ticker}`;
            const lastAlerted = alertedRef.current.get(key) ?? 0;
            if (nowMs - lastAlerted < cooldownMs) continue;
            alertedRef.current.set(key, nowMs);
            freshAlerts.push(formatAlert(activeTab, stock));
          }
          if (freshAlerts.length) {
            playAlertSound();
            setAlerts((prev) => [...freshAlerts, ...prev].slice(0, 4));
            for (const alert of freshAlerts) {
              showBrowserNotification(alert);
              void dispatchExternalAlerts(alert);
            }
          }
        }
        setScanError("");
      } catch (error) {
        if (!controller.signal.aborted)
          setScanError(error instanceof TypeError || (error instanceof Error && error.name === "AbortError")
            ? "Could not reach TradingView. Check your connection and try again."
            : error instanceof Error ? error.message : "Market data is unavailable.");
      } finally {
        if (!controller.signal.aborted) {
          setScanning(false);
          timer = window.setTimeout(refresh, interval * 1000);
        }
      }
    }
    void refresh();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [config, activeTab]);

  const saveConfig = async (update: (current: Config) => Config) => {
    try {
      const next = validate(update(savedConfig.current));
      if (next === savedConfig.current) return true;
      localStorage.setItem(settingsKey, JSON.stringify(next));
      savedConfig.current = next;
      setConfig(next);
      setNotice("Settings saved on this device.");
      return true;
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not save settings.");
      return false;
    }
  };

  const isLive = Boolean(!scanError && (scanning || (scan.session && scan.session !== "paused")));
  return (
    <main className="app-shell">
      <header className="topbar">
        <a className="brand" href="#" aria-label="Momentum Scanner home">
          <span className="brand-icon"><Activity size={21} strokeWidth={2.5} /></span>
          <span>Momentum<span className="brand-light">Scanner</span></span>
        </a>
        <div className="topbar-actions">
          <button
            type="button"
            className="button button-secondary button-compact"
            onClick={() => void saveConfig(() => ({ ...defaults, DISABLED_SETTINGS: [] }))}
          >
            <RotateCcw size={14} /> Reset
          </button>
          <div className="connection" title={scan.last_scan ? `Last scan ${new Date(scan.last_scan).toLocaleTimeString()}` : undefined}>
            <span className={`live-dot${isLive ? " is-live" : ""}`} />
            <span>MARKET MONITOR</span>
          </div>
        </div>
      </header>

      <div className="page-content">
        <section className="panel settings-panel" aria-label="Filters">
          <div className="settings-header">
            <h2 className="panel-heading" id="settings-heading">
              <button
                type="button"
                className="settings-disclosure"
                aria-expanded={settingsExpanded}
                aria-controls="settings-content"
                aria-label={settingsExpanded ? "Collapse filters" : "Expand filters"}
                onClick={() => setSettingsExpanded((expanded) => !expanded)}
              >
                <span className="heading-icon"><SlidersHorizontal size={17} aria-hidden /></span>
                {!settingsExpanded && (
                  <span className="settings-summary">{formatActiveFilters(config)}</span>
                )}
              </button>
            </h2>
            <button
              type="button"
              className="settings-collapse"
              aria-expanded={settingsExpanded}
              aria-controls="settings-content"
              aria-label={settingsExpanded ? "Collapse scan settings" : "Expand scan settings"}
              onClick={() => setSettingsExpanded((expanded) => !expanded)}
            >
              <ChevronDown className="settings-chevron" size={18} aria-hidden />
            </button>
          </div>
          {!settingsExpanded && (notice) && (
            <div className="feedback settings-compact-feedback" role="status">{notice}</div>
          )}
          <div id="settings-content" className="settings-content" hidden={!settingsExpanded}>
            <div className="settings-grid">
              {settings.map((setting) => {
                const { key, label, description, step, displayUnit = 1 } = setting;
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
                        defaultValue={config[key] / displayUnit}
                        onBlur={(event) => {
                          const input = event.currentTarget;
                          const entered = input.valueAsNumber;
                          if (!Number.isFinite(entered)) {
                            input.value = String(config[key] / displayUnit);
                            return;
                          }
                          const value = displayUnit === 1 ? entered : Math.round(entered * displayUnit);
                          void saveConfig((current) => value === current[key] ? current : { ...current, [key]: value }).then((saved) => {
                            if (input.valueAsNumber === entered) {
                              input.value = String(saved ? value / displayUnit : (savedConfig.current?.[key] ?? config[key]) / displayUnit);
                            }
                          });
                        }}
                      />
                    </span>
                    <span className="field-description" title={description}>{description}</span>
                  </div>
                );
              })}
            </div>
            {notice && <div className="feedback settings-compact-feedback" role="status">{notice}</div>}
          </div>
        </section>

        {scanError && <p role="alert">{scanError}</p>}
        <div className="scanner-tabs" role="tablist" aria-label="Scanner views">
          {tabs.map((tab, index) => (
            <button
              key={tab.key}
              id={`scanner-tab-${tab.key}`}
              type="button"
              role="tab"
              aria-selected={activeTab === tab.key}
              aria-controls="scanner-results"
              tabIndex={activeTab === tab.key ? 0 : -1}
              className="scanner-tab"
              onClick={() => selectTab(tab.key)}
              aria-label={`${tab.label}: ${tabCounts[tab.key] ?? "count loading"}`}
              onKeyDown={(event) => {
                const nextIndex = event.key === "ArrowRight"
                  ? (index + 1) % tabs.length
                  : event.key === "ArrowLeft"
                  ? (index + tabs.length - 1) % tabs.length
                  : event.key === "Home"
                  ? 0
                  : event.key === "End"
                  ? tabs.length - 1
                  : index;
                if (nextIndex === index) return;
                event.preventDefault();
                const nextTab = tabs[nextIndex];
                selectTab(nextTab.key);
                document.getElementById(`scanner-tab-${nextTab.key}`)?.focus();
              }}
            >
              {tab.label} ({tabCounts[tab.key] ?? "…"})
            </button>
          ))}
        </div>
        <StockResults key={activeTab} scan={scan} />
        <footer className="page-footer">Stock results update after each scanner cycle.</footer>
      </div>

      {alerts.length > 0 && (
        <aside className="alert-stack" aria-live="polite" aria-label="Stock match notifications">
          {alerts.map((item) => (
            <div className="alert-toast" key={item.id} role="status">
              <div className="alert-toast-head">
                <div className="alert-toast-title">
                  <span className="alert-tab-badge"><Bell size={11} aria-hidden /> {item.tabLabel}</span>
                  <strong className="alert-ticker">{item.stock.ticker}</strong>
                  <span className="alert-price">{item.priceText}</span>
                </div>
                <button
                  type="button"
                  className="alert-dismiss"
                  aria-label={`Dismiss ${item.stock.ticker} alert`}
                  onClick={() => setAlerts((prev) => prev.filter((a) => a.id !== item.id))}
                >
                  <X size={14} aria-hidden />
                </button>
              </div>
              <div className="alert-metrics">
                <div><span>Vol</span><strong>{item.volumeText}</strong></div>
                <div><span>Rel Vol</span><strong>{item.relVolumeText}</strong></div>
                <div><span>Mkt Cap</span><strong>{item.marketCapText}</strong></div>
                <div><span>Float</span><strong>{item.freeFloatText}</strong></div>
                <div>
                  <span>5m Gain</span>
                  <strong className={(item.stock.change_5m_pct ?? 0) >= 0 ? "positive" : "negative"}>{item.gain5mText}</strong>
                </div>
              </div>
            </div>
          ))}
        </aside>
      )}
    </main>
  );
}

export default App;
