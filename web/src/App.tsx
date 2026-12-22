import { useIsRestoring, useQueryClient } from "@tanstack/react-query";
import { useMarketPeriod, useScan } from "./useScans";
import { useEffect, useRef, useState } from "react";
import { Activity, Bell, ChevronDown, RefreshCw, RotateCcw, SlidersHorizontal, X } from "lucide-react";
import { useTurnoverNews } from "./stockNews";
import StockResults, { showCandidates, type ResultsMode, type ScanResults } from "./StockResults";
import {
  dispatchExternalAlerts,
  formatAlert,
  initAudioUnlock,
  isNotificationsEnabled,
  playAlertSound,
  showBrowserNotification,
  type StockAlert,
} from "./alerts";

import { defaults, loadConfig, settingsKey, validate, type Config, type NumericSetting, type ScanTab } from "./scanner";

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
  const [expanded, setExpanded] = useState(() => new Set<string>());
  function toggleDetails(ticker: string) {
    setExpanded(previous => {
      const next = new Set(previous);
      if (next.has(ticker)) next.delete(ticker);
      else next.add(ticker);
      return next;
    });
  }
  const client = useQueryClient();
  const current = useMarketPeriod();
  const turnover = useScan("turnover", config, current);
  const gainers = useScan("gainers", config, current);
  const dipped = useScan("dipped", config, current);
  const news = useTurnoverNews(turnover.data, gainers.data, dipped.data);
  const scans = { turnover: turnover.data, gainers: gainers.data, dipped: dipped.data, news };
  const errors = { turnover: turnover.error, gainers: gainers.error, dipped: dipped.error, news: turnover.error };
  const scanning = turnover.fetching || gainers.fetching || dipped.fetching;
  const restoring = useIsRestoring();
  const [modes, setModes] = useState<Partial<Record<ScanTab, ResultsMode>>>({});
  const scan = scans[activeTab] ?? { stocks: [], last_scan: null };
  const selectedScan = activeTab === "turnover" && modes.turnover === "news" ? "news" : activeTab;
  const scanError = errors[selectedScan];
  function count(tab: ScanTab): number | string {
    if (tab === "turnover" && modes.turnover === "news") return count("news");
    const result = scans[tab];
    if (!result) return errors[tab] ? "—" : "…";
    return showCandidates(result, modes[tab] ?? null) ? result.price_gain_rows?.length ?? 0 : result.stocks.length;
  }
  const [settingsExpanded, setSettingsExpanded] = useState(true);
  const [notice, setNotice] = useState("");
  const openedAt = useRef(Date.now());
  const [alerts, setAlerts] = useState<StockAlert[]>([]);
  const savedConfig = useRef(config);
  const alertedRef = useRef(new Map<string, number>());

  const selectTab = (tab: ScanTab) => {
    if (tab === activeTab) return;
    setActiveTab(tab);
  };

  useEffect(() => {
    initAudioUnlock();
  }, []);

  useEffect(() => {
    const result = scans[selectedScan];
    if (!result?.last_scan || Date.parse(result.last_scan) < openedAt.current || scanError) return;
    if (isNotificationsEnabled() && result.stocks.length && result.session && result.session !== "paused") {
      const nowMs = Date.now();
      const cooldownMs = 10 * 60_000;
      const freshAlerts: StockAlert[] = [];
      for (const stock of result.stocks) {
        const key = `${selectedScan}:${stock.ticker}`;
        const lastAlerted = alertedRef.current.get(key) ?? 0;
        if (nowMs - lastAlerted < cooldownMs) continue;
        alertedRef.current.set(key, nowMs);
        freshAlerts.push(formatAlert(selectedScan, stock));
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
  }, [selectedScan, scans[selectedScan], scanError]);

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
          <button type="button" className="button button-secondary button-compact"
            disabled={restoring} onClick={() => void client.refetchQueries({ type: "active" }, { cancelRefetch: false })}>
            <RefreshCw size={14} /> Refresh
          </button>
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
              aria-label={`${tab.label}: ${count(tab.key)}`}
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
              {tab.label} ({count(tab.key)})
            </button>
          ))}
        </div>
        {!restoring && <StockResults refreshing={scanning} key={activeTab} gainers={activeTab === "gainers"} dippers={activeTab === "dipped"} scan={scan} resultsMode={modes[activeTab] ?? null}
          expanded={expanded} toggleDetails={toggleDetails}
          news={activeTab === "turnover" ? scans.news ?? null : undefined}
          setResultsMode={mode => setModes(previous => ({ ...previous, [activeTab]: mode }))} />}
        <footer className="page-footer">Stock results refresh automatically during extended market hours.</footer>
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
