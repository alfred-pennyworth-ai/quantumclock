import test from "node:test";
import assert from "node:assert/strict";
import { fetchText } from "../scripts/fetch-text.mjs";

function harness(statuses, retry) {
  let calls = 0;
  const delays = [];
  return {
    options: {
      fetchImpl: async () => {
        const status = statuses[calls++] ?? 200;
        return {
          ok: status === 200,
          status,
          text: async () => "",
          headers: new Headers(
            retry === undefined ? {} : { "retry-after": retry },
          ),
        };
      },
      sleep: async (delay) => {
        delays.push(delay);
      },
      now: () => Date.parse("2026-01-01T00:00:00Z"),
    },
    delays,
    calls: () => calls,
  };
}
test("4xx fails once; empty success body is returned for validation", async () => {
  const h = harness([404]);
  await assert.rejects(fetchText("https://example.org", h.options), /404/);
  assert.equal(h.calls(), 1);
  assert.deepEqual(h.delays, []);
  assert.equal(
    await fetchText("https://example.org", harness([200]).options),
    "",
  );
});
test("Retry-After numeric and dates honored; invalid and negative values fall back", async () => {
  for (const [header, delay] of [
    ["2", 2000],
    ["Thu, 01 Jan 2026 00:00:03 GMT", 3000],
    ["garbage", 1000],
    ["-1", 1000],
  ]) {
    const h = harness([429, 200], header);
    await fetchText("https://example.org", h.options);
    assert.deepEqual(h.delays, [delay]);
  }
});
test("over-budget backoff aborts and final failure never sleeps", async () => {
  const h = harness([503], "121");
  await assert.rejects(fetchText("https://example.org", h.options), /budget/);
  assert.equal(h.calls(), 1);
  assert.deepEqual(h.delays, []);
  const exhausted = harness([503, 503, 503]);
  await assert.rejects(
    fetchText("https://example.org", exhausted.options),
    /exhausted/,
  );
  assert.deepEqual(exhausted.delays, [1000, 2000]);
});
test("network errors retry with bounded exponential backoff", async () => {
  const h = harness([]);
  h.options.fetchImpl = async () => {
    throw Error("offline");
  };
  await assert.rejects(fetchText("https://example.org", h.options), /offline/);
  assert.deepEqual(h.delays, [1000, 2000]);
});

test("retryable response bodies are canceled before backoff and the next request", async () => {
  for (const status of [429, 503]) {
    const events = [];
    let calls = 0;
    const result = await fetchText("https://example.org", {
      fetchImpl: async () => {
        events.push("fetch");
        if (calls++) return new Response("ok");
        return {
          ok: false, status, headers: new Headers(),
          body: { cancel: async () => { events.push("cancel"); } },
        };
      },
      sleep: async () => { events.push("sleep"); },
    });
    assert.equal(result, "ok");
    assert.deepEqual(events, ["fetch", "cancel", "sleep", "fetch"]);
  }
});
