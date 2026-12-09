import { createHash } from "node:crypto";
import { windowSummary } from "../assets/p2pk-model.mjs";
const sha = (b) => createHash("sha256").update(b).digest();
export const hash256 = (b) =>
  Buffer.from(sha(sha(b)))
    .reverse()
    .toString("hex");
export function parseBlock(bytes) {
  const b = Buffer.from(bytes);
  let p = 0;
  const take = (n) => {
    if (p + n > b.length) throw Error("Truncated block");
    const v = b.subarray(p, p + n);
    p += n;
    return v;
  };
  const vi = () => {
    const n = take(1)[0];
    if (n < 253) return n;
    const x = take(n === 253 ? 2 : n === 254 ? 4 : 8);
    const v =
      x.length === 2
        ? x.readUInt16LE()
        : x.length === 4
          ? x.readUInt32LE()
          : Number(x.readBigUInt64LE());
    if (!Number.isSafeInteger(v) || v > b.length) throw Error("Invalid varint");
    return v;
  };
  const header = take(80);
  const count = vi();
  const transactions = [];
  for (let t = 0; t < count; t++) {
    const start = p;
    const version = take(4);
    let witness = false;
    if (b[p] === 0 && b[p + 1] !== 0) {
      take(2);
      witness = true;
    }
    const baseStart = p;
    const inputs = [];
    const ins = vi();
    for (let i = 0; i < ins; i++) {
      const prev = take(32);
      const vout = take(4).readUInt32LE();
      const script = take(vi());
      take(4);
      inputs.push({
        txid: Buffer.from(prev).reverse().toString("hex"),
        vout,
        script,
        witness: [],
        is_coinbase: prev.every((x) => x === 0) && vout === 0xffffffff,
      });
    }
    const outs = vi();
    for (let i = 0; i < outs; i++) {
      take(8);
      take(vi());
    }
    const baseEnd = p;
    if (witness)
      for (const input of inputs) {
        const n = vi();
        for (let j = 0; j < n; j++) input.witness.push(take(vi()));
      }
    const lock = take(4);
    const raw = witness
      ? Buffer.concat([version, b.subarray(baseStart, baseEnd), lock])
      : b.subarray(start, p);
    transactions.push({ txid: hash256(raw), inputs });
  }
  if (p !== b.length) throw Error("Trailing block bytes");
  return { hash: hash256(header), time: header.readUInt32LE(68), transactions };
}
export function isCandidate(input) {
  if (input.is_coinbase || input.witness.length) return false;
  const b = input.script;
  let p = 0,
    last;
  while (p < b.length) {
    let n = b[p++];
    if (n === 0) {
      last = Buffer.alloc(0);
      continue;
    }
    if (n === 76) {
      if (p >= b.length) return false;
      n = b[p++];
    } else if (n === 77) {
      if (p + 2 > b.length) return false;
      n = b.readUInt16LE(p);
      p += 2;
    } else if (n === 78) {
      if (p + 4 > b.length) return false;
      n = b.readUInt32LE(p);
      p += 4;
    } else if (n >= 79 && n <= 96) {
      // Includes OP_RESERVED intentionally: a push-only superset like Core.
      last = Buffer.alloc(0);
      continue;
    } else if (n > 75) return false;
    if (p + n > b.length) return false;
    last = b.subarray(p, p + n);
    p += n;
  }
  return (
    !!last &&
    last.length >= 9 &&
    last.length <= 73 &&
    last[0] === 0x30 &&
    last[1] === last.length - 3
  );
}
export const verifiedInputs = (tx) =>
  tx.vin
    .map((v, i) => ({ ...v, index: i }))
    .filter((v) => !v.is_coinbase && v.prevout?.scriptpubkey_type === "p2pk");
export function fundingDetails(funding, spendTime) {
  const time = funding.status?.block_time;
  const confirmed = funding.status?.confirmed && Number.isInteger(time);
  const year = confirmed ? new Date(time * 1000).getUTCFullYear() : null;
  const days = confirmed ? (spendTime - time) / 86400 : null;
  const coinbase = funding.vin?.[0]?.is_coinbase === true;
  return {
    funding_height: confirmed ? funding.status.block_height : null,
    funding_time: confirmed ? time : null,
    funding_year: year,
    age_days: days === null ? null : Math.round(days * 10) / 10,
    coinbase,
    coinbase_era: coinbase && (year === 2009 || year === 2010),
  };
}
// Explicit height loss isolates modern accounting from legacy timestamp fallbacks.
export function unknownOmissions(prior) {
  if (
    !prior?.totals ||
    (Number.isInteger(prior.lost_through_height) && prior.lost_through_height >= 0)
  ) return 0;
  return (
    prior.totals.txs -
    prior.spends.length -
    [
      ...(prior.window_history || []),
      ...(prior.discarded_history || []),
    ].reduce((n, r) => n + r[3], 0)
  );
}
export function snapshot(
  blocks,
  prior = null,
  generated = new Date().toISOString(),
  hosts = ["https://mempool.space/api", "https://blockstream.info/api"],
) {
  const replaced = new Set(blocks.map((b) => b.height));
  if (
    prior?.coverage &&
    blocks.some(
      (b) =>
        b.height >= prior.coverage.from_height &&
        b.height <= (prior.lost_through_height ?? -1),
    )
  )
    throw Error(
      "Replaced block has discarded totals; rebuild from cache required",
    );
  const unknown = unknownOmissions(prior);
  if (
    unknown > 0 &&
    blocks.some(
      (b) =>
        b.height >= prior.coverage.from_height &&
        b.height <= prior.coverage.to_height &&
        b.time < prior.retained_from_time,
    )
  )
    throw Error(
      "Replaced block has unknown discarded totals; rebuild from cache required",
    );
  const sorted = [...blocks].sort((a, b) => a.height - b.height);
  if (!sorted.length && !prior) return prior;
  let c = prior?.coverage ? { ...prior.coverage } : null;
  const spends = new Map((prior?.spends || []).map((s) => [s.txid, s]));
  // Prepend nearest blocks first, then overwrite/append in ascending order.
  const ordered = c
    ? [
        ...sorted.filter((b) => b.height < c.from_height).reverse(),
        ...sorted.filter((b) => b.height >= c.from_height),
      ]
    : sorted;
  for (const b of ordered) {
    if (
      c &&
      b.height !== c.to_height + 1 &&
      b.height !== c.from_height - 1 &&
      !(b.height >= c.from_height && b.height <= c.to_height)
    )
      throw Error("Non-contiguous coverage");
    if (!c)
      c = {
        from_height: b.height,
        to_height: b.height,
        from_time: b.time,
        to_time: b.time,
        from_hash: b.hash,
        to_hash: b.hash,
      };
    if (b.height <= c.from_height)
      Object.assign(c, {
        from_height: b.height,
        from_time: b.time,
        from_hash: b.hash,
      });
    if (b.height >= c.to_height)
      Object.assign(c, {
        to_height: b.height,
        to_time: b.time,
        to_hash: b.hash,
      });
    for (const [id, spend] of spends)
      if (spend.height === b.height) spends.delete(id);
    for (const s of b.p2pk_spends) spends.set(s.txid, s);
  }
  const anchors = new Map((c.recent_blocks || []).map((b) => [b.height, b]));
  for (const b of sorted)
    anchors.set(b.height, { height: b.height, hash: b.hash, time: b.time });
  c.recent_blocks = [...anchors.values()]
    .sort((a, b) => a.height - b.height)
    .slice(-12);
  c.blocks_scanned = c.to_height - c.from_height + 1;
  const rows = [...spends.values()].sort(
    (a, b) => b.height - a.height || a.txid.localeCompare(b.txid),
  );
  const data = {
    schema_version: 1,
    coverage: c,
    generated_at: generated,
    source: [...hosts],
    retained_from_time:
      prior?.retained_from_time > prior?.coverage?.from_time
        ? prior.retained_from_time
        : c.from_time,
    spends: rows,
    // A coverage boundary is not a loss boundary: backfill can lower it.
    window_lost_before:
      prior?.window_lost_before ??
      (unknown > 0
        ? (prior?.window_history_from_time ??
          prior?.retained_from_time ??
          prior.coverage.from_time)
        : 0),
    lost_through_height: prior?.lost_through_height ?? -1,
    discarded_history: (prior?.discarded_history || [])
      .filter((r) => !replaced.has(r[0]))
      .map((r) => [...r]),
    window_history: (prior?.window_history || []).filter(
      (r) => !replaced.has(r[0]),
    ),
  };
  for (const r of data.window_history) {
    if (r[1] <= c.to_time - 90 * 86400) {
      data.window_lost_before = Math.max(data.window_lost_before, r[1]);
      addAggregate(data.discarded_history, r);
    }
  }
  data.window_history = data.window_history.filter(
    (r) => r[1] > c.to_time - 90 * 86400,
  );
  data.window_history_from_time = Math.max(
    c.from_time,
    data.window_lost_before,
  );
  const omitted = prior?.totals
    ? {
        txs: prior.totals.txs - prior.spends.length,
        inputs:
          prior.totals.inputs -
          prior.spends.reduce(
            (n, s) => n + (s.input_count ?? s.inputs.length),
            0,
          ),
        sats: prior.totals.sats - prior.spends.reduce((n, s) => n + s.sats, 0),
      }
    : { txs: 0, inputs: 0, sats: 0 };
  for (const r of [
    ...(prior?.window_history || []),
    ...(prior?.discarded_history || []),
  ])
    if (replaced.has(r[0])) {
      omitted.txs -= r[3];
      omitted.inputs -= r[4];
      omitted.sats -= r[2];
    }
  data.totals = {
    txs: rows.length + omitted.txs,
    inputs:
      omitted.inputs +
      rows.reduce((n, s) => n + (s.input_count ?? s.inputs.length), 0),
    sats: omitted.sats + rows.reduce((n, s) => n + s.sats, 0),
  };
  const reserve = prior?.largest_candidates || prior?.largest || [];
  const exact = prior?.largest_exact_count ?? reserve.length;
  const survivingExact = reserve
    .slice(0, exact)
    .filter((s) => !replaced.has(s.height)).length;
  if (
    omitted.txs > 0 &&
    reserve.slice(0, exact).some((s) => replaced.has(s.height)) &&
    survivingExact < Math.min(10, data.totals.txs)
  )
    throw Error(
      "Replacement exhausted largest-move reserve; rebuild from cache required",
    );
  data.largest_candidates = [
    ...new Map(
      [...reserve.filter((s) => !replaced.has(s.height)), ...rows].map((s) => [
        s.txid,
        s,
      ]),
    ).values(),
  ]
    .sort((a, b) => b.sats - a.sats)
    .slice(0, 20)
    .map(compactSpend);
  data.largest_exact_count =
    omitted.txs > 0
      ? Math.min(data.largest_candidates.length, survivingExact)
      : data.largest_candidates.length;
  data.largest = data.largest_candidates.slice(0, 10);
  data.spends = rows.map((s, i) =>
    i < 300 || s.sats >= 50e8 ? s : compactSpend(s),
  );
  boundOutput(data);
  data.windows = Object.fromEntries(
    [7, 30, 90].map((days) => [days, windowSummary(data, days, c.to_time)]),
  );
  return data;
}
// Aggregate rows are [height, time, sats, transactions, inputs].
function addAggregate(rows, row) {
  const found = rows.find((r) => r[0] === row[0] && r[1] === row[1]);
  if (found) for (let i = 2; i < 5; i++) found[i] += row[i];
  else rows.push([...row]);
}
// Mutates the publication in place.
export function boundOutput(data) {
  const size = () => Buffer.byteLength(JSON.stringify({
    ...data,
    windows: Object.fromEntries(
      [7, 30, 90].map((days) => [days, windowSummary(data, days, data.coverage.to_time)]),
    ),
  }) + "\n") + 1000;
  const normalize = (s) =>
    s.inputs
      ? {
          ...s,
          inputs: s.inputs.map(({ age_years, ...i }) => ({
            ...i,
            age_days:
              i.age_days == null ? null : Math.round(i.age_days * 10) / 10,
          })),
        }
      : {
          ...s,
          oldest_age_days:
            s.oldest_age_days == null
              ? null
              : Math.round(s.oldest_age_days * 10) / 10,
        };
  data.spends = data.spends.map(normalize);
  const top = new Set(data.largest.map((s) => s.txid));
  if (size() >= 1000000)
    data.spends = data.spends.map((s, i) =>
      i < 300 || top.has(s.txid) ? s : compactSpend(s),
    );
  if (size() >= 1000000) data.spends = data.spends.map(compactSpend);
  if (size() >= 1000000) {
    const cutoff = data.coverage.to_time - 120 * 86400;
    for (const s of data.spends.filter((s) => s.time < cutoff)) {
      addAggregate(data.discarded_history, [
        s.height,
        s.time,
        s.sats,
        1,
        s.input_count ?? s.inputs.length,
      ]);
      data.window_lost_before = Math.max(data.window_lost_before, s.time);
    }
    data.spends = data.spends.filter((s) => s.time >= cutoff);
    data.retained_from_time = Math.max(data.retained_from_time, cutoff);
  }
  // Dense recent histories keep exact window contributions grouped by block,
  // rather than allowing transaction/input bursts to stall publication.
  const history = new Map(
    (data.window_history || []).map((r) => [r[0], [...r]]),
  );
  while (size() >= 1000000 && data.spends.length) {
    const batch = data.spends.splice(-Math.min(100, data.spends.length));
    for (const s of batch) {
      if (s.time > data.coverage.to_time - 90 * 86400) {
        const r = history.get(s.height) || [s.height, s.time, 0, 0, 0];
        r[2] += s.sats;
        r[3]++;
        r[4] += s.input_count ?? s.inputs.length;
        history.set(s.height, r);
      } else {
        addAggregate(data.discarded_history, [
          s.height,
          s.time,
          s.sats,
          1,
          s.input_count ?? s.inputs.length,
        ]);
        data.window_lost_before = Math.max(data.window_lost_before, s.time);
      }
      data.retained_from_time = Math.max(data.retained_from_time, s.time + 1);
    }
    data.window_history = [...history.values()];
  }
  // Keep rollback/replacement accounting bounded. Older unavailable totals
  // require a rebuild if touched, rather than silently counting them twice.
  data.discarded_history.sort((a, b) => a[0] - b[0]);
  while (data.discarded_history.length > 1000) {
    const r = data.discarded_history.shift();
    data.lost_through_height = Math.max(data.lost_through_height, r[0]);
  }
  data.window_history_from_time = Math.max(
    data.coverage.from_time,
    data.window_lost_before,
  );
  // History plus largest candidates alone can exceed the cap in pathological
  // cases; atomic publication rejects that state and retains the previous file.
}
export function compactSpend(s) {
  if (!s.inputs)
    return {
      ...s,
      oldest_age_days:
        s.oldest_age_days == null
          ? null
          : Math.round(s.oldest_age_days * 10) / 10,
    };
  const years = s.inputs.map((i) => i.funding_year).filter((y) => y != null);
  const ages = s.inputs.map((i) => i.age_days).filter((a) => a != null);
  return {
    txid: s.txid,
    height: s.height,
    time: s.time,
    sats: s.sats,
    input_count: s.inputs.length,
    coinbase_era_inputs: s.inputs.filter((i) => i.coinbase_era).length,
    min_funding_year: years.length
      ? years.reduce((a, b) => Math.min(a, b))
      : null,
    max_funding_year: years.length
      ? years.reduce((a, b) => Math.max(a, b))
      : null,
    oldest_age_days: ages.length
      ? Math.round(ages.reduce((a, b) => Math.max(a, b)) * 10) / 10
      : null,
    destinations: s.destinations,
  };
}

export class BudgetError extends Error {}
export function createClient({
  fetchFn = fetch,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  now = Date.now,
  random = Math.random,
  minIntervalMs = 1000,
  maxRequests = 3000,
  maxMinutes = 25,
  hosts = ["https://mempool.space/api", "https://blockstream.info/api"],
} = {}) {
  if (!hosts.length) throw Error("At least one Esplora host is required");
  const started = now();
  let requests = 0;
  const last = new Map(),
    cooldown = new Map(),
    consecutive429 = new Map();
  const budget = () => {
    if (requests >= maxRequests || now() - started >= maxMinutes * 60000)
      throw new BudgetError("Request or wall-clock budget exhausted");
  };
  const wait = async (ms) => {
    if (now() + ms - started >= maxMinutes * 60000)
      throw new BudgetError("Wall-clock budget exhausted");
    await sleep(ms);
  };
  return {
    checkBudget: budget,
    get requests() {
      return requests;
    },
    async get(path, hostIndex = 0, raw = false) {
      const failed = new Set();
      while (true) {
        budget();
        for (let h = 0; h < hosts.length; h++) {
          const host = hosts[(hostIndex + h) % hosts.length];
          if (failed.has(host) || (cooldown.get(host) || 0) > now()) continue;
          cooldown.delete(host);
          for (let attempt = 0; attempt < 6; attempt++) {
            budget();
            await wait(
              Math.max(
                0,
                minIntervalMs - (now() - (last.get(host) ?? -Infinity)),
              ),
            );
            budget();
            last.set(host, now());
            requests++;
            try {
              const remaining = maxMinutes * 60000 - (now() - started);
              const response = await fetchFn(host + path, {
                headers: {
                  "User-Agent":
                    "quantumclock-p2pk-scan (+https://github.com/alfred-pennyworth-ai/quantumclock)",
                },
                signal: AbortSignal.timeout(
                  Math.max(1, Math.min(30000, remaining)),
                ),
              });
              if (response.ok) {
                consecutive429.set(host, 0);
                return raw
                  ? Buffer.from(await response.arrayBuffer())
                  : path.startsWith("/block-height/")
                    ? (await response.text()).trim()
                    : await response.json();
              }
              if (response.status !== 429 && response.status < 500) {
                await response.body?.cancel();
                break;
              }
              const retry = response.headers.get("retry-after");
              let delay = retry
                ? /^\d+(\.\d+)?$/.test(retry)
                  ? Number(retry) * 1000
                  : Date.parse(retry) - now()
                : NaN;
              if (!Number.isFinite(delay) || delay < 0)
                delay = 1000 * 2 ** attempt * (1 + random());
              await response.body?.cancel();
              if (response.status === 429) {
                const count = (consecutive429.get(host) || 0) + 1;
                consecutive429.set(host, count);
                delay = Math.max(
                  delay,
                  Math.min(900000, 30000 * 2 ** Math.min(count - 1, 5)),
                );
              }
              if (response.status === 429 || delay > 300000) {
                cooldown.set(host, now() + delay);
                break;
              }
              if (attempt < 5) await wait(Math.min(300000, delay));
            } catch (error) {
              if (error instanceof BudgetError) throw error;
              if (attempt < 5)
                await wait(
                  Math.min(300000, 1000 * 2 ** attempt * (1 + random())),
                );
            }
          }
          if (!cooldown.has(host)) failed.add(host);
        }
        const eligible = hosts.filter((host) => !failed.has(host));
        const earliest = Math.min(
          ...eligible.map((host) => cooldown.get(host) || 0),
        );
        if (eligible.length) {
          await wait(Math.max(0, earliest - now()));
          continue;
        }
        throw new Error(`Esplora hosts unavailable: ${path}`);
      }
    },
  };
}
