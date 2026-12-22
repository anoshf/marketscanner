import { useQuery } from "@tanstack/react-query";
import { DAY, marketDate } from "./cache";
import { marketClock } from "./scanner";
import { useEffect, useRef, useState } from "react";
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
async function fetchHistory(ticker: string, session: Session, date: string, signal: AbortSignal): Promise<Point[]> {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?interval=5m&range=1d&includePrePost=true`;
  const text = await reader(url, signal);
  const data: ChartData = JSON.parse(text.slice(text.indexOf("{")));
  const series = data.chart?.result?.[0];
  const close = series?.indicators?.quote?.[0]?.close;
  const points = (series?.timestamp ?? []).flatMap((seconds, index) => {
    const price = close?.[index];
    const time = seconds * 1000;
    if (typeof price !== "number" || !Number.isFinite(price) || price <= 0 || !Number.isFinite(time)) return [];
    const bar = sessionTime(time, session);
    return bar.date === date && range(session, bar.minute) ? [{ time, price }] : [];
  });
  if (!points.length) throw new Error("No valid session candles.");
  return points;
}

function record(key: string, points: Point[]) {
  const merged = [...new Map([...(histories.get(key) ?? []), ...points].map(point => [point.time, point])).values()]
    .sort((a, b) => a.time - b.time).slice(-48);
  histories.set(key, merged);
  if (histories.size > 500) histories.delete(histories.keys().next().value!);
  return merged;
}

export function PriceSparkline({ ticker, session, price, checkedAt }: {
  ticker: string; session?: Session; price: number; checkedAt?: string;
}) {
  const chart = useRef<SVGSVGElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!chart.current) return;
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting));
    observer.observe(chart.current);
    return () => observer.disconnect();
  }, []);
  const time = checkedAt ? Date.parse(checkedAt) : NaN;
  const key = session && Number.isFinite(time) ? `${ticker}:${session}:${sessionTime(time, session).day}` : ticker;
  const [samples, setSamples] = useState<{ key: string; points: Point[] }>();
  useEffect(() => {
    if (!Number.isFinite(time) || !Number.isFinite(price) || price <= 0) return;
    setSamples({ key, points: record(key, [{ time, price }]) });
  }, [key, time, price]);

  const date = session && Number.isFinite(time) ? sessionTime(time, session).date : "";
  const symbol = ticker.replace(/\./g, "-");
  const { data: candles } = useQuery({
    queryKey: ["candles", symbol, "5m", "1d", session, date],
    enabled: Boolean(visible && session && session !== "overnight" && date),
    staleTime: () => marketDate() === date && marketClock(new Date()) === session ? 30_000 : 7 * DAY,
    queryFn: ({ signal }) => fetchHistory(symbol, session!, date, signal),
  });
  useEffect(() => {
    if (!candles) return;
    const recorded = histories.get(key) ?? [];
    histories.set(key, candles.filter(point => point.time <= time));
    setSamples({ key, points: record(key, recorded) });
  }, [candles, key, time]);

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
  return <svg ref={chart} className="price-sparkline" data-direction={direction} viewBox="0 0 56 22" role="img" aria-label={label}>
    <title>{label}</title>
    {values.length > 1
      ? <polyline points={line} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round" />
      : <path d="M4 11H52" stroke="currentColor" strokeDasharray="2 4" opacity=".55" />}
  </svg>;
}
