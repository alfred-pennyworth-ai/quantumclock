import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, writeFile, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import {
  parseBlock,
  hash256,
  isCandidate,
  verifiedInputs,
  fundingDetails,
  snapshot,
  BudgetError,
  createClient,
} from "../scripts/p2pk-lib.mjs";
import { windowSummary, netChanges, filterRange, coveredDays } from "../assets/p2pk-model.mjs";
import { scan, options } from "../scripts/p2pk-scan.mjs";
const sig = Buffer.from("300602010102010101", "hex");
const push = (b) => Buffer.concat([Buffer.from([b.length]), b]);
function fixture(witness = false, coinbase = false, script = push(sig)) {
  const header = Buffer.alloc(80);
  header.writeUInt32LE(1700000000, 68);
  const version = Buffer.from("01000000", "hex"),
    lock = Buffer.alloc(4);
  const base = Buffer.concat([
    Buffer.from([1]),
    Buffer.alloc(32, coinbase ? 0 : 1),
    Buffer.from(coinbase ? "ffffffff" : "00000000", "hex"),
    push(script),
    Buffer.from("ffffffff", "hex"),
    Buffer.from([1]),
    Buffer.alloc(8),
    Buffer.from([0]),
  ]);
  const legacy = Buffer.concat([version, base, lock]);
  const raw = witness
    ? Buffer.concat([
        version,
        Buffer.from([0, 1]),
        base,
        Buffer.from([1, 1, 2]),
        lock,
      ])
    : legacy;
  return {
    raw: Buffer.concat([header, Buffer.from([1]), raw]),
    legacy,
    header,
  };
}
test("legacy and segwit parser computes txids from non-witness bytes; detects malformed blocks", () => {
  for (const w of [false, true]) {
    const f = fixture(w),
      b = parseBlock(f.raw);
    const sha = (x) => createHash("sha256").update(x).digest();
    assert.equal(
      b.transactions[0].txid,
      Buffer.from(sha(sha(f.legacy)))
        .reverse()
        .toString("hex"),
    );
    assert.equal(b.hash, hash256(f.header));
    assert.equal(b.transactions[0].inputs[0].witness.length, w ? 1 : 0);
    assert.throws(() => parseBlock(f.raw.subarray(0, -1)), /Truncated/);
    assert.throws(
      () => parseBlock(Buffer.concat([f.raw, Buffer.from([0])])),
      /Trailing/,
    );
  }
});
test("candidate filter distinguishes sig-only P2PK, P2PKH, wrapped/real segwit, coinbase and non-push scripts", () => {
  const input = (script) => ({ script, witness: [], is_coinbase: false });
  assert.equal(isCandidate(input(push(sig))), true);
  assert.equal(
    isCandidate(input(Buffer.concat([Buffer.from([0]), push(sig)]))),
    true,
  ); // multisig superset
  assert.equal(
    isCandidate(input(Buffer.concat([push(sig), push(Buffer.alloc(33, 2))]))),
    false,
  );
  assert.equal(
    isCandidate(
      input(push(Buffer.concat([Buffer.from([0, 20]), Buffer.alloc(20)]))),
    ),
    false,
  );
  assert.equal(
    isCandidate({ ...input(push(sig)), witness: [Buffer.alloc(0)] }),
    false,
  );
  assert.equal(isCandidate({ ...input(push(sig)), is_coinbase: true }), false);
  assert.equal(isCandidate(input(Buffer.from([0xac]))), false);
  assert.equal(isCandidate(input(Buffer.from([76]))), false);
  assert.equal(
    isCandidate(input(Buffer.from([78, 255, 255, 255, 255]))),
    false,
  );
});
test("verification keeps only P2PK prevouts; funding year, age and era require verified metadata", () => {
  assert.deepEqual(
    verifiedInputs({
      vin: [
        { prevout: { scriptpubkey_type: "p2pk", value: 1 } },
        { prevout: { scriptpubkey_type: "multisig" } },
        { is_coinbase: true },
      ],
    }).map((v) => v.index),
    [0],
  );
  const time = Date.parse("2009-01-03T00:00:00Z") / 1000;
  const f = {
    status: { confirmed: true, block_height: 1, block_time: time },
    vin: [{ is_coinbase: true }],
  };
  const d = fundingDetails(f, time + 365.25 * 86400);
  assert.equal(d.funding_year, 2009);
  assert.equal(d.age_days, 365.3);
  assert.equal(d.age_years, undefined);
  assert.equal(d.coinbase_era, true);
  assert.equal(fundingDetails({ ...f, vin: [{}] }, time).coinbase_era, false);
  assert.equal(
    fundingDetails(
      {
        ...f,
        status: { ...f.status, block_time: Date.parse("2011-01-01") / 1000 },
      },
      time,
    ).coinbase_era,
    false,
  );
  assert.equal(fundingDetails({ status: {}, vin: [{}] }, time).age_days, null);
});
test("7/30/90 day windows require contiguous coverage and retained history; boundary is exclusive", () => {
  const end = 200 * 86400;
  const data = {
    coverage: { from_time: end - 100 * 86400, to_time: end },
    spends: [
      { time: end - 86400, sats: 50e8, inputs: [{}] },
      { time: end - 7 * 86400, sats: 1, inputs: [{}] },
    ],
  };
  for (const days of [7, 30, 90])
    assert.equal(
      windowSummary(data, days, end).sats,
      50e8 + (days === 7 ? 0 : 1),
    );
  assert.equal(windowSummary(data, 90, end + 1), null);
  assert.equal(
    windowSummary(
      { ...data, coverage: { ...data.coverage, from_time: end - 6 * 86400 } },
      7,
      end,
    ),
    null,
  );
  assert.equal(
    windowSummary({ ...data, retained_from_time: end - 5 * 86400 }, 7, end),
    null,
  );
});
test("daily, ISO week and calendar month net outflows label partial periods and missing dates", () => {
  const rows = [
    ["2026-11-29", 100],
    ["2026-11-30", 90],
    ["2026-12-01", 95],
    ["2026-12-02", 80],
  ];
  assert.equal(netChanges(rows, "day")[0].net_outflow_btc, 15);
  assert.equal(netChanges(rows, "week")[0].period, "2026-11-30");
  assert.equal(netChanges(rows, "week")[0].net_outflow_btc, 20);
  assert.equal(netChanges(rows, "month")[0].net_outflow_btc, 10);
  assert.equal(netChanges(rows, "month")[0].partial, true);
  assert.equal(netChanges([rows[0], rows[2]], "day")[0].available, false);
});
const block = (height, time = height) => ({
  height,
  hash: String(height),
  time,
  p2pk_spends: [],
});
test("snapshots extend both directions, reject gaps and resume cached heights", () => {
  let data = snapshot([block(10)], null, "fixed");
  data = snapshot([block(11)], data, "fixed");
  data = snapshot([block(9)], data, "fixed");
  assert.equal(data.coverage.blocks_scanned, 3);
  assert.equal(data.coverage.to_hash, "11");
  assert.throws(() => snapshot([block(13)], data), /contiguous/);
});
function clientHarness(responses, extra = {}) {
  let time = 0,
    i = 0;
  const calls = [],
    delays = [];
  const client = createClient({
    maxRequests: 30,
    maxMinutes: 10,
    now: () => time,
    random: () => 0,
    sleep: async (ms) => {
      delays.push(ms);
      time += ms;
    },
    fetchFn: async (url) => {
      calls.push({ url, time });
      const r = responses[i++] || { status: 200 };
      if (r.error) throw Error("offline");
      return {
        ok: r.status === 200,
        status: r.status,
        headers: new Headers(r.retry ? { "retry-after": r.retry } : {}),
        json: async () => 42,
      };
    },
    ...extra,
  });
  return { client, calls, delays };
}
test("client throttles hosts sequentially, honors Retry-After, retries network/5xx and enforces budgets", async () => {
  const h = clientHarness([
    { status: 429, retry: "2" },
    { status: 503 },
    { error: true },
    { status: 200 },
  ]);
  assert.equal(await h.client.get("/test"), 42);
  assert.match(h.calls[1].url, /blockstream/);
  for (let i = 1; i < h.calls.length; i++)
    if (new URL(h.calls[i].url).host === new URL(h.calls[i - 1].url).host)
      assert.ok(h.calls[i].time - h.calls[i - 1].time >= 1000);
  const b = clientHarness([], { maxRequests: 1 });
  await b.client.get("/a");
  await assert.rejects(b.client.get("/b"), /budget/i);
  const w = clientHarness([{ status: 429, retry: "100" }], { maxMinutes: 1 });
  assert.equal(await w.client.get("/a"), 42);
  const switcher = clientHarness(Array(6).fill({ status: 503 }));
  await switcher.client.get("/a");
  assert.match(switcher.calls.at(-1).url, /blockstream/);
});
async function workspace(t) {
  const dir = await mkdtemp(join(tmpdir(), "p2pk-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return {
    cacheDir: dir,
    output: join(dir, "p2pk-spends.json"),
    maxBlocks: 3,
    maxRequests: 100,
    maxMinutes: 1,
  };
}
test("incremental scan continues committed coverage without cache; cached blocks skip downloads", async (t) => {
  const o = await workspace(t);
  const data = snapshot([block(10)], null, "fixed");
  await writeFile(o.output, JSON.stringify(data));
  const calls = [];
  const f = fixture();
  const hash = hash256(f.header);
  const client = {
    requests: 0,
    get: async (path) => {
      calls.push(path);
      if (path === "/blocks/tip/height") return 14;
      if (path === "/block-height/10") return "10";
      if (path.startsWith("/block-height/")) return hash;
      if (path.endsWith("/raw")) return f.raw;
      if (path.startsWith("/tx/"))
        return {
          txid: parseBlock(f.raw).transactions[0].txid,
          status: { block_hash: hash },
          vin: [{ prevout: { scriptpubkey_type: "p2pkh" } }],
        };
      throw Error(path);
    },
  };
  const result = await scan(o, client);
  assert.equal(result.processed, 2);
  assert.ok(calls.includes("/block-height/11"));
  assert.ok(!calls.includes("/block-height/9"));
  assert.equal(JSON.parse(await readFile(o.output)).coverage.to_height, 12);
  await writeFile(o.output, JSON.stringify(data));
  calls.length = 0;
  await scan(o, client);
  assert.equal(calls.filter((p) => p.endsWith("/raw")).length, 0);
});
test("reorg rolls back cached heights and replaces stale spends; backfill checkpoints remain contiguous", async (t) => {
  const o = await workspace(t);
  o.maxBlocks = 1;
  const f = fixture(false, false, Buffer.alloc(0));
  const hash = hash256(f.header);
  const first = { ...block(10, 1700000000), hash: "anchor" };
  const prior = snapshot([
    first,
    {
      ...block(11, 1700000001),
      p2pk_spends: [
        { txid: "old", height: 11, time: 1700000001, sats: 1, inputs: [] },
      ],
    },
  ]);
  await writeFile(o.output, JSON.stringify(prior));
  const client = {
    get: async (p) =>
      p === "/blocks/tip/height"
        ? 14
        : p === "/block-height/11"
          ? hash
          : p === "/block-height/10"
            ? "anchor"
            : p.endsWith("/raw")
              ? f.raw
              : hash,
  };
  await scan(o, client);
  const result = JSON.parse(await readFile(o.output));
  assert.equal(result.coverage.from_height, 10);
  assert.equal(result.coverage.to_height, 11);
  assert.deepEqual(result.spends, []);
  const b = await workspace(t);
  b.backfillDays = 90;
  await scan(b, {
    get: async (p) =>
      p === "/blocks/tip/height" ? 20 : p.endsWith("/raw") ? f.raw : hash,
  });
  const back = JSON.parse(await readFile(b.output));
  assert.equal(back.coverage.from_height, 16);
  assert.equal(back.coverage.to_height, 18);
  assert.equal(back.coverage.blocks_scanned, 3);
});
test("CLI backfill removes incremental block default, explicit limits stay bounded", () => {
  assert.equal(
    options(["--backfill-days", "90"]).maxBlocks,
    Number.MAX_SAFE_INTEGER,
  );
  assert.equal(
    options(["--backfill-days", "90", "--max-blocks", "3"]).maxBlocks,
    3,
  );
  assert.throws(() => options(["--max-requests", "NaN"]));
  assert.equal(options(["--rebuild-from-cache"]).rebuildFromCache, true);
});
async function render(data, daily = null) {
  const element = () => ({
    textContent: "",
    children: [],
    hidden: false,
    value: "day",
    append(...c) {
      this.children.push(...c);
    },
    replaceChildren(...c) {
      this.children = c;
    },
    addEventListener(n, f) {
      this[n] = f;
    },
  });
  const nodes = new Map(),
    node = (id) => {
      if (!nodes.has(id)) nodes.set(id, element());
      return nodes.get(id);
    };
  const source = (await readFile("assets/p2pk.js", "utf8")).replace(
    /^import[^\n]+\n/gm,
    "",
  );
  await vm.runInNewContext(`(async()=>{${source}\n})()`, {
    document: { getElementById: node, createElement: element, querySelectorAll: () => [] },
    Intl,
    windowSummary,
    netChanges,
    filterRange,
    coveredDays,
    drawChart: (container, rows) => { container.innerHTML = JSON.stringify(rows); },
    renderGrossAndExplanation: () => {},
    fetch: async (url) => ({
      ok: true,
      json: async () =>
        url.includes("p2pk-spends")
          ? data
          : url.includes("p2pk-daily")
            ? daily
            : null,
    }),
  });
  return node;
}
test("page renders unavailable, ≥50 BTC highlight, era, destination amounts and 200-row cap", async () => {
  const empty = await render(null);
  assert.match(empty("coverage").textContent, /Unavailable/);
  assert.match(
    empty("outflow-cards").children[0].children[1].textContent,
    /Unavailable/,
  );
  const spend = {
    txid: "a".repeat(64),
    height: 10,
    time: 1700000000,
    sats: 50e8,
    inputs: [
      {
        sats: 50e8,
        funding_year: 2009,
        coinbase: true,
        coinbase_era: true,
        age_days: 4000,
        age_years: 10,
        funding_height: 1,
      },
    ],
    destinations: { v0_p2wpkh: 49e8, p2tr: 1e8 },
  };
  const n = await render(
    {
      coverage: {
        from_height: 1,
        to_height: 10,
        from_time: 1699990000,
        to_time: 1700000000,
        blocks_scanned: 10,
      },
      spends: Array(205).fill(spend),
    },
    [
      ["2026-01-01", 100],
      ["2026-01-02", 90],
    ],
  );
  assert.equal(n("spend-feed").children.length, 25);
  assert.equal(n("spend-feed").children[0].className, "spend large-move");
  assert.match(
    n("spend-feed").children[0].children[2].children[1].textContent,
    /2009–2010 coinbase era/,
  );
  assert.match(
    n("spend-feed").children[0].children[3].textContent,
    /P2PK → P2WPKH, P2TR/,
  );
  for (let i = 0; i < 8; i++) n("show-more").click();
  assert.equal(n("spend-feed").children.length, 200);
  assert.equal(n("show-more").hidden, true);
  assert.match(n("net-rows").children[0].children[1].textContent, /10/);
});
test("published P2PK schema reports unavailability or coherent coverage without inventing values", async () => {
  const d = JSON.parse(await readFile("data/p2pk-spends.json", "utf8"));
  assert.equal(d.schema_version, 1);
  if (!d.coverage) {
    assert.ok(d.unavailable_reason);
    assert.deepEqual(d.spends, []);
    return;
  }
  const c = d.coverage;
  assert.equal(c.blocks_scanned, c.to_height - c.from_height + 1);
  assert.match(c.to_hash, /^[a-f0-9]{64}$/);
  for (const s of d.spends) {
    assert.ok(s.height >= c.from_height && s.height <= c.to_height);
    if (s.inputs)
      assert.equal(
        s.sats,
        s.inputs.reduce((n, i) => n + i.sats, 0),
      );
    else {
      assert.ok(Number.isInteger(s.input_count) && s.input_count > 0);
      assert.ok(
        Number.isInteger(s.coinbase_era_inputs) &&
          s.coinbase_era_inputs >= 0 &&
          s.coinbase_era_inputs <= s.input_count,
      );
    }
    assert.ok(Number.isSafeInteger(s.sats) && s.sats >= 0);
  }
  assert.ok(d.totals.txs >= d.spends.length);
  assert.ok(
    d.totals.inputs >=
      d.spends.reduce((n, s) => n + (s.input_count ?? s.inputs.length), 0),
  );
  assert.ok(d.totals.sats >= d.spends.reduce((n, s) => n + s.sats, 0));
  for (const days of [7, 30, 90]) {
    assert.deepEqual(
      d.windows[days],
      windowSummary({ ...d, windows: undefined }, days, c.to_time),
    );
    if (
      c.from_time <= c.to_time - days * 86400 &&
      (d.window_history_from_time ?? d.retained_from_time ?? c.from_time) <=
        c.to_time - days * 86400
    )
      assert.ok(
        d.windows[days],
        `${days}-day covered window must be available`,
      );
  }
  assert.ok(d.largest.length <= 10);
  for (let i = 1; i < d.largest.length; i++)
    assert.ok(d.largest[i - 1].sats >= d.largest[i].sats);
});

test("Esplora text hashes are read as text, JSON metadata as JSON, and raw blocks as bytes", async () => {
  const client = createClient({
    sleep: async () => {},
    fetchFn: async () => ({
      ok: true,
      text: async () => "abc\n",
      json: async () => 123,
      arrayBuffer: async () => new Uint8Array([1, 2]).buffer,
    }),
  });
  assert.equal(await client.get("/block-height/1"), "abc");
  assert.equal(await client.get("/blocks/tip/height"), 123);
  assert.deepEqual(
    await client.get("/block/abc/raw", 0, true),
    Buffer.from([1, 2]),
  );
});

test("complete verified transaction pipeline caches distinct funding txids and checkpoints before budget stop", async (t) => {
  const o = await workspace(t),
    f = fixture(),
    parsed = parseBlock(f.raw);
  o.maxBlocks = 1;
  const fundingId = "b".repeat(64);
  let fundingCalls = 0;
  const client = {
    get: async (path) => {
      if (path === "/blocks/tip/height") return 12;
      if (path.startsWith("/block-height/")) return parsed.hash;
      if (path.endsWith("/raw")) return f.raw;
      if (path === "/tx/" + parsed.transactions[0].txid)
        return {
          txid: parsed.transactions[0].txid,
          status: { block_hash: parsed.hash },
          vin: [0, 1].map((vout) => ({
            txid: fundingId,
            vout,
            prevout: { scriptpubkey_type: "p2pk", value: 25e8 },
          })),
          vout: [{ scriptpubkey_type: "v1_p2tr", value: 49e8 }],
        };
      if (path === "/tx/" + fundingId) {
        fundingCalls++;
        return {
          txid: fundingId,
          status: { confirmed: true, block_height: 1, block_time: 1231006505 },
          vin: [{ is_coinbase: true }],
        };
      }
      throw Error(path);
    },
  };
  const result = await scan(o, client);
  assert.equal(result.verified, 1);
  assert.equal(fundingCalls, 1);
  const d = JSON.parse(await readFile(o.output));
  assert.equal(d.spends[0].sats, 50e8);
  assert.equal(d.spends[0].inputs[0].coinbase_era, true);
  await writeFile(o.output, JSON.stringify({ coverage: null }));
  await rm(join(o.cacheDir, "blocks", "10.json"));
  await scan(o, client);
  assert.equal(fundingCalls, 1);
});

test("Retry-After dates and long cooldowns prevent early retries; invalid headers use exponential fallback", async () => {
  for (const [retry, expected] of [
    ["Thu, 01 Jan 1970 00:00:02 GMT", 30000],
    ["invalid", 30000],
  ]) {
    const h = clientHarness([{ status: 429, retry }, { status: 200 }], {
      maxRequests: 100,
    });
    await h.client.get("/a");
    // The healthy host runs immediately, while the rate-limited host waits.
    assert.match(h.calls[1].url, /blockstream/);
    for (let i = 0; i <= expected / 1000; i++) await h.client.get("/next");
    const retryCall = h.calls.slice(1).find((c) => c.url.includes("mempool"));
    assert.ok(retryCall.time >= expected);
  }
  const h = clientHarness([
    { status: 429, retry: "600" },
    { status: 200 },
    { status: 200 },
  ]);
  await h.client.get("/a");
  await h.client.get("/b");
  assert.match(h.calls[0].url, /mempool/);
  assert.ok(h.calls.slice(1).every((c) => c.url.includes("blockstream")));
});

test("budget stop after completed blocks preserves valid coverage; interrupted candidates never checkpoint", async (t) => {
  const { BudgetError } = await import("../scripts/p2pk-lib.mjs");
  const o = await workspace(t),
    f = fixture(false, false, Buffer.alloc(0));
  let n = 0;
  const result = await scan(o, {
    get: async (p) => {
      if (p === "/blocks/tip/height") return 15;
      if (p.endsWith("/raw")) {
        if (n++) throw new BudgetError("budget");
        return f.raw;
      }
      return hash256(f.header);
    },
  });
  assert.equal(result.processed, 1);
  const d = JSON.parse(await readFile(o.output));
  assert.equal(d.coverage.blocks_scanned, 1);
  const interrupted = await workspace(t),
    candidate = fixture();
  const r = await scan(interrupted, {
    get: async (p) => {
      if (p === "/blocks/tip/height") return 15;
      if (p.startsWith("/tx/")) throw new BudgetError("budget");
      return p.endsWith("/raw") ? candidate.raw : hash256(candidate.header);
    },
  });
  assert.equal(r.processed, 0);
  await assert.rejects(readFile(interrupted.output), { code: "ENOENT" });
});

test("fresh-runner reorg uses recent committed anchors without dropping historical coverage", async (t) => {
  for (const depth of [7, 8, 9, 10, 11]) {
    const anchor = 100 - depth;
    const o = await workspace(t);
    o.maxBlocks = 1;
    const prior = snapshot(
      Array.from({ length: 100 }, (_, i) => block(i + 1, 1700000000 + i)),
    );
    await writeFile(o.output, JSON.stringify(prior));
    const f = fixture(false, false, Buffer.alloc(0)),
      hash = hash256(f.header);
    const result = await scan(o, {
      get: async (p) => {
        if (p === "/blocks/tip/height") return 103;
        if (p === "/block-height/100") return "changed";
        if (p === `/block-height/${anchor}`) return String(anchor);
        if (p === `/block/${anchor}`)
          return { timestamp: 1700000000 + anchor - 1 };
        if (p.endsWith("/raw")) return f.raw;
        return hash;
      },
    });
    assert.equal(result.processed, 1);
    const d = JSON.parse(await readFile(o.output));
    assert.equal(d.coverage.from_height, 1);
    assert.equal(d.coverage.to_height, anchor + 1);
    assert.ok(d.coverage.recent_blocks.every((b) => b.height <= anchor + 1));
  }
});

test("daily history export contains every source observation, compact and deterministic", async (t) => {
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const { resolve } = await import("node:path");
  const o = await workspace(t),
    csv = await readFile("tests/fixtures/exposure.csv", "utf8");
  const run = promisify(execFile);
  const source = `globalThis.fetch=async url=>({ok:true,text:async()=>url.includes('exposure.csv')?${JSON.stringify(csv)}:url.includes('height')?'123456':JSON.stringify({USD:1,EUR:1,GBP:1,time:1700000000})});await import(${JSON.stringify(new URL("../scripts/build-data.mjs", import.meta.url).href)});`;
  await run(process.execPath, ["--input-type=module", "-e", source], {
    cwd: o.cacheDir,
  });
  const raw = await readFile(join(o.cacheDir, "data/p2pk-daily.json"), "utf8");
  const { parseCSV } = await import("../scripts/data-lib.mjs");
  assert.deepEqual(
    JSON.parse(raw),
    parseCSV(csv).map((r) => [r.date, r.p2pk_exposed_btc]),
  );
  assert.equal(raw, JSON.stringify(JSON.parse(raw)) + "\n");
  assert.ok(Buffer.byteLength(raw) < 1000000);
});

test("4xx fails over, cancels bodies, and final retries never back off", async () => {
  for (const status of [403, 404, 429, 503]) {
    let cancelled = 0;
    const h = clientHarness([], {
      fetchFn: async (url) =>
        url.includes("mempool")
          ? {
              ok: false,
              status,
              headers: new Headers({ "retry-after": "600" }),
              body: { cancel: async () => cancelled++ },
            }
          : { ok: true, json: async () => 42 },
    });
    assert.equal(await h.client.get("/a"), 42);
    assert.equal(cancelled, 1);
  }
  const h = clientHarness(Array(12).fill({ status: 503 }));
  await assert.rejects(
    h.client.get("/a"),
    (e) => !(e instanceof BudgetError) && /unavailable/.test(e.message),
  );
  assert.ok(!h.delays.includes(32000));
});
test("batch prepends and height replacement preserve contiguous coverage without stale spends", () => {
  const prior = snapshot(Array.from({ length: 6 }, (_, i) => block(100 + i)));
  const b = {
    ...block(100),
    p2pk_spends: [{ txid: "old", height: 100, time: 100, sats: 1, inputs: [] }],
  };
  const data = snapshot(
    [block(98), block(99), block(100)],
    snapshot([b], prior),
  );
  assert.equal(data.coverage.from_height, 98);
  assert.equal(data.coverage.to_height, 105);
  assert.deepEqual(data.spends, []);
});
test("old round-one cache resumes without block hash/raw requests; offline rebuild stops at gap", async (t) => {
  const o = await workspace(t);
  await mkdir(join(o.cacheDir, "blocks"));
  for (const height of [96, 97, 98, 100])
    await writeFile(
      join(o.cacheDir, "blocks", `${height}.json`),
      JSON.stringify(block(height)),
    );
  const calls = [];
  const resumed = await scan(
    { ...o, maxBlocks: 903 },
    {
      get: async (p) => {
        calls.push(p);
        if (p === "/blocks/tip/height") return 1000;
        throw Error(p);
      },
    },
  );
  assert.equal(resumed.processed, 3);
  assert.equal(resumed.error, "/block-height/99");
  assert.equal(calls.filter((p) => /\/(96|97|98)\b/.test(p)).length, 0);
  const rebuilt = await scan(
    {
      ...o,
      rebuildFromCache: true,
      output: join(o.cacheDir, "new", "out.json"),
    },
    {
      get: async () => {
        throw Error("network forbidden");
      },
    },
  );
  assert.equal(rebuilt.requests, 0);
  assert.equal(rebuilt.coverage.from_height, 100);
  assert.equal(rebuilt.coverage.to_height, 100);
});
test("duplicate chart dates never produce NaN; gap weeks and months are unavailable", async () => {
  const n = await render(null, [
    ["2026-01-01", 10],
    ["2026-01-01", 9],
  ]);
  assert.doesNotMatch(n("balance-chart").innerHTML, /NaN|Infinity/);
  for (const period of ["week", "month"]) {
    const r = netChanges(
      [
        ["2026-01-01", 10],
        ["2026-01-03", 8],
      ],
      period,
    )[0];
    assert.equal(r.available, false);
    assert.equal(r.partial, true);
  }
});
test("compaction keeps full totals, windows and largest moves under one megabyte", () => {
  const end = 120 * 86400;
  const spends = Array.from({ length: 1600 }, (_, i) => ({
    txid: i.toString(16).padStart(64, "0"),
    height: 2,
    time: end - i * 6000,
    sats: 1000,
    inputs: [
      { sats: 1000, funding_year: 2009, age_days: 100, coinbase_era: true },
    ],
    destinations: { p2tr: 1000 },
  }));
  const data = snapshot([
    block(1, 0),
    { ...block(2, end), p2pk_spends: spends },
  ]);
  assert.equal(data.spends.filter((s) => s.inputs).length, 300);
  assert.equal(data.totals.inputs, 1600);
  assert.deepEqual(data.windows[90], {
    sats: 1296000,
    txs: 1296,
    inputs: 1296,
  });
  assert.deepEqual(
    data.windows[90],
    windowSummary({ ...data, windows: undefined }, 90, end),
  );
  assert.equal(data.largest.length, 10);
  assert.ok(Buffer.byteLength(JSON.stringify(data)) < 1000000);
});

test("recent cache mismatch reuses verified hash without a duplicate lookup", async (t) => {
  const o = await workspace(t);
  o.maxBlocks = 1;
  await mkdir(join(o.cacheDir, "blocks"));
  await writeFile(
    join(o.cacheDir, "blocks", "10.json"),
    JSON.stringify(block(10)),
  );
  const f = fixture(false, false, Buffer.alloc(0));
  const calls = [];
  const result = await scan(o, {
    get: async (p) => {
      calls.push(p);
      return p === "/blocks/tip/height"
        ? 12
        : p.endsWith("/raw")
          ? f.raw
          : hash256(f.header);
    },
  });
  assert.equal(result.processed, 1);
  assert.equal(calls.filter((p) => p === "/block-height/10").length, 1);
});

test("size fallback bounds 2500 large legacy spends and a thousand-input consolidation", async (t) => {
  const input = {
    sats: 50e8,
    funding_year: 2009,
    funding_height: 1,
    funding_time: 1231006505,
    age_days: 5000.12345,
    age_years: 13.69,
    coinbase: true,
    coinbase_era: true,
    txid: "f".repeat(64),
    vout: 0,
  };
  const make = (i, time = 200 * 86400) => ({
    txid: i.toString(16).padStart(64, "0"),
    height: 2,
    time,
    sats: 50e8,
    inputs: [{ ...input }],
    destinations: { p2tr: 50e8 },
  });
  for (const spends of [
    Array.from({ length: 2500 }, (_, i) => make(i)),
    [
      {
        ...make(1),
        sats: 1000 * 50e8,
        inputs: Array.from({ length: 1000 }, () => ({ ...input })),
      },
    ],
  ]) {
    const data = snapshot([
      block(1, 0),
      { ...block(2, 200 * 86400), p2pk_spends: spends },
    ]);
    assert.ok(Buffer.byteLength(JSON.stringify(data)) < 1000000);
    assert.equal(
      data.totals.sats,
      spends.reduce((n, s) => n + s.sats, 0),
    );
    assert.equal(
      data.totals.inputs,
      spends.reduce((n, s) => n + s.inputs.length, 0),
    );
    assert.deepEqual(
      windowSummary({ ...data, windows: undefined }, 90, data.coverage.to_time),
      data.windows[90],
    );
    assert.equal(data.largest[0].sats, spends[0].sats);
    const o = await workspace(t);
    await mkdir(join(o.cacheDir, "blocks"));
    await writeFile(
      join(o.cacheDir, "blocks", "2.json"),
      JSON.stringify({ ...block(2, 200 * 86400), p2pk_spends: spends }),
    );
    await scan({ ...o, rebuildFromCache: true });
    assert.ok((await readFile(o.output)).length < 1000000);
  }
  const old = Array.from({ length: 4500 }, (_, i) =>
    make(i, i < 4000 ? 1 : 200 * 86400),
  );
  let data = snapshot([
    block(1, 0),
    { ...block(2, 200 * 86400), p2pk_spends: old },
  ]);
  assert.ok(data.retained_from_time >= 80 * 86400);
  assert.equal(data.totals.txs, 4500);
  assert.equal(data.windows[90].txs, 500);
  data = snapshot([block(3, 201 * 86400)], data);
  assert.equal(data.totals.txs, 4500);
  assert.equal(data.largest.length, 10);
  assert.equal(data.windows[90].txs, 500);
});

test("offline rebuild uses newest run despite old islands; endpoints refresh", async (t) => {
  const o = await workspace(t);
  await mkdir(join(o.cacheDir, "blocks"));
  for (const h of [10, 11, 50, 51, 52, 53, 54, 55])
    await writeFile(
      join(o.cacheDir, "blocks", `${h}.json`),
      JSON.stringify(block(h)),
    );
  const r = await scan(
    { ...o, rebuildFromCache: true },
    { get: () => assert.fail("offline") },
  );
  assert.equal(r.coverage.from_height, 50);
  assert.equal(r.coverage.to_height, 55);
  const data = snapshot(
    [
      { ...block(50, 500), hash: "new-from" },
      { ...block(55, 550), hash: "new-to" },
    ],
    snapshot(Array.from({ length: 6 }, (_, i) => block(50 + i))),
  );
  assert.equal(data.coverage.from_hash, "new-from");
  assert.equal(data.coverage.to_hash, "new-to");
  assert.equal(data.coverage.from_time, 500);
  assert.equal(data.coverage.to_time, 550);
});

test("compacted UI uses published counts and singular input details", async () => {
  const s = {
    txid: "a".repeat(64),
    height: 2,
    time: 120 * 86400,
    sats: 50e8,
    input_count: 1,
    coinbase_era_inputs: 1,
    min_funding_year: 2009,
    max_funding_year: 2009,
    oldest_age_days: 5000,
    destinations: { p2tr: 50e8 },
  };
  const d = snapshot([block(1, 0), { ...block(2, s.time), p2pk_spends: [s] }]);
  d.totals = { txs: 123, inputs: 456, sats: 50e8 };
  const n = await render(d);
  assert.match(n("scan-counts").textContent, /123 transactions \/ 456/);
  assert.match(
    n("outflow-cards").children[0].children[2].textContent,
    /1 P2PK input \/ 1 transaction$/,
  );
  assert.match(
    n("spend-feed").children[0].children[2].children[1].textContent,
    /1 coinbase-era input ·/,
  );
});

test("rollback is published before a budget stop without fetching block metadata", async (t) => {
  const o = await workspace(t);
  const initial = snapshot([block(10), block(11)]);
  await writeFile(o.output, JSON.stringify(initial));
  const calls = [];
  await scan(o, {
    get: async (p) => {
      calls.push(p);
      if (p === "/blocks/tip/height") return 13;
      if (p === "/block-height/11") return "changed";
      if (p === "/block-height/10") return "10";
      assert.fail(p);
    },
    checkBudget: () => {
      throw new BudgetError("stop");
    },
  });
  const data = JSON.parse(await readFile(o.output));
  assert.equal(data.coverage.to_height, 10);
  assert.deepEqual(data.totals, { txs: 0, inputs: 0, sats: 0 });
  assert.equal(calls.filter((p) => p.startsWith("/block/")).length, 0);
});

test("checkpoints every 25 verified blocks and saves progress on non-budget error", async (t) => {
  const o = await workspace(t);
  await mkdir(join(o.cacheDir, "blocks"));
  for (let h = 1; h <= 26; h++)
    await writeFile(
      join(o.cacheDir, "blocks", `${h}.json`),
      JSON.stringify(block(h)),
    );

  let checks = 0;
  const result = await scan(
    { ...o, maxBlocks: 28 },
    {
      get: async (p) => {
        if (p === "/blocks/tip/height") return 31;
        if (/^\/block-height\/(2[0-6])$/.test(p)) return p.split("/").at(-1);
        assert.equal(
          JSON.parse(await readFile(o.output)).coverage.to_height,
          26,
        );
        throw Error("offline");
      },
      checkBudget: () => {
        checks++;
        if (checks <= 25) assert.equal(existsSync(o.output), false);
        else
          assert.equal(
            JSON.parse(readFileSync(o.output)).coverage.to_height,
            26,
          );
      },
    },
  );
  // Initial range is 2..29: 25 completed cached blocks, then a network failure.
  assert.equal(result.processed, 25);
  assert.equal(result.error, "offline");
  assert.equal(JSON.parse(await readFile(o.output)).coverage.to_height, 26);
});

test("non-budget CLI failure exits nonzero with fully verified cached progress", async (t) => {
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const o = await workspace(t);
  await mkdir(join(o.cacheDir, "blocks"));
  for (const h of [1, 2, 3])
    await writeFile(
      join(o.cacheDir, "blocks", `${h}.json`),
      JSON.stringify(block(h)),
    );
  const path = new URL("../scripts/p2pk-scan.mjs", import.meta.url);
  const source = `let clock=0;Date.now=()=>clock+=1001;
    globalThis.fetch=async url=>url.endsWith('/blocks/tip/height')?{ok:true,json:async()=>1000}:{ok:false,status:403,body:{cancel:async()=>{}}};
    process.argv=[process.execPath,${JSON.stringify(path.pathname)},'--cache-dir',${JSON.stringify(o.cacheDir)},'--output',${JSON.stringify(o.output)},'--max-blocks','998'];
    await import(${JSON.stringify(path.href)});`;
  await assert.rejects(
    promisify(execFile)(process.execPath, [
      "--input-type=module",
      "-e",
      source,
    ]),
    (e) => e.code === 1 && /unavailable/.test(e.stderr),
  );
  assert.equal(JSON.parse(await readFile(o.output)).coverage.to_height, 3);
});

test("large moves outside newest 300 keep inputs before size pressure", () => {
  const spends = Array.from({ length: 301 }, (_, i) => ({
    txid: String(i).padStart(64, "0"),
    height: 2,
    time: 2,
    sats: i === 300 ? 50e8 : 1,
    inputs: [
      { sats: i === 300 ? 50e8 : 1, age_days: 1.234, funding_year: 2009 },
    ],
    destinations: { p2tr: 1 },
  }));
  const data = snapshot([block(1), { ...block(2), p2pk_spends: spends }]);
  assert.ok(data.spends[300].inputs);
  assert.equal(data.spends[300].inputs[0].age_days, 1.2);
});

test("dense recent feed trimming preserves exact rolling windows and totals", () => {
  const end = 200 * 86400;
  const spends = Array.from({ length: 5000 }, (_, i) => ({
    txid: i.toString(16).padStart(64, "0"),
    height: 2,
    time: end,
    sats: 50e8,
    inputs: [
      { sats: 50e8, funding_year: 2009, age_days: 5000, coinbase_era: true },
    ],
    destinations: { p2tr: 50e8 },
  }));
  let d = snapshot([block(1, 0), { ...block(2, end), p2pk_spends: spends }]);
  assert.ok(d.window_history.length);
  assert.ok(d.spends.length < spends.length);
  assert.ok(Buffer.byteLength(JSON.stringify(d)) < 1000000);
  for (const days of [7, 30, 90])
    assert.deepEqual(windowSummary({ ...d, windows: undefined }, days, end), {
      sats: 5000 * 50e8,
      txs: 5000,
      inputs: 5000,
    });
  d = snapshot([block(3, end + 8 * 86400)], d);
  assert.equal(d.windows[7].txs, 0);
  assert.equal(d.windows[30].txs, 5000);
  assert.equal(d.totals.txs, 5000);
  assert.equal(d.largest.length, 10);
});

test("wall-clock checkpoint writes after 30 seconds before block-count threshold", async (t) => {
  const o = await workspace(t);
  await mkdir(join(o.cacheDir, "blocks"));
  for (const h of [1, 2, 3])
    await writeFile(
      join(o.cacheDir, "blocks", `${h}.json`),
      JSON.stringify(block(h)),
    );
  let time = 0,
    checks = 0;
  t.mock.method(Date, "now", () => time);
  const result = await scan(
    { ...o, maxBlocks: 998 },
    {
      get: async (p) => {
        if (p === "/blocks/tip/height") return 1000;
        throw new BudgetError("stop");
      },
      checkBudget: () => {
        checks++;
        if (checks > 1)
          assert.equal(
            JSON.parse(readFileSync(o.output)).coverage.to_height,
            checks - 1,
          );
        time += 31000;
      },
    },
  );
  assert.equal(result.processed, 3);
  assert.equal(JSON.parse(await readFile(o.output)).coverage.to_height, 3);
});

const spendAt = (height, time, sats = 100) => ({
  txid: String(height).padStart(64, "0"),
  height,
  time,
  sats,
  inputs: [
    {
      sats,
      txid: "a".repeat(64),
      vout: 0,
      funding_height: 1,
      funding_time: 1231006505,
      coinbase: true,
      funding_year: 2009,
      age_days: 5000.123456,
      age_years: 13.69,
      coinbase_era: true,
    },
  ],
  destinations: { p2tr: sats },
});
test("descending backfill opens exact 7/30/90 windows, including checkpoint batches", () => {
  const blocks = Array.from({ length: 101 }, (_, i) => ({
    ...block(i, (100 + i) * 86400),
    p2pk_spends: [spendAt(i, (100 + i) * 86400)],
  }));
  for (const batchSize of [1, 25]) {
    let d = null;
    const descending = [...blocks].reverse();
    for (let i = 0; i < descending.length; i += batchSize)
      d = snapshot(descending.slice(i, i + batchSize), d);
    assert.equal(d.window_history_from_time, blocks[0].time);
    for (const days of [7, 30, 90]) {
      const expected = { sats: days * 100, txs: days, inputs: days };
      assert.deepEqual(d.windows[days], expected);
      assert.deepEqual(
        windowSummary({ ...d, windows: undefined }, days, d.coverage.to_time),
        expected,
      );
    }
  }
});
test("rollback preserves 90-day windows on untrimmed coverage", async (t) => {
  const o = await workspace(t);
  const blocks = Array.from({ length: 102 }, (_, i) => ({
    ...block(i, (100 + i) * 86400),
    p2pk_spends: [spendAt(i, (100 + i) * 86400)],
  }));
  await writeFile(o.output, JSON.stringify(snapshot(blocks)));
  await scan(o, {
    get: async (p) =>
      p === "/blocks/tip/height"
        ? 104
        : p === "/block-height/101"
          ? "changed"
          : p === "/block-height/100"
            ? "100"
            : assert.fail(p),
    checkBudget: () => {
      throw new BudgetError("stop after rollback");
    },
  });
  const d = JSON.parse(await readFile(o.output));
  assert.equal(d.coverage.to_height, 100);
  assert.deepEqual(d.windows[90], { sats: 9000, txs: 90, inputs: 90 });
});
test("round-one full-input cache resumes and rebuilds without modifying cached layout", async (t) => {
  for (const rebuildFromCache of [false, true]) {
    const o = await workspace(t);
    await mkdir(join(o.cacheDir, "blocks"));
    const legacy = {
      ...block(10, 200 * 86400),
      p2pk_spends: [spendAt(10, 200 * 86400)],
    };
    const body = JSON.stringify(legacy);
    await writeFile(join(o.cacheDir, "blocks", "10.json"), body);
    if (!rebuildFromCache)
      await writeFile(
        o.output,
        JSON.stringify(snapshot([block(9, 100 * 86400)])),
      );
    const r = await scan(
      { ...o, maxBlocks: 1, rebuildFromCache },
      {
        get: async (p) =>
          p === "/blocks/tip/height"
            ? 12
            : p === "/block-height/9"
              ? "9"
              : p === "/block-height/10"
                ? "10"
                : assert.fail(p),
      },
    );
    assert.equal(r.error, undefined);
    const d = JSON.parse(await readFile(o.output));
    assert.equal(d.totals.sats, 100);
    assert.equal(d.spends[0].inputs[0].age_days, 5000.1);
    assert.equal(d.spends[0].inputs[0].age_years, undefined);
    assert.equal(
      await readFile(join(o.cacheDir, "blocks", "10.json"), "utf8"),
      body,
    );
  }
});
test("checkpoint construction and writes happen once per checkpoint; failure is not retried", async (t) => {
  const o = await workspace(t);
  await mkdir(join(o.cacheDir, "blocks"));
  for (let h = 1; h <= 26; h++)
    await writeFile(
      join(o.cacheDir, "blocks", `${h}.json`),
      JSON.stringify(block(h)),
    );
  let constructions = 0,
    writes = 0;
  const client = {
    get: async (p) => (p === "/blocks/tip/height" ? 100 : assert.fail(p)),
  };
  const result = await scan({ ...o, maxBlocks: 98 }, client, {
    makeSnapshot: (...args) => {
      constructions++;
      return snapshot(...args);
    },
    write: async () => {
      writes++;
      throw Error("disk failure");
    },
  });
  assert.equal(result.processed, 25);
  assert.equal(result.error, "disk failure");
  assert.equal(writes, 1);
  assert.equal(constructions, 1);
});
test("failed error-path checkpoint preserves primary error and budget flush failures are errors", async (t) => {
  for (const primary of [
    new Error("primary network failure"),
    new BudgetError("stop"),
  ]) {
    const o = await workspace(t);
    await mkdir(join(o.cacheDir, "blocks"));
    await writeFile(
      join(o.cacheDir, "blocks", "1.json"),
      JSON.stringify(block(1)),
    );
    let writes = 0;
    const r = await scan(
      { ...o, maxBlocks: 98 },
      {
        get: async (p) => {
          if (p === "/blocks/tip/height") return 100;
          throw primary;
        },
      },
      {
        write: async () => {
          writes++;
          throw Error("flush failed");
        },
      },
    );
    assert.equal(writes, 1);
    assert.equal(
      r.error,
      primary instanceof BudgetError ? "flush failed" : primary.message,
    );
  }
});
test("host cooldown fails over immediately, skips cooled hosts, then honors configured gap", async () => {
  let time = 0,
    cancellations = 0;
  const calls = [];
  const client = createClient({
    minIntervalMs: 2500,
    now: () => time,
    sleep: async (ms) => {
      time += ms;
    },
    fetchFn: async (url) => {
      calls.push({ url, time });
      const status = calls.length === 1 ? 429 : 200;
      return {
        ok: status === 200,
        status,
        headers: new Headers({ "retry-after": "10" }),
        body: {
          cancel: async () => {
            cancellations++;
          },
        },
        json: async () => 42,
      };
    },
  });
  for (let i = 0; i < 15; i++) assert.equal(await client.get("/test"), 42);
  assert.equal(cancellations, 1);
  assert.match(calls[1].url, /blockstream/);
  assert.equal(calls[1].time, 0);
  const limited = calls.filter((c) => c.url.includes("mempool"));
  assert.ok(limited.length > 1);
  assert.ok(limited[1].time >= 10000);
  for (const host of ["mempool", "blockstream"]) {
    const rows = calls.filter((c) => c.url.includes(host));
    for (let i = 1; i < rows.length; i++)
      assert.ok(rows[i].time - rows[i - 1].time >= 2500);
  }
  assert.equal(options([]).minIntervalMs, 1000);
  assert.equal(options(["--min-interval-ms", "2500"]).minIntervalMs, 2500);
});
test("5xx and 429 responses cancel bodies before retry or failover", async () => {
  for (const status of [429, 503]) {
    let calls = 0,
      cancelled = false;
    const h = clientHarness([], {
      fetchFn: async () => {
        if (++calls === 1)
          return {
            ok: false,
            status,
            headers: new Headers(),
            body: {
              cancel: async () => {
                cancelled = true;
              },
            },
          };
        assert.equal(cancelled, true);
        return { ok: true, json: async () => 42 };
      },
    });
    assert.equal(await h.client.get("/test"), 42);
  }
});
test("trimmed block re-snapshot and expired window history never double-count totals", () => {
  const time = 200 * 86400;
  const spends = Array.from({ length: 4500 }, (_, i) => ({
    ...spendAt(2, i < 4000 ? 1 : time),
    txid: String(i).padStart(64, "0"),
  }));
  const oldBlock = { ...block(2, time), p2pk_spends: spends };
  let d = snapshot([block(1, 0), oldBlock]);
  assert.ok(d.discarded_history.length);
  const expected = d.totals;
  d = snapshot([oldBlock], d);
  assert.deepEqual(d.totals, expected);
  const dense = {
    ...block(2, time),
    p2pk_spends: spends.map((s) => ({ ...s, time })),
  };
  d = snapshot([block(1, 0), dense]);
  assert.ok(d.window_history.length);
  d = snapshot([block(3, time + 91 * 86400)], d);
  assert.equal(d.window_history.length, 0);
  assert.ok(d.discarded_history.length);
  d = snapshot([dense], d);
  assert.deepEqual(d.totals, expected);
});
test("shallow rollback subtracts trimmed window rows and refills top ten from reserve", async (t) => {
  const o = await workspace(t);
  const time = 200 * 86400;
  const rows = Array.from({ length: 5000 }, (_, i) => ({
    ...spendAt(2, time, 100 + i),
    txid: String(i).padStart(64, "0"),
  }));
  const tipSpend = {
    ...spendAt(3, time + 86400, 100000),
    txid: "f".repeat(64),
  };
  const initial = snapshot([
    block(1, 0),
    { ...block(2, time), p2pk_spends: rows },
    { ...block(3, tipSpend.time), p2pk_spends: [tipSpend] },
  ]);
  assert.ok(initial.totals.txs > initial.spends.length);
  await writeFile(o.output, JSON.stringify(initial));
  await scan(o, {
    get: async (p) =>
      p === "/blocks/tip/height"
        ? 6
        : p === "/block-height/3"
          ? "changed"
          : p === "/block-height/2"
            ? "2"
            : assert.fail(p),
    checkBudget: () => {
      throw new BudgetError("stop");
    },
  });
  const d = JSON.parse(await readFile(o.output));
  assert.equal(d.coverage.from_height, 1);
  assert.equal(d.coverage.to_height, 2);
  assert.equal(d.totals.txs, rows.length);
  assert.deepEqual(
    d.largest.map((s) => s.sats),
    rows
      .map((s) => s.sats)
      .sort((a, b) => b - a)
      .slice(0, 10),
  );
  assert.equal(d.windows[90].txs, 5000);
  // Anchor predates retained feed rows; aggregate history still makes rollback exact.
  await scan(o, {
    get: async (p) =>
      p === "/blocks/tip/height"
        ? 6
        : p === "/block-height/2"
          ? "changed"
          : p === "/block-height/1"
            ? "1"
            : assert.fail(p),
    checkBudget: () => {
      throw new BudgetError("stop");
    },
  });
  const empty = JSON.parse(await readFile(o.output));
  assert.equal(empty.coverage.to_height, 1);
  assert.deepEqual(empty.totals, { txs: 0, inputs: 0, sats: 0 });
});

test("rollback publishes unavailable when discarded accounting cannot be recovered", async (t) => {
  const o = await workspace(t);
  const d = snapshot([block(1), block(2), block(3)]);
  d.totals = { sats: 100, txs: 1, inputs: 1 };
  d.lost_through_height = 2;
  d.window_lost_before = 3;
  await writeFile(o.output, JSON.stringify(d));
  await scan(o, {
    get: async (p) =>
      p === "/blocks/tip/height"
        ? 6
        : p === "/block-height/3"
          ? "changed"
          : p === "/block-height/2"
            ? "changed"
            : p === "/block-height/1"
              ? "1"
              : assert.fail(p),
    checkBudget: () => {
      throw new BudgetError("stop");
    },
  });
  const unavailable = JSON.parse(await readFile(o.output));
  assert.equal(unavailable.schema_version, 1);
  assert.equal(unavailable.coverage, null);
  assert.ok(unavailable.unavailable_reason);
  assert.deepEqual(unavailable.spends, []);
  assert.throws(() => snapshot([block(2)], d), /rebuild from cache/);
});
test("legacy untrimmed snapshots recover availability despite an old clamped boundary", () => {
  const d = snapshot([block(1, 0), block(2, 200 * 86400)]);
  delete d.window_lost_before;
  d.window_history_from_time = 200 * 86400;
  const recovered = snapshot([block(0, -86400)], d);
  for (const days of [7, 30, 90])
    assert.deepEqual(recovered.windows[days], { txs: 0, inputs: 0, sats: 0 });
  const compact = {
    ...spendAt(3, 201 * 86400),
    inputs: undefined,
    input_count: 1,
    oldest_age_days: 5000.12345,
  };
  const rounded = snapshot(
    [{ ...block(3, compact.time), p2pk_spends: [compact] }],
    recovered,
  );
  assert.equal(rounded.spends[0].oldest_age_days, 5000.1);
  assert.equal(rounded.largest[0].oldest_age_days, 5000.1);
});

test("successful scan constructs snapshots only at 25-block and stop checkpoints", async (t) => {
  const o = await workspace(t);
  await mkdir(join(o.cacheDir, "blocks"));
  for (let h = 1; h <= 26; h++)
    await writeFile(
      join(o.cacheDir, "blocks", `${h}.json`),
      JSON.stringify(block(h)),
    );
  const batchSizes = [],
    published = [];
  const r = await scan(
    { ...o, maxBlocks: 26 },
    {
      get: async (p) =>
        p === "/blocks/tip/height"
          ? 28
          : p.startsWith("/block-height/")
            ? p.split("/").at(-1)
            : assert.fail(p),
    },
    {
      makeSnapshot: (blocks, prior) => {
        batchSizes.push(blocks.length);
        return snapshot(blocks, prior);
      },
      write: async (path, d) => {
        assert.equal(path, o.output);
        published.push(d.coverage.to_height);
      },
    },
  );
  assert.equal(r.error, undefined);
  assert.deepEqual(batchSizes, [25, 1]);
  assert.deepEqual(published, [25, 26]);
});

test("legacy trimmed snapshots without window metadata keep unavailable windows honest", () => {
  const d = snapshot([block(1, 0), block(2, 200 * 86400)]);
  delete d.window_lost_before;
  delete d.window_history_from_time;
  d.retained_from_time = 199 * 86400;
  d.totals = { sats: 100, inputs: 1, txs: 1 };
  const next = snapshot([block(3, 201 * 86400)], d);
  assert.equal(next.windows[7], null);
  assert.throws(
    () =>
      snapshot(
        [{ ...block(2, 100 * 86400), p2pk_spends: [spendAt(2, 100 * 86400)] }],
        d,
      ),
    /rebuild from cache/,
  );
});

test("all hosts cooling wait until eligible; cooldown budget exhaustion is clean", async () => {
  for (const maxMinutes of [1, 0.25]) {
    let time = 0;
    const calls = [];
    const client = createClient({
      now: () => time,
      sleep: async (ms) => {
        time += ms;
      },
      maxMinutes,
      fetchFn: async (url) => {
        calls.push({ url, time });
        return calls.length <= 2
          ? {
              ok: false,
              status: 429,
              headers: new Headers({ "retry-after": "5" }),
              body: { cancel: async () => {} },
            }
          : { ok: true, json: async () => 42 };
      },
    });
    if (maxMinutes === 1) {
      assert.equal(await client.get("/test"), 42);
      assert.equal(calls[2].time, 30000);
    } else {
      await assert.rejects(client.get("/test"), BudgetError);
      assert.equal(calls.length, 2);
    }
  }
});

test("single-host 429 streak doubles to cap, honors Retry-After, resets on success", async () => {
  for (const retry of [undefined, "0", "invalid", "1200"]) {
    let time = 0,
      attempts = 0;
    const calls = [];
    const client = createClient({
      hosts: ["https://example.test/api"],
      maxMinutes: 500,
      now: () => time,
      sleep: async (ms) => {
        time += ms;
      },
      random: () => 0,
      fetchFn: async () => {
        calls.push(time);
        attempts++;
        const ok = attempts === 8 || attempts === 10;
        return {
          ok,
          status: ok ? 200 : 429,
          headers: new Headers(retry ? { "retry-after": retry } : {}),
          body: { cancel: async () => {} },
          json: async () => 42,
        };
      },
    });
    assert.equal(await client.get("/test"), 42);
    assert.equal(await client.get("/test"), 42);
    const floor = retry === "1200" ? 1200000 : 0;
    assert.deepEqual(
      calls.slice(1, 8).map((t, i) => t - calls[i]),
      [30000, 60000, 120000, 240000, 480000, 900000, 900000].map((n) =>
        Math.max(n, floor),
      ),
    );
    assert.equal(calls[9] - calls[8], Math.max(30000, floor));
  }
});

test("hosts CLI accepts a single host and comma-separated bases and rejects invalid URLs", () => {
  assert.deepEqual(options(["--hosts", "https://example.test/api/"]).hosts, [
    "https://example.test/api",
  ]);
  assert.equal(
    options(["--hosts", "https://a.test/api,https://b.test/api"]).hosts.length,
    2,
  );
  for (const value of [
    ",",
    "file:///tmp/a",
    "https://user:pass@example.test",
    "https://example.test/?key=x",
  ])
    assert.throws(() => options(["--hosts", value]));
});

test("exact 90-day loss boundary preserves the exclusive-start window", () => {
  let d = snapshot([block(1, 0), block(2, 10 * 86400), block(3, 100 * 86400)]);
  d.window_history = [[2, 10 * 86400, 100, 1, 1]];
  d.totals = { txs: 1, inputs: 1, sats: 100 };
  d = snapshot([], d);
  assert.equal(d.window_lost_before, 10 * 86400);
  assert.deepEqual(d.windows[90], { txs: 0, inputs: 0, sats: 0 });
});

test("overflowed discarded accounting permits exact replacements above the lost height", () => {
  const blocks = Array.from({ length: 1003 }, (_, i) =>
    block(i + 1, i * 86400),
  );
  let d = snapshot(blocks);
  d.discarded_history = blocks
    .slice(0, 1002)
    .map((b) => [b.height, b.time, 100, 1, 1]);
  d.totals = { txs: 1002, inputs: 1002, sats: 100200 };
  d.retained_from_time = blocks.at(-1).time;
  d.window_lost_before = blocks.at(-1).time;
  d = snapshot([], d);
  assert.equal(d.discarded_history.length, 1000);
  assert.equal(d.lost_through_height, 2);
  assert.throws(() => snapshot([blocks[1]], d), /discarded totals/);
  const replaced = snapshot([blocks[2]], d);
  assert.deepEqual(replaced.totals, { txs: 1001, inputs: 1001, sats: 100100 });
});

test("dense single-checkpoint history includes aggregate bytes in final publication size", () => {
  const blocks = [
    block(0, 0),
    ...Array.from({ length: 1800 }, (_, i) => ({
      ...block(i + 1, 100 * 86400 + i),
      p2pk_spends: Array.from({ length: 4 }, (_, j) => ({
        ...spendAt(i + 1, 100 * 86400 + i),
        txid: `${i}-${j}`.padStart(64, "0"),
      })),
    })),
  ];
  const d = snapshot(blocks);
  assert.ok(d.window_history.length > 100);
  assert.ok(Buffer.byteLength(JSON.stringify(d) + "\n") < 1000000);
  assert.equal(d.windows[90].txs, 7200);
});

test("refilled largest reserve retains its exact prefix through a second replacement", () => {
  const base = snapshot([
    block(1, 0),
    block(2, 200 * 86400),
    block(3, 201 * 86400),
  ]);
  base.spends = Array.from({ length: 20 }, (_, i) => ({
    ...spendAt(i < 6 ? 3 : i < 11 ? 2 : 1, 200 * 86400, 1000 - i),
    txid: String(i),
  }));
  base.largest_candidates = base.spends;
  base.largest = base.spends.slice(0, 10);
  base.largest_exact_count = 20;
  base.totals = {
    txs: 30,
    inputs: 30,
    sats: base.spends.reduce((n, s) => n + s.sats, 0) + 500,
  };
  const first = snapshot([block(3, 201 * 86400)], base);
  assert.equal(first.largest_exact_count, 14);
  // Refill from smaller retained rows does not restore certainty about omitted ranks.
  first.spends.push(
    ...Array.from({ length: 6 }, (_, i) => ({
      ...spendAt(1, 0, 1),
      txid: `small-${i}`,
    })),
  );
  const refilled = snapshot([], first);
  assert.equal(refilled.largest_candidates.length, 20);
  assert.equal(refilled.largest_exact_count, 14);
  assert.throws(() => snapshot([block(2, 200 * 86400)], refilled), /reserve/);
});

test("rollback above overflow loss boundary preserves exact totals", async (t) => {
  const o = await workspace(t);
  const blocks = Array.from({ length: 1003 }, (_, i) =>
    block(i + 1, i * 86400),
  );
  let d = snapshot(blocks);
  d.discarded_history = blocks
    .slice(0, 1002)
    .map((b) => [b.height, b.time, 100, 1, 1]);
  d.totals = { txs: 1002, inputs: 1002, sats: 100200 };
  d.window_lost_before = blocks.at(-1).time;
  d.retained_from_time = blocks.at(-1).time;
  d = snapshot([], d);
  await writeFile(o.output, JSON.stringify(d));
  const result = await scan(o, {
    get: async (p) =>
      p === "/blocks/tip/height"
        ? 1005
        : p === "/block-height/1003"
          ? "changed"
          : p === "/block-height/1002"
            ? "1002"
            : assert.fail(p),
    checkBudget: () => {
      throw new BudgetError("stop");
    },
  });
  assert.equal(result.error, undefined);
  const rolled = JSON.parse(await readFile(o.output));
  assert.equal(rolled.coverage.to_height, 1002);
  assert.deepEqual(rolled.totals, d.totals);
});

test("small remaining totals use the available exact reserve", () => {
  const d = snapshot([block(1, 0), block(2, 200 * 86400)]);
  const a = spendAt(1, 0, 1000),
    b = spendAt(2, 200 * 86400, 2000);
  d.spends = [];
  d.discarded_history = [
    [1, 0, 1000, 1, 1],
    [2, b.time, 2000, 1, 1],
  ];
  d.largest_candidates = [b, a];
  d.largest = [b, a];
  d.largest_exact_count = 2;
  d.totals = { txs: 2, inputs: 2, sats: 3000 };
  const next = snapshot([block(2, b.time)], d);
  assert.equal(next.totals.txs, 1);
  assert.deepEqual(
    next.largest.map((s) => s.txid),
    [a.txid],
  );
});

test("second rollback cannot mistake refilled candidates for an exact reserve", async (t) => {
  const o = await workspace(t);
  let d = snapshot([block(1, 0), block(2, 200 * 86400), block(3, 201 * 86400)]);
  d.spends = Array.from({ length: 26 }, (_, i) => ({
    ...spendAt(
      i < 6 ? 3 : i < 11 ? 2 : 1,
      i < 6 ? 201 * 86400 : i < 11 ? 200 * 86400 : 0,
      1000 - i,
    ),
    txid: String(i),
  }));
  d.largest_candidates = d.spends.slice(0, 20);
  d.largest = d.spends.slice(0, 10);
  d.largest_exact_count = 20;
  d.discarded_history = [[1, 0, 500, 10, 10]];
  d.totals = {
    txs: 36,
    inputs: 36,
    sats: d.spends.reduce((n, s) => n + s.sats, 0) + 500,
  };
  await writeFile(o.output, JSON.stringify(d));
  for (const height of [3, 2]) {
    await scan(o, {
      get: async (p) =>
        p === "/blocks/tip/height"
          ? 5
          : p === `/block-height/${height}`
            ? "changed"
            : p === `/block-height/${height - 1}`
              ? String(height - 1)
              : assert.fail(p),
      checkBudget: () => {
        throw new BudgetError("stop");
      },
    });
    d = JSON.parse(await readFile(o.output));
    if (height === 3) {
      assert.equal(d.largest_exact_count, 14);
      assert.equal(d.largest_candidates.length, 20);
    } else assert.equal(d.coverage, null);
  }
});

test("repeated rate limits skip a host while a healthy host continues serving", async () => {
  let time = 0,
    limitedCalls = 0;
  const calls = [];
  const client = createClient({
    now: () => time,
    sleep: async (ms) => {
      time += ms;
    },
    fetchFn: async (url) => {
      calls.push({ url, time });
      if (url.includes("mempool") && ++limitedCalls <= 2)
        return {
          ok: false,
          status: 429,
          headers: new Headers({ "retry-after": "0" }),
          body: { cancel: async () => {} },
        };
      return { ok: true, json: async () => 42 };
    },
  });
  for (time = 0; time <= 90000; time += 10000)
    assert.equal(await client.get("/test"), 42);
  assert.deepEqual(
    calls.filter((c) => c.url.includes("mempool")).map((c) => c.time),
    [0, 30000, 90000],
  );
  assert.equal(calls.filter((c) => c.url.includes("blockstream")).length, 9);
});

test("cooling host survives expired cooldown and mixed hard failures", async () => {
  for (const failure of [429, 503, 404, "network"]) {
    let time = 0;
    const calls = [];
    const client = createClient({
      hosts: ["https://a.test", "https://b.test"],
      now: () => time,
      sleep: async (ms) => { time += ms; },
      random: () => 0,
      minIntervalMs: 0,
      maxMinutes: 5,
      fetchFn: async (url) => {
        calls.push([url, time]);
        if (url.startsWith("https://a.test") && calls.length > 1)
          return { ok: true, json: async () => 42 };
        let status = 429;
        if (url.startsWith("https://b.test")) {
          time += 11000;
          if (failure === "network") throw Error("network");
          status = calls.length < 4 && failure === 429 ? 503 : failure;
        }
        return { ok: false, status, headers: new Headers(), body: { cancel: async () => {} } };
      },
    });
    assert.equal(await client.get("/test"), 42);
    assert.ok(calls.at(-1)[0].startsWith("https://a.test"));
    assert.ok(calls.at(-1)[1] >= 30000);
  }
});

test("hosts rejects empty and duplicate entries consistently", () => {
  assert.throws(() => createClient({ hosts: [] }), /host/i);
  for (const value of ["https://a.test/api,", ",https://a.test", "bad", "https://a.test/api,https://a.test/api///"])
    assert.throws(() => options(["--hosts", value]), /Invalid hosts/);
});

test("single configured host reaches scan client and published provenance", async (t) => {
  const o = { ...options(["--hosts", "https://only.test/api"]), ...await workspace(t), maxBlocks: 1 };
  await mkdir(join(o.cacheDir, "blocks"));
  await writeFile(join(o.cacheDir, "blocks/10.json"), JSON.stringify(block(10)));
  o.minIntervalMs = 0;
  o.fetchFn = async (url) => {
    assert.ok(url.startsWith("https://only.test/api/"));
    return { ok: true, json: async () => 12, text: async () => "10" };
  };
  const result = await scan(o);
  assert.equal(result.error, undefined);
  assert.deepEqual(JSON.parse(await readFile(o.output)).source, o.hosts);
});

test("legacy null loss boundary preserves omission guards across checkpoints and rollback", async (t) => {
  let d = snapshot([block(1, 0), block(2, 200 * 86400)]);
  delete d.lost_through_height;
  d.retained_from_time = 199 * 86400;
  d.window_lost_before = 198 * 86400;
  d.totals = { sats: 100, inputs: 1, txs: 1 };
  d = snapshot([], d);
  d.lost_through_height = null;
  d = snapshot([], d);
  assert.throws(() => snapshot([block(1, 0)], d), /unknown discarded totals/);
  const o = await workspace(t);
  await writeFile(o.output, JSON.stringify(d));
  await scan(o, {
    get: async (p) => p === "/blocks/tip/height" ? 4 : p === "/block-height/2" ? "changed" : p === "/block-height/1" ? "1" : assert.fail(p),
    checkBudget: () => { throw new BudgetError("stop"); },
  });
  assert.equal(JSON.parse(await readFile(o.output)).coverage, null);
});

test("dense compacted history stays below cap through atomic publication", async (t) => {
  const o = await workspace(t);
  const blocks = Array.from({ length: 700 }, (_, i) => ({
    ...block(i, 100 * 86400 + i),
    p2pk_spends: Array.from({ length: 12 }, (_, j) => ({ ...spendAt(i, 100 * 86400 + i), txid: `${i}-${j}`.padStart(64, "0") })),
  }));
  let d = snapshot(blocks);
  d = snapshot([], d);
  await mkdir(join(o.cacheDir, "blocks"));
  for (const b of blocks) await writeFile(join(o.cacheDir, `blocks/${b.height}.json`), JSON.stringify(b));
  await scan({ ...o, rebuildFromCache: true });
  const body = await readFile(o.output);
  assert.ok(body.length < 1000000);
  assert.ok(body.equals(Buffer.from(JSON.stringify(JSON.parse(body)) + "\n")));
  assert.ok(Buffer.byteLength(JSON.stringify(d) + "\n") < 1000000);
});

test("scan rotates primary requests across all configured hosts", async (t) => {
  const o = { ...await workspace(t), hosts: ["https://a.test", "https://b.test", "https://c.test"], maxBlocks: 3 };
  await mkdir(join(o.cacheDir, "blocks"));
  for (let height = 10; height <= 12; height++)
    await writeFile(join(o.cacheDir, `blocks/${height}.json`), JSON.stringify(block(height)));
  const indices = [];
  const result = await scan(o, {
    get: async (path, host) => {
      if (path === "/blocks/tip/height") return 14;
      const height = Number(path.split("/").at(-1));
      indices.push(host);
      return String(height);
    },
  });
  assert.equal(result.error, undefined);
  assert.deepEqual(indices, [1, 2, 0]);
});

test("partial windows sum only complete scanned history without extrapolation", () => {
  const end = 200 * 86400, from = end - 2.5 * 86400;
  const data = {
    coverage: { from_time: from, to_time: end },
    window_history_from_time: from,
    retained_from_time: end - 86400,
    window_history: [[1, from, 11, 1, 2]],
    spends: [
      { time: from - 1, sats: 999, inputs: [{}] },
      { time: end - 86400, sats: 23, inputs: [{}] },
      { time: end, sats: 37, inputs: [{}] },
      { time: end + 1, sats: 999, inputs: [{}] },
    ],
    windows: { 7: null, 30: null, 90: null },
  };
  const options = { allowPartial: true };
  for (const days of [7, 30, 90]) {
    assert.deepEqual(windowSummary(data, days, end, options), {
      partial: true, covered_from_time: from, covered_to_time: end,
      covered_days: 2.5, window_days: days, sats: 71, txs: 3, inputs: 4,
    });
    assert.equal(windowSummary({ ...data, window_history_from_time: from + 1 }, days, end, options), null);
    const legacy = { ...data, window_history_from_time: undefined };
    assert.equal(windowSummary(legacy, days, end, options), null);
  }
  const full = { ...data, coverage: { from_time: end - 100 * 86400, to_time: end },
    window_history_from_time: end - 100 * 86400, windows: undefined };
  assert.deepEqual(windowSummary(full, 7, end, options), {
    ...windowSummary(full, 7, end), partial: false,
  });
  assert.equal(windowSummary({}, 7, end, options), null);
  assert.equal(windowSummary(data, 7, end + 1, options), null);
  assert.equal(windowSummary({ ...data, coverage: { from_time: end, to_time: end } }, 7, end, options), null);
  assert.match(readFileSync(new URL("../assets/p2pk.js", import.meta.url), "utf8"), /Partial — only/);
});
