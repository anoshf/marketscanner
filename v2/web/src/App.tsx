import { useCallback, useEffect, useRef, useState } from "react";
import { Activity, ChevronDown, RotateCcw, SlidersHorizontal } from "lucide-react";
import StockResults, { type ScanResults } from "./StockResults";

type Config = {
  MIN_PRICE: number;
  MAX_PRICE: number;
  MIN_DAY_CHANGE_PCT: number;
  MIN_VOLUME: number;
  MIN_REL_VOLUME: number;
  MAX_FREE_FLOAT: number;
  MIN_TURNOVER_PCT: number;
  SUPPORT_TOLERANCE_PCT: number;
  SCAN_INTERVAL_SEC: number;
  ALERT_COOLDOWN_SEC: number;
  SLACK_ENABLED: boolean;
  SMS_ENABLED: boolean;
  EMAIL_ENABLED: boolean;
  DISABLED_SETTINGS: NumericSetting[];
};

type NotificationSetting = "SLACK_ENABLED" | "SMS_ENABLED" | "EMAIL_ENABLED";
type NumericSetting = Exclude<keyof Config, "DISABLED_SETTINGS" | NotificationSetting>;
type NotificationAvailability = Partial<Record<NotificationSetting, boolean>>;

const notificationChannels: { key: NotificationSetting; label: string }[] = [
  { key: "SLACK_ENABLED", label: "Slack notifications" },
  { key: "SMS_ENABLED", label: "Text alerts" },
  { key: "EMAIL_ENABLED", label: "Email alerts" },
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
  { key: "SUPPORT_TOLERANCE_PCT", label: "Support tolerance", description: "Requires a support bounce when on. 0.015 means 1.5%.", step: 0.001 },
  { key: "SCAN_INTERVAL_SEC", label: "Scan interval", description: "Seconds between scans. Uses 60 seconds when off.", step: 1 },
  { key: "ALERT_COOLDOWN_SEC", label: "Alert cooldown", description: "Extra wait between trading dates in seconds. Daily duplicate protection is always on.", step: 1 },
];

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
  const lastScan = scan.last_scan;
  const [notificationAvailable, setNotificationAvailable] = useState<NotificationAvailability>({});
  const [settingsExpanded, setSettingsExpanded] = useState(true);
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
    fetchJson<{ config: Config; defaults: Config; notification_available?: NotificationAvailability }>("/api/config")
      .then((result) => {
        if (active) {
          savedConfig.current = result.config;
          setConfig(result.config);
          setDefaults(result.defaults);
          setNotificationAvailable(result.notification_available ?? {});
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
            <div className="notification-controls" role="group" aria-label="Alert delivery">
              {notificationChannels.map(({ key, label }) => (
                <div className="notification-control" key={key}>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={config[key]}
                    aria-describedby={notificationAvailable[key] === false ? `${key}-setup` : undefined}
                    className="notification-switch"
                    onClick={() => void saveConfig((current) => ({ ...current, [key]: !current[key] }))}
                  >
                    <span>{label}</span>
                    <span className="notification-state" aria-hidden>{config[key] ? "On" : "Off"}</span>
                  </button>
                  {notificationAvailable[key] === false && (
                    <span className="notification-setup" id={`${key}-setup`}>Provider setup required</span>
                  )}
                  {config[key] && notificationAvailable[key] !== false && scan.alert_delivery?.[key] && (
                    <span className="notification-setup" role="status">
                      {scan.alert_delivery[key] === "accepted" ? "Last alert accepted" : "Last alert failed"}
                    </span>
                  )}
                </div>
              ))}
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
          {!settingsExpanded && (error || notice) && (
            <div className="feedback settings-compact-feedback" role="status">{error || notice}</div>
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
                    <span className="field-description">{description}</span>
                  </div>
                );
              })}
            </div>
            <div className="settings-footer">
              <span className="feedback" role="status">{error || notice}</span>
              <div className="actions">
                <button className="button button-secondary" onClick={() => void saveConfig((current) => ({
                  ...defaults, SLACK_ENABLED: current.SLACK_ENABLED,
                  SMS_ENABLED: current.SMS_ENABLED, EMAIL_ENABLED: current.EMAIL_ENABLED,
                }))}>
                  <RotateCcw size={16} /> Reset
                </button>
              </div>
            </div>
          </div>
        </section>

        <StockResults scan={scan} />
        <footer className="page-footer">Stock results update after each scanner cycle.</footer>
      </div>
    </main>
  );
}

export default App;
