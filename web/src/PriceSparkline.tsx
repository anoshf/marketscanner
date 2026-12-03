import { useEffect, useState } from "react";
import { reader } from "./reader";

type Point = { time: number; price: number };
type Session = "premarket" | "regular" | "afterhours" | "overnight";
type ChartData = { chart?: { result?: { timestamp?: number[]; indicators?: { quote?: { close?: (number | null)[] }[] } }[] } };
const sessions: Record<string, string> = { premarket: "Premarket", regular: "Regular hours", afterhours: "After-hours", overnight: "Overnight" };
const clock = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

function sessionTime(timestamp: number, session: Session) {
  const parts = Object.fromEntries(clock.formatToParts(timestamp).map(({ type, value }) => [type, value]));
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  const minute = Number(parts.hour) * 60 + Number(parts.minute);
  const day = session === "overnight" && minute < 240
    ? clock.format(timestamp - 4 * 3_600_000).split(",")[0] : clock.format(timestamp).split(",")[0];
  return { date, minute, day };
}

function range(session: Session, minute: number) {
  if (session === "premarket") return minute >= 240 && minute < 570;
  if (session === "regular") return minute >= 570 && minute < 960;
  return session === "afterhours" && minute >= 960 && minute < 1200;
}

const histories = new Map<string, Point[]>();
const seeds = new Map<string, { request: Promise<Point[]>; expires: number }>();

async function fetchHistory(ticker: string): Promise<ChartData> {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?interval=5m&range=1d&includePrePost=true`;
  const text = await reader(url);
  return JSON.parse(text.slice(text.indexOf("{")));
}

function getSeed(ticker: string, session: Session, time: number) {
  const date = sessionTime(time, session).date;
  const key = `${ticker}:${session}:${date}`;
  const cached = seeds.get(key);
  if (cached && cached.expires > Date.now()) return cached.request;
  const request = fetchHistory(ticker).then(data => {
    const series = data.chart?.result?.[0];
    const close = series?.indicators?.quote?.[0]?.close;
    return (series?.timestamp ?? []).flatMap((seconds, index) => {
      const price = close?.[index];
      const time = seconds * 1000;
      if (typeof price !== "number" || !Number.isFinite(price) || price <= 0 || !Number.isFinite(time)) return [];
      const bar = sessionTime(time, session);
      return bar.date === date && range(session, bar.minute) ? [{ time, price }] : [];
    });
  }).catch(() => []);
  seeds.set(key, { request, expires: Date.now() + 15 * 60_000 });
  if (seeds.size > 500) seeds.delete(seeds.keys().next().value!);
  return request;
}

function record(key: string, points: Point[]) {
  const merged = [...new Map([...(histories.get(key) ?? []), ...points].map(point => [point.time, point])).values()]
    .sort((a, b) => a.time - b.time).slice(-48);
  histories.set(key, merged);
  if (histories.size > 500) histories.delete(histories.keys().next().value!);
  return merged;
}

export function PriceSparkline({ ticker, session, price, checkedAt, visible }: {
  ticker: string; session?: Session; price: number; checkedAt?: string; visible: boolean;
}) {
  const time = checkedAt ? Date.parse(checkedAt) : NaN;
  const key = session && Number.isFinite(time) ? `${ticker}:${session}:${sessionTime(time, session).day}` : ticker;
  const [samples, setSamples] = useState<{ key: string; points: Point[] }>();
  useEffect(() => {
    if (!Number.isFinite(time) || !Number.isFinite(price) || price <= 0) return;
    setSamples({ key, points: record(key, [{ time, price }]) });
  }, [key, time, price]);

  useEffect(() => {
    if (!visible || !session || session === "overnight" || !Number.isFinite(time)) return;
    let active = true;
    void getSeed(ticker.replace(/\./g, "-"), session, time).then(points => {
      if (active && points.length) {
        const recorded = histories.get(key) ?? [];
        histories.set(key, points.filter(point => point.time <= time));
        setSamples({ key, points: record(key, recorded) });
      }
    });
    return () => { active = false; };
  }, [visible, key, ticker, session, time]);

  const points = samples?.key === key ? samples.points : [];
  const values = points.map(point => point.price);
  const last = values[values.length - 1];
  const first = values[0];
  const change = values.length > 1 ? (last - first) / first : 0;
  const direction = change > 0.0005 ? "rising" : change < -0.0005 ? "falling" : "flat";
  const label = values.length > 1
    ? `${sessions[session ?? ""] ?? "Session"} price trend: ${direction}, ${values.length} samples`
    : "Waiting for more prices to show a trend";
  const lower = values.length ? Math.min(...values) - last * 0.00025 : 0;
  const upper = values.length ? Math.max(...values) + last * 0.00025 : 1;
  const span = points.length > 1 ? points[points.length - 1].time - points[0].time : 1;
  const line = points.map(({ time, price }) => `${2 + 52 * (time - points[0].time) / span},${20 - 18 * (price - lower) / (upper - lower)}`).join(" ");
  return <svg className="price-sparkline" data-direction={direction} viewBox="0 0 56 22" role="img" aria-label={label}>
    <title>{label}</title>
    {values.length > 1
      ? <polyline points={line} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round" />
      : <path d="M4 11H52" stroke="currentColor" strokeDasharray="2 4" opacity=".55" />}
  </svg>;
}
