import type { Stock } from "./StockResults";
import type { ScanTab } from "./scanner";

export const NOTIFICATIONS_ENABLED = false;

export const SMS_RECIPIENT = "+13233295156";
export const SLACK_WEBHOOK_KEY = "momentum-scanner-slack-webhook";
export const SMS_WEBHOOK_KEY = "momentum-scanner-sms-webhook";

export function isNotificationsEnabled(): boolean {
  if (NOTIFICATIONS_ENABLED) return true;
  if (typeof window === "undefined") return false;
  const { hostname } = window.location;
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1" || hostname === "[::1]";
}

export type StockAlert = {
  id: string;
  tab: ScanTab;
  tabLabel: string;
  stock: Stock;
  createdAt: number;
  priceText: string;
  gainText: string;
  gain5mText: string;
  volumeText: string;
  relVolumeText: string;
  marketCapText: string;
  freeFloatText: string;
};

const tabLabels: Record<ScanTab, string> = {
  turnover: "Turnover",
  news: "News",
  gainers: "Gainers",
  dipped: "Dippers",
};

const priceFormat = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 });
const compactFormat = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 2 });
const numberFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });

const formatSignedPct = (value: number | null | undefined) => {
  if (value == null || !Number.isFinite(value)) return "N/A";
  return `${value > 0 ? "+" : ""}${numberFormat.format(value)}%`;
};

export function formatAlert(tab: ScanTab, stock: Stock): StockAlert {
  return {
    id: `${tab}:${stock.ticker}:${Date.now()}`,
    tab,
    tabLabel: tabLabels[tab],
    stock,
    createdAt: Date.now(),
    priceText: `$${priceFormat.format(stock.price)}`,
    gainText: formatSignedPct(stock.day_change_pct),
    gain5mText: formatSignedPct(stock.change_5m_pct),
    volumeText: stock.volume != null ? compactFormat.format(stock.volume) : "N/A",
    relVolumeText: stock.rel_volume != null ? `${numberFormat.format(stock.rel_volume)}x` : "N/A",
    marketCapText: stock.market_cap != null ? `$${compactFormat.format(stock.market_cap)}` : "N/A",
    freeFloatText: stock.free_float != null ? compactFormat.format(stock.free_float) : "N/A",
  };
}

let audioContext: AudioContext | null = null;
let audioUnlocked = false;

function getAudioContext() {
  const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!audioContext) audioContext = new Ctor();
  return audioContext;
}

export function initAudioUnlock() {
  if (!isNotificationsEnabled() || audioUnlocked) return;
  audioUnlocked = true;
  const unlock = () => {
    const ctx = getAudioContext();
    if (ctx && ctx.state === "suspended") void ctx.resume().catch(() => {});
  };
  window.addEventListener("pointerdown", unlock, { passive: true });
  window.addEventListener("keydown", unlock, { passive: true });
}

export function playAlertSound() {
  if (!isNotificationsEnabled()) return;
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    if (ctx.state === "suspended") void ctx.resume().catch(() => {});
    const now = ctx.currentTime;
    const notes = [1046.5, 1318.51, 1567.98]; // C6 -> E6 -> G6 clean chime
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const start = now + idx * 0.09;
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, start);
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.14, start + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.28);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.3);
    });
  } catch {
    // Ignore audio context failures when blocked before user gesture
  }
}

export function showBrowserNotification(alert: StockAlert) {
  if (!isNotificationsEnabled()) return;
  if (typeof window === "undefined" || !("Notification" in window)) return;
  if (Notification.permission !== "granted") return;
  try {
    new Notification(`[${alert.tabLabel}] ${alert.stock.ticker} ${alert.priceText} (${alert.gainText})`, {
      body: `Vol ${alert.volumeText} · RelVol ${alert.relVolumeText} · MCap ${alert.marketCapText} · Float ${alert.freeFloatText} · 5m ${alert.gain5mText}`,
      tag: `${alert.tab}:${alert.stock.ticker}`,
    });
  } catch {
    // Ignore if OS/browser blocks Notification constructor
  }
}

function readWebhook(envValue: string | undefined, storageKey: string) {
  const fromStorage = typeof localStorage !== "undefined" ? localStorage.getItem(storageKey)?.trim() : "";
  return fromStorage || envValue?.trim() || "";
}

function buildTextMessage(alert: StockAlert) {
  return [
    `[${alert.tabLabel}] ${alert.stock.ticker} — ${alert.priceText} (${alert.gainText})`,
    `Vol: ${alert.volumeText} | RelVol: ${alert.relVolumeText} | 5m: ${alert.gain5mText}`,
    `MCap: ${alert.marketCapText} | Float: ${alert.freeFloatText}`,
  ].join("\n");
}

export async function dispatchExternalAlerts(alert: StockAlert) {
  if (!isNotificationsEnabled()) return;
  const text = buildTextMessage(alert);
  const slackUrl = readWebhook(import.meta.env.VITE_SLACK_WEBHOOK_URL, SLACK_WEBHOOK_KEY);
  const smsUrl = readWebhook(import.meta.env.VITE_SMS_WEBHOOK_URL, SMS_WEBHOOK_KEY);

  const tasks: Promise<unknown>[] = [];

  if (slackUrl) {
    const payload = JSON.stringify({
      text: `[${alert.tabLabel}] ${alert.stock.ticker} ${alert.priceText} (${alert.gainText})`,
      blocks: [
        {
          type: "section",
          text: {
            type: "mrkdwn",
            text: `*[${alert.tabLabel}] ${alert.stock.ticker}* — *${alert.priceText}* (${alert.gainText})`,
          },
          fields: [
            { type: "mrkdwn", text: `*Volume:* ${alert.volumeText}` },
            { type: "mrkdwn", text: `*Rel Vol:* ${alert.relVolumeText}` },
            { type: "mrkdwn", text: `*Market Cap:* ${alert.marketCapText}` },
            { type: "mrkdwn", text: `*Free Float:* ${alert.freeFloatText}` },
            { type: "mrkdwn", text: `*5m Gain:* ${alert.gain5mText}` },
          ],
        },
      ],
    });
    tasks.push(
      fetch(slackUrl, {
        method: "POST",
        mode: "no-cors",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ payload }).toString(),
      }).catch((err) => console.warn("Slack alert failed:", err)),
    );
  }

  if (smsUrl) {
    tasks.push(
      fetch(smsUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          to: SMS_RECIPIENT,
          message: text,
          tab: alert.tabLabel,
          stock: {
            ticker: alert.stock.ticker,
            price: alert.stock.price,
            volume: alert.stock.volume,
            rel_volume: alert.stock.rel_volume,
            market_cap: alert.stock.market_cap,
            free_float: alert.stock.free_float,
            change_5m_pct: alert.stock.change_5m_pct,
            day_change_pct: alert.stock.day_change_pct,
          },
        }),
      }).catch((err) => console.warn("SMS alert failed:", err)),
    );
  }

  if (tasks.length) await Promise.allSettled(tasks);
}
