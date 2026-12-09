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
