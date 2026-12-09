import { fetchText } from "./fetch-text.mjs";
import { mkdir, writeFile, rename, rm } from "node:fs/promises";
import { parseCSV, summarize } from "./data-lib.mjs";
const SOURCE = "https://bitcoinyears.com/data/quantum/exposure.csv";
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function save(path, value) {
  await writeFile(`${path}.tmp`, JSON.stringify(value) + "\n");
  await rename(`${path}.tmp`, path);
}
await mkdir("data", { recursive: true });
await rm("data/series.json", { force: true });
await rm("data/p2pk-daily.json", { force: true });
let csv;
try {
  csv = await fetchText(SOURCE);
} catch (error) {
  console.warn(
    `Bitcoin Years FAILED: ${error.message}; previous files retained`,
  );
}
if (csv !== undefined) {
  try {
    const rows = parseCSV(csv);
    const summary = summarize(rows);
    summary.source = {
      url: SOURCE,
      credit: "Bitcoin Years, from Bitview data",
      page: "https://bitcoinyears.com/quantum/",
      licence: "https://creativecommons.org/licenses/by/4.0/",
      doi: "https://doi.org/10.5281/zenodo.24952817",
      fetched_at: new Date().toISOString(),
      last_date: summary.date,
    };
    // Weekly samples plus the latest day keep the chart below 250 KB.
    const series = rows
      .filter((r, i) => i % 7 === 0 || i === rows.length - 1)
      .map((r) => [
        r.date,
        r.p2pk_exposed_btc,
        r.p2tr_exposed_btc,
        r.operational_btc,
        r.exposed_total_btc,
        r.exposed_share_pct,
      ]);
    await save("data/series.json", {
      columns: ["date", "p2pk", "p2tr", "operational", "total", "share_pct"],
      frequency: "weekly plus latest",
      rows: series,
    });
    await save(
      "data/p2pk-daily.json",
      rows.map((r) => [r.date, r.p2pk_exposed_btc]),
    );
    await save("data/summary.json", summary);
    console.log(
      `Bitcoin Years OK: ${rows.length} daily records; ${series.length} chart records; latest ${summary.date}`,
    );
  } catch (error) {
    console.error(
      `Bitcoin Years validation FAILED: ${error.message}; previous summary retained`,
    );
    process.exitCode = 1;
  }
}
await pause(500);
try {
  const heightText = await fetchText(
    "https://mempool.space/api/blocks/tip/height",
  );
  await pause(500);
  const prices = JSON.parse(
    await fetchText("https://mempool.space/api/v1/prices"),
  );
  const height = Number(heightText);
  if (
    !Number.isInteger(height) ||
    height <= 0 ||
    !["USD", "EUR", "GBP", "time"].every(
      (k) => Number.isFinite(prices[k]) && prices[k] > 0,
    )
  )
    throw new Error("Invalid chain response");
  await save("data/chain.json", {
    height,
    prices: { USD: prices.USD, EUR: prices.EUR, GBP: prices.GBP },
    price_timestamp: new Date(prices.time * 1000).toISOString(),
    fetched_at: new Date().toISOString(),
    source: "https://mempool.space/",
  });
  console.log("mempool.space OK: 1 tip height, 1 price snapshot (USD/EUR/GBP)");
} catch (error) {
  console.warn(
    `mempool.space FAILED: ${error.message}; previous chain file retained`,
  );
}
