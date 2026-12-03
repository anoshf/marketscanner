export async function reader(url: string, signal?: AbortSignal, html = false) {
  const timeout = AbortSignal.timeout(16_000);
  const response = await fetch(`https://r.jina.ai/${url}`, {
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    headers: html ? { "X-Respond-With": "html" } : undefined,
  });
  if (!response.ok) throw new Error(`Public feed returned HTTP ${response.status}.`);
  return response.text();
}
