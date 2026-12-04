type ReadSlot = { ready: () => void; signal?: AbortSignal; priority: () => number };
const waiting: ReadSlot[] = [];
let startTimer: ReturnType<typeof setTimeout> | undefined;
let lastStart = -Infinity;

function scheduleRead() {
  if (startTimer || !waiting.length) return;
  startTimer = setTimeout(() => {
    startTimer = undefined;
    waiting.sort((a, b) => b.priority() - a.priority());
    const slot = waiting.shift()!;
    if (!slot.signal?.aborted) lastStart = Date.now();
    slot.ready();
    scheduleRead();
  }, Math.max(0, 3_250 - (Date.now() - lastStart)));
}

export async function reader(url: string, signal?: AbortSignal, html = false, priority: boolean | (() => number) = false) {
  signal?.throwIfAborted();
  await new Promise<void>(ready => {
    waiting.push({ ready, signal, priority: typeof priority === "function" ? priority : () => priority ? Infinity : -Infinity });
    scheduleRead();
  });
  signal?.throwIfAborted();
  const timeout = AbortSignal.timeout(16_000);
  const response = await fetch(`https://r.jina.ai/${url}`, {
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    headers: html ? { "X-Respond-With": "html" } : undefined,
  });
  if (!response.ok) throw new Error(`Public feed returned HTTP ${response.status}.`);
  return response.text();
}
