import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

test("chart handles zero balances, unavailable ranges and blocked analytics", async () => {
  const nodes = new Map();
  const node = (id) => {
    if (!nodes.has(id))
      nodes.set(id, {
        textContent: "",
        innerHTML: "",
        addEventListener(name, fn) {
          this.listener = fn;
        },
        querySelectorAll() {
          return [];
        },
      });
    return nodes.get(id);
  };
  const document = {
    getElementById: node,
    createElement() {
      throw Error("not needed");
    },
  };
  const rows = [
    ["2020-01-01", 0, 0, 0],
    ["2026-12-01", 0, 0, 0],
  ];
  const app = await readFile("assets/app.js", "utf8");
  const context = vm.createContext({
    document,
    Intl,
    fetch: async (url) => ({
      ok: true,
      json: async () => (url.includes("series") ? { rows } : null),
    }),
  });
  await vm.runInContext(`(async () => {${app}\n})()`, context);
  assert.match(node("chart").innerHTML, /<svg/);
  assert.doesNotMatch(node("chart").innerHTML, /NaN|Infinity/);
  const previous = node("chart").innerHTML;
  const button = { dataset: { range: "90" } };
  node("ranges").querySelectorAll = () => {
    throw Error("pressed state changed for unavailable range");
  };
  node("ranges").listener({ target: { closest: () => button } });
  assert.equal(node("chart").innerHTML, previous);
  const analytics = await readFile("assets/analytics.js", "utf8");
  assert.doesNotThrow(() =>
    vm.runInNewContext(analytics, { document: {}, window: {} }),
  );
});

test("summary renders null percentages and null, negative and positive daily changes", async () => {
  const element = () => ({
    textContent: "",
    children: [],
    append(...children) { this.children.push(...children); },
    addEventListener() {},
  });
  const nodes = new Map();
  const node = (id) => {
    if (!nodes.has(id)) nodes.set(id, element());
    return nodes.get(id);
  };
  const summary = {
    total_btc: 100, share_pct: null, date: "2026-12-01",
    structural_btc: 100, operational_btc: 0,
    types: { p2pk: { btc: 100, addresses: 1, share_pct: null } },
    changes: { p2pk: { 30: null, 90: -180, 365: 730 } },
    p2pk_daily_change: { 30: null, 90: -2, 365: 2 },
    p2pk_zero_years: null,
    source: { last_date: "2026-12-01", fetched_at: "2026-12-04" },
  };
  const app = await readFile("assets/app.js", "utf8");
  await vm.runInNewContext(`(async () => {${app}\n})()`, {
    document: { getElementById: node, createElement: element },
    Intl,
    fetch: async (url) => ({
      ok: true,
      json: async () => url === "data/summary.json" ? summary : null,
    }),
  });
  assert.match(node("headline").textContent, /\(Unavailable of supply\)/);
  assert.equal(node("types").children[0].children[2].textContent, "Unavailable");
  assert.deepEqual(node("clocks").children.map((card) => card.children[2].textContent), [
    "Daily average unavailable.",
    "-2 BTC / day on average",
    "+2 BTC / day on average",
  ]);
});
