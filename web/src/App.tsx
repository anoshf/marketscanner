import { useCallback, useEffect, useRef, useState } from "react";
import { Activity, ChevronDown, RotateCcw, SlidersHorizontal } from "lucide-react";
import StockResults, { type ScanResults } from "./StockResults";

import { defaults, loadConfig, scanMarket, settingsKey, validate, type Config, type NumericSetting } from "./scanner";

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
  { key: "SUPPORT_TOLERANCE_PCT", label: "Support tolerance", description: "Requires a regular-hours bounce near a session or weekly low. 0.015 means 1.5%.", step: 0.001 },
  { key: "SCAN_INTERVAL_SEC", label: "Scan interval", description: "Seconds between scans. Uses 60 seconds when off.", step: 1, integer: true },
  { key: "ALERT_COOLDOWN_SEC", label: "Alert cooldown", description: "Extra wait between trading dates in seconds. Daily duplicate protection is always on.", step: 1, integer: true },
];

function App() {
  const [config, setConfig] = useState(loadConfig);
  const [scan, setScan] = useState<ScanResults>({ stocks: [], last_scan: null });
  const [settingsExpanded, setSettingsExpanded] = useState(true);
  const [scanError, setScanError] = useState("");
  const [notice, setNotice] = useState("");
  const [alert, setAlert] = useState("");
  const [scanning, setScanning] = useState(false);
  const [revision, setRevision] = useState(0);
  const savedConfig = useRef(config);
  const alertHistory = useRef<Record<string, { day: string; time: number }>>({});

  useEffect(() => {
    try {
      alertHistory.current = JSON.parse(localStorage.getItem("momentum-scanner-alerts") ?? "{}") ?? {};
    } catch {
      alertHistory.current = {};
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    let timer: number;
    const interval = config.DISABLED_SETTINGS.includes("SCAN_INTERVAL_SEC")
      ? defaults.SCAN_INTERVAL_SEC : config.SCAN_INTERVAL_SEC;
    async function refresh() {
      setScanning(true);
      try {
        const result = await scanMarket(config, new Date(), controller.signal);
        if (controller.signal.aborted) return;
        setScan((previous) => result.session === "paused" && previous.last_scan
          ? { ...previous, session: "paused", scan_note: result.scan_note } : result);
        setScanError("");
        if (config.alerts && result.trading_day) {
          const now = Date.now();
          const cooldown = config.DISABLED_SETTINGS.includes("ALERT_COOLDOWN_SEC") ? 0 : config.ALERT_COOLDOWN_SEC;
          const matches = result.stocks.filter(({ ticker }) => {
            const previous = alertHistory.current[ticker];
            return !previous || (previous.day !== result.trading_day && now - previous.time >= cooldown * 1000);
          });
          if (matches.length) {
            for (const { ticker } of matches) alertHistory.current[ticker] = { day: result.trading_day, time: now };
            try {
              localStorage.setItem("momentum-scanner-alerts", JSON.stringify(alertHistory.current));
            } catch {
              // In-memory alert history remains available for this session.
            }
            setAlert(`New matches · ${matches.map(({ ticker }) => ticker).join(", ")}`);
          }
        }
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
  }, [config, revision]);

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

  const lastScan = scan.last_scan;
  return (
    <main className="app-shell">
      <header className="topbar">
        <a className="brand" href="#" aria-label="Momentum Scanner home">
          <span className="brand-icon"><Activity size={21} strokeWidth={2.5} /></span>
          <span>Momentum<span className="brand-light">Scanner</span></span>
        </a>
        <div className="connection"><span className="live-dot" /> Browser scanner</div>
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
            <span>{scanning ? "Checking market…" : lastScan ? `Last scan ${new Date(lastScan).toLocaleTimeString()}` : scan.session === "paused" ? "Market scan paused" : "Waiting for first scan"}</span>
            <button className="button button-secondary" disabled={scanning} onClick={() => setRevision((value) => value + 1)}>Scan now</button>
          </div>
        </section>

        <section className="panel settings-panel" aria-labelledby="settings-heading">
          <div className="settings-header">
            <h2 className="panel-heading" id="settings-heading">
              <button
                type="button"
                className="settings-disclosure"
                aria-expanded={settingsExpanded}
                aria-controls="settings-content"
                aria-labelledby="settings-label"
                onClick={() => setSettingsExpanded((expanded) => !expanded)}
              >
                <span className="heading-icon"><SlidersHorizontal size={19} aria-hidden /></span>
                <span className="settings-heading-text">
                  <span id="settings-label">Scan settings</span>
                  {settingsExpanded && (
                    <span className="settings-description">Changes save automatically when you leave a field.</span>
                  )}
                </span>
              </button>
            </h2>
            <div className="notification-controls">
              <button type="button" role="switch" aria-checked={config.alerts} className="notification-switch"
                onClick={() => void saveConfig((current) => ({ ...current, alerts: !current.alerts }))}>
                <span>In-app alerts</span>
                <span className="notification-state" aria-hidden>{config.alerts ? "On" : "Off"}</span>
              </button>
            </div>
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
              <span className="feedback" role="status">{notice}</span>
              <div className="actions">
                <button className="button button-secondary" onClick={() => void saveConfig((current) => ({ ...defaults, DISABLED_SETTINGS: [], alerts: current.alerts }))}>
                  <RotateCcw size={16} /> Reset
                </button>
              </div>
            </div>
          </div>
        </section>

        {scanError && <p role="alert">{scanError}</p>}
        {alert && <div className="panel scan-alert" role="status">
          <span>{alert}</span>
          <button className="button button-secondary" onClick={() => setAlert("")}>Dismiss</button>
        </div>}
        <StockResults scan={scan} />
        <footer className="page-footer">Stock results update after each scanner cycle.</footer>
      </div>
    </main>
  );
}

export default App;
