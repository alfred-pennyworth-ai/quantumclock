import {
  mkdir,
  readFile,
  writeFile,
  rename,
  readdir,
  rm,
} from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { pathToFileURL } from "node:url";
import {
  parseBlock,
  isCandidate,
  verifiedInputs,
  fundingDetails,
  snapshot,
  unknownOmissions,
  createClient,
  BudgetError,
} from "./p2pk-lib.mjs";
export function options(args) {
  const o = {
    cacheDir: ".cache/p2pk",
    output: "data/p2pk-spends.json",
    maxBlocks: 250,
    minIntervalMs: 1000,
    maxRequests: 3000,
    maxMinutes: 25,
  };
  const names = {
    "--hosts": "hosts",
    "--cache-dir": "cacheDir",
    "--output": "output",
    "--max-blocks": "maxBlocks",
    "--min-interval-ms": "minIntervalMs",
    "--max-requests": "maxRequests",
    "--max-minutes": "maxMinutes",
    "--backfill-days": "backfillDays",
  };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--rebuild-from-cache") {
      o.rebuildFromCache = true;
      continue;
    }
    const k = names[args[i]];
    if (!k || !args[i + 1]) throw Error(`Invalid option: ${args[i]}`);
    if (k === "hosts") {
      try {
        o.hosts = args[++i].split(",").map((host) => {
          if (!host.trim()) throw Error("Invalid hosts");
          const url = new URL(host);
          if (
            !["https:", "http:"].includes(url.protocol) ||
            url.username ||
            url.password ||
            url.search ||
            url.hash
          )
            throw Error("Invalid hosts");
          return url.href.replace(/\/+$/, "");
        });
        if (new Set(o.hosts).size !== o.hosts.length) throw Error("Invalid hosts");
      } catch {
        throw Error("Invalid hosts");
      }
      continue;
    }
    o[k] = k === "cacheDir" || k === "output" ? args[++i] : Number(args[++i]);
    if (
      typeof o[k] === "number" &&
      (!Number.isFinite(o[k]) || o[k] <= 0 || !Number.isInteger(o[k]))
    )
      throw Error(`Invalid ${k}`);
  }
  // Backfill is bounded by requests/time rather than the incremental default.
  if (o.backfillDays && !args.includes("--max-blocks"))
    o.maxBlocks = Number.MAX_SAFE_INTEGER;
  return o;
}
async function read(path, fallback = null) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (e) {
    if (e.code === "ENOENT") return fallback;
    throw e;
  }
}
async function atomic(path, data, output = false) {
  const body = JSON.stringify(data) + "\n";
  if (output && Buffer.byteLength(body) >= 1000000)
    throw Error("Spend output exceeds 1 MB; previous output retained");
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path + ".tmp", body);
  await rename(path + ".tmp", path);
}
export async function scan(
  o,
  client = createClient(o),
  { write = atomic, makeSnapshot = snapshot } = {},
) {
  await mkdir(o.cacheDir + "/blocks", { recursive: true });
  await mkdir(o.cacheDir + "/funding", { recursive: true });
  if (o.rebuildFromCache) {
    const heights = (await readdir(o.cacheDir + "/blocks"))
      .filter((n) => /^\d+\.json$/.test(n))
      .map((n) => Number(n.slice(0, -5)))
      .sort((a, b) => b - a);
    const blocks = [];
    for (const height of heights) {
      if (blocks.length && height !== blocks.at(-1).height - 1) break;
      const block = await read(`${o.cacheDir}/blocks/${height}.json`);
      if (!block || block.height !== height)
        throw Error("Cached height mismatch");
      blocks.push(block);
    }
    if (!blocks.length) throw Error("No contiguous cached blocks");
    const skipped = heights.slice(blocks.length);
    if (skipped.length)
      console.log(
        `Skipped cached heights: ${skipped.length} heights (${skipped.at(-1)}–${skipped[0]})`,
      );
    const rebuilt = makeSnapshot(blocks, null, undefined, o.hosts);
    const processed = blocks.length;
    await write(o.output, rebuilt, true);
    return { processed, requests: 0, coverage: rebuilt.coverage };
  }
  let prior = await read(o.output);
  let working = prior?.coverage ? prior : null;
  let processed = 0,
    candidates = 0,
    verified = 0;
  let dirty = false,
    checkpointBlocks = 0,
    checkpointTime = Date.now();
  let pending = [],
    checkpointFailed = false;
  const checkpoint = async () => {
    if (!dirty) return;
    try {
      if (pending.length) working = makeSnapshot(pending, working, undefined, o.hosts);
      pending = [];
      await write(o.output, working, true);
    } catch (error) {
      checkpointFailed = true;
      throw error;
    }
    dirty = false;
    checkpointBlocks = 0;
    checkpointTime = Date.now();
  };
  try {
    const tip = await client.get("/blocks/tip/height");
    if (!Number.isInteger(tip) || tip < 2) throw Error("Invalid tip");
    const end = tip - 2;
    // Check the committed checkpoint even when the local cache is absent.
    if (
      working &&
      (await client.get("/block-height/" + working.coverage.to_height)) !==
        working.coverage.to_hash
    ) {
      const c = working.coverage;
      const cachedHeights = (await readdir(o.cacheDir + "/blocks"))
        .filter((n) => /^\d+\.json$/.test(n))
        .map((n) => Number(n.slice(0, -5)));
      const anchors = [
        ...new Set([
          ...cachedHeights,
          ...(c.recent_blocks || []).map((b) => b.height),
          c.from_height,
        ]),
      ]
        .filter((h) => h >= c.from_height && h < c.to_height)
        .sort((a, b) => b - a);
      let ancestor = c.from_height - 1;
      for (const height of anchors) {
        const cached = await read(`${o.cacheDir}/blocks/${height}.json`);
        const anchor =
          cached ||
          c.recent_blocks?.find((b) => b.height === height) ||
          (height === c.from_height
            ? { hash: c.from_hash, time: c.from_time }
            : null);
        const expected = anchor?.hash;
        const hash = expected
          ? await client.get("/block-height/" + height)
          : null;
        if (expected && expected === hash) {
          ancestor = height;
          working = {
            ...working,
            coverage: {
              ...working.coverage,
              recent_blocks: (working.coverage.recent_blocks || []).filter(
                (b) => b.height <= ancestor,
              ),
              to_height: ancestor,
              to_time: anchor.time,
              to_hash: hash,
              blocks_scanned: ancestor - working.coverage.from_height + 1,
            },
            spends: working.spends.filter((s) => s.height <= ancestor),
          };
          break;
        }
      }
      const unknown = unknownOmissions(prior);
      const cannotReconstruct =
        ancestor < (prior.lost_through_height ?? -1) ||
        (unknown > 0 &&
          working.coverage.to_time <
            (prior.window_lost_before ?? prior.retained_from_time));
      if (ancestor < working.coverage.from_height || cannotReconstruct)
        working = null;
      else {
        const removed = prior.spends.filter((s) => s.height > ancestor);
        working.totals = {
          txs: prior.totals?.txs ?? prior.spends.length,
          inputs:
            prior.totals?.inputs ??
            prior.spends.reduce(
              (n, s) => n + (s.input_count ?? s.inputs.length),
              0,
            ),
          sats:
            prior.totals?.sats ?? prior.spends.reduce((n, s) => n + s.sats, 0),
        };
        for (const s of removed) {
          working.totals.txs--;
          working.totals.inputs -= s.input_count ?? s.inputs.length;
          working.totals.sats -= s.sats;
        }
        for (const r of [
          ...(working.window_history || []),
          ...(working.discarded_history || []),
        ])
          if (r[0] > ancestor) {
            working.totals.sats -= r[2];
            working.totals.txs -= r[3];
            working.totals.inputs -= r[4];
          }
        working.window_history = (working.window_history || []).filter(
          (r) => r[0] <= ancestor,
        );
        working.discarded_history = (working.discarded_history || []).filter(
          (r) => r[0] <= ancestor,
        );
        const oldReserve = prior.largest_candidates || prior.largest || [];
        working.largest_exact_count = oldReserve
          .slice(0, prior.largest_exact_count ?? oldReserve.length)
          .filter((s) => s.height <= ancestor).length;
        working.largest_candidates = (
          working.largest_candidates ||
          working.largest ||
          []
        ).filter((s) => s.height <= ancestor);
        // A reserve of twenty permits shallow reorgs after feed trimming.

        const removedTop = (prior.largest || []).some(
          (s) => s.height > ancestor,
        );
        if (
          removedTop &&
          working.totals.txs > working.spends.length &&
          working.largest_exact_count < Math.min(10, working.totals.txs)
        )
          working = null;
        else working = makeSnapshot([], working, undefined, o.hosts);
      }
      if (!working) {
        // Publish an explicit unavailable state before any further network work.
        await write(
          o.output,
          {
            schema_version: 1,
            coverage: null,
            spends: [],
            unavailable_reason: "Reorg invalidated known coverage",
          },
          true,
        );
      } else {
        dirty = true;
        await checkpoint();
      }
      for (const name of await readdir(o.cacheDir + "/blocks"))
        if (
          /^\d+\.json(?:\.tmp)?$/.test(name) &&
          Number(name.split(".")[0]) > ancestor
        )
          await rm(o.cacheDir + "/blocks/" + name);
      console.log(
        `Reorg: rolled back to ${working?.coverage.to_height ?? "new scan"}`,
      );
    }
    const backwards = !!o.backfillDays;
    let height = backwards
      ? working
        ? working.coverage.from_height - 1
        : end
      : working
        ? working.coverage.to_height + 1
        : Math.max(0, end - o.maxBlocks + 1);
    const anchorTime = working?.coverage.to_time;
    let cutoff =
      o.backfillDays && anchorTime ? anchorTime - o.backfillDays * 86400 : null;
    while (height >= 0 && height <= end && processed < o.maxBlocks) {
      client.checkBudget?.();
      if (
        backwards &&
        cutoff !== null &&
        (pending.at(-1)?.time ?? working?.coverage.from_time) <= cutoff
      )
        break;
      const host = height % (o.hosts?.length ?? 2);
      let block = await read(`${o.cacheDir}/blocks/${height}.json`);
      let fetchedHash;
      if (
        block &&
        height >= tip - 11 &&
        (fetchedHash = await client.get("/block-height/" + height, host)) !==
          block.hash
      ) {
        await rm(`${o.cacheDir}/blocks/${height}.json`);
        block = null;
      }
      if (!block) {
        const hash =
          fetchedHash ?? (await client.get("/block-height/" + height, host));
        const parsed = parseBlock(
          await client.get("/block/" + hash + "/raw", host, true),
        );
        if (parsed.hash !== hash) throw Error("Raw block hash mismatch");
        block = { height, hash, time: parsed.time, p2pk_spends: [] };
        for (const tx of parsed.transactions) {
          if (!tx.inputs.some(isCandidate)) continue;
          candidates++;
          const json = await client.get("/tx/" + tx.txid, host);
          if (json.txid !== tx.txid || json.status?.block_hash !== hash)
            throw Error("Transaction block mismatch (possible reorg)");
          const inputs = [];
          for (const v of verifiedInputs(json)) {
            if (!Number.isSafeInteger(v.prevout.value) || v.prevout.value < 0)
              throw Error("Invalid P2PK prevout amount");
            const path = `${o.cacheDir}/funding/${v.txid}.json`;
            let funding = await read(path);
            if (!funding) {
              const full = await client.get("/tx/" + v.txid, host);
              if (
                full.txid !== v.txid ||
                !full.status?.confirmed ||
                !Number.isInteger(full.status.block_height) ||
                !Number.isInteger(full.status.block_time) ||
                typeof full.vin?.[0]?.is_coinbase !== "boolean"
              )
                throw Error("Funding transaction not confirmed");
              funding = {
                status: full.status,
                vin: [{ is_coinbase: full.vin[0].is_coinbase === true }],
              };
              await write(path, funding);
            }
            inputs.push({
              txid: v.txid,
              vout: v.vout,
              sats: v.prevout.value,
              ...fundingDetails(funding, block.time),
            });
          }
          if (inputs.length) {
            verified++;
            const destinations = {};
            for (const v of json.vout) {
              if (!Number.isSafeInteger(v.value) || v.value < 0)
                throw Error("Invalid destination amount");
              const type = v.scriptpubkey_type || "unknown";
              destinations[type] = (destinations[type] || 0) + v.value;
            }
            block.p2pk_spends.push({
              txid: tx.txid,
              height,
              time: block.time,
              sats: inputs.reduce((n, v) => n + v.sats, 0),
              inputs,
              destinations,
            });
          }
        }
        // A block is cached only after every candidate and funding lookup succeeds.
        await write(`${o.cacheDir}/blocks/${height}.json`, block);
      }
      pending.push(block);
      dirty = true;
      processed++;
      checkpointBlocks++;
      if (checkpointBlocks >= 25 || Date.now() - checkpointTime >= 30000)
        await checkpoint();
      console.log(
        `Block ${height}: ${block.p2pk_spends.length} P2PK transactions; coverage ${backwards ? block.height : (working?.coverage.from_height ?? pending[0].height)}–${backwards ? (working?.coverage.to_height ?? pending[0].height) : block.height}`,
      );
      if (backwards) {
        cutoff ??= block.time - o.backfillDays * 86400;
        if (block.time <= cutoff) break;
        height--;
      } else height++;
    }
  } catch (error) {
    if (!checkpointFailed) {
      try {
        await checkpoint();
      } catch (flushError) {
        // Preserve the primary failure; a budget stop must still report a
        // publication failure as an error.
        if (error instanceof BudgetError) error = flushError;
        else console.error(`Checkpoint also failed: ${flushError.message}`);
      }
    }
    if (!(error instanceof BudgetError)) {
      console.error(error.message);
      return {
        processed,
        candidates,
        verified,
        requests: client.requests,
        error: error.message,
      };
    }
    console.warn(
      `Stopped cleanly: ${error.message}; completed blocks retained`,
    );
  }
  try {
    await checkpoint();
  } catch (error) {
    console.error(error.message);
    return {
      processed,
      candidates,
      verified,
      requests: client.requests,
      error: error.message,
    };
  }
  return { processed, candidates, verified, requests: client.requests };
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const result = await scan(options(process.argv.slice(2)));
  console.log(JSON.stringify(result));
  if (result.error) process.exitCode = 1;
}
