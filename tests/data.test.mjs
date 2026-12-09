import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { parseCSV, summarize, TYPES } from "../scripts/data-lib.mjs";
const fixture = await readFile(
  new URL("./fixtures/exposure.csv", import.meta.url),
  "utf8",
);
test("CSV parses CRLF, validates headers, numbers, dates and type sums", () => {
  assert.equal(parseCSV(fixture.replaceAll("\n", "\r\n")).length, 6);
  assert.throws(() => parseCSV(fixture.replace("date,", "wrong,")), /header/);
  assert.throws(() => parseCSV(fixture.replace(",530,", ",600,")), /Type-sum/);
  assert.throws(() => parseCSV(fixture.replace(",500,", ",NaN,")), /numeric/);
  assert.throws(
    () => parseCSV(fixture.replace("2023-01-01", "invalid")),
    /date/,
  );
});
test("migration uses exact calendar dates and preserves unavailable windows", () => {
  const s = summarize(parseCSV(fixture));
  assert.deepEqual(s.changes.p2pk, {
    1: -5,
    7: -10,
    30: -20,
    90: -70,
    365: -270,
  });
  assert.equal(s.changes.operational[365], 10);
  assert.equal(s.changes.total[365], -250);
  assert.equal(s.p2pk_daily_change[30], -20 / 30);
  assert.equal(s.p2pk_zero_years, 230 / 270);
  const short = summarize(parseCSV(fixture).slice(-1));
  assert.equal(short.changes.p2pk[365], null);
  assert.equal(short.p2pk_zero_years, null);
  const growing = parseCSV(fixture);
  growing.at(-1).p2pk_exposed_btc = 600;
  assert.equal(summarize(growing).p2pk_zero_years, null);
});
test("committed summary schema and chain fields", async () => {
  const s = JSON.parse(await readFile("data/summary.json", "utf8"));
  assert.equal(s.schema_version, 1);
  assert.match(s.date, /^\d{4}-\d{2}-\d{2}$/);
  for (const type of TYPES) {
    for (const key of ["btc", "share_pct", "addresses"])
      assert.ok(Number.isFinite(s.types[type][key]));
    for (const window of [1, 7, 30, 90, 365])
      assert.ok(
        s.changes[type][window] === null ||
          Number.isFinite(s.changes[type][window]),
      );
  }
  assert.ok(
    Math.abs(
      Object.values(s.types).reduce((n, t) => n + t.btc, 0) - s.total_btc,
    ) <= 5,
  );
  assert.equal(s.source.credit, "Bitcoin Years, from Bitview data");
  assert.ok(Number.isFinite(Date.parse(s.source.fetched_at)));
  const c = JSON.parse(await readFile("data/chain.json", "utf8"));
  assert.ok(Number.isInteger(c.height));
  for (const currency of ["USD", "EUR", "GBP"])
    assert.ok(c.prices[currency] > 0);
  assert.ok(Number.isFinite(Date.parse(c.price_timestamp)));
});
test("local asset, link and data URLs remain relative", async () => {
  for (const file of ["index.html", "methodology.html"]) {
    const html = await readFile(file, "utf8");
    for (const match of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
      assert.ok(!match[1].startsWith("/"), `${file}: ${match[1]}`);
      if (
        !match[1].startsWith("#") &&
        !match[1].startsWith("https:") &&
        !match[1].startsWith("%%SITE_URL%%")
      )
        await readFile(match[1].split("#")[0]);
    }
  }
  const js = await readFile("assets/app.js", "utf8");
  assert.match(js, /fetch\(`data\//);
  assert.doesNotMatch(js, /fetch\(['"`]\//);
});

test("CSV rejects duplicate/unordered dates, negatives, blanks and category mismatches", () => {
  const lines = fixture.trim().split("\n");
  for (const value of ["", " ", "-1"]) {
    const cells = lines[1].split(",");
    cells[1] = value;
    assert.throws(
      () => parseCSV([lines[0], cells.join(",")].join("\n")),
      /numeric/,
    );
  }
  assert.throws(
    () => parseCSV([lines[0], lines[2], lines[1]].join("\n")),
    /date/,
  );
  assert.throws(
    () => parseCSV([lines[0], lines[1], lines[1]].join("\n")),
    /date/,
  );
  for (const field of ["structural_btc", "operational_btc"]) {
    const cells = lines[1].split(",");
    const i = lines[0].split(",").indexOf(field);
    cells[i] = Number(cells[i]) + 10;
    assert.throws(
      () => parseCSV([lines[0], cells.join(",")].join("\n")),
      /Type-sum/,
    );
  }
  assert.throws(() => parseCSV(""), /header/);
  const rows = parseCSV(fixture);
  rows.at(-1).circulating_supply_btc = 0;
  assert.equal(summarize(rows).types.p2pk.share_pct, null);
});

test("committed aggregate change and average schemas", async () => {
  const s = JSON.parse(await readFile("data/summary.json", "utf8"));
  for (const field of ["operational", "total"]) {
    for (const days of [1, 7, 30, 90, 365]) {
      assert.ok(
        s.changes[field][days] === null ||
          Number.isFinite(s.changes[field][days]),
      );
    }
  }
  for (const days of [30, 90, 365]) {
    assert.equal(
      s.p2pk_daily_change[days],
      s.changes.p2pk[days] === null ? null : s.changes.p2pk[days] / days,
    );
  }
});
