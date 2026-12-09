const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function fetchText(
  url,
  { fetchImpl = fetch, sleep = pause, now = Date.now } = {},
) {
  for (let attempt = 0; attempt < 3; attempt++) {
    let response;
    try {
      response = await fetchImpl(url, {
        headers: {
          "User-Agent":
            "quantumclock-bot (+https://github.com/alfred-pennyworth-ai/quantumclock)",
        },
        signal: AbortSignal.timeout(30000),
      });
      if (response.ok) return await response.text();
    } catch (error) {
      if (attempt === 2) throw error;
      await sleep(1000 * 2 ** attempt);
      continue;
    }
    if (response.status !== 429 && response.status < 500)
      throw new Error(`HTTP ${response.status}`);
    await response.body?.cancel();
    if (attempt === 2)
      throw new Error(`HTTP ${response.status}; request retries exhausted`);
    const retry = response.headers.get("retry-after");
    let delay = retry?.trim()
      ? /^-?\d+(\.\d+)?$/.test(retry.trim())
        ? Number(retry) * 1000
        : Date.parse(retry) - now()
      : NaN;
    if (!Number.isFinite(delay) || delay < 0) delay = 1000 * 2 ** attempt;
    if (delay > 120000)
      throw new Error(
        "Retry-After exceeds run budget; retaining previous data",
      );
    await sleep(delay);
  }
}
