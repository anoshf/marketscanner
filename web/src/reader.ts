type ReadSlot = { ready: () => void; signal?: AbortSignal; urgent: boolean };
const waiting: ReadSlot[] = [];
let startTimer: ReturnType<typeof setTimeout> | undefined;
let lastStart = -Infinity;

function scheduleRead() {
  if (startTimer || !waiting.length) return;
  startTimer = setTimeout(() => {
    startTimer = undefined;
    const priority = waiting.findIndex(slot => slot.urgent);
    const [slot] = waiting.splice(priority < 0 ? 0 : priority, 1);
    if (!slot.signal?.aborted) lastStart = Date.now();
    slot.ready();
    scheduleRead();
  }, Math.max(0, 3_250 - (Date.now() - lastStart)));
}

export async function reader(url: string, signal?: AbortSignal, html = false, urgent = false) {
  signal?.throwIfAborted();
  await new Promise<void>(ready => {
    waiting.push({ ready, signal, urgent });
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
