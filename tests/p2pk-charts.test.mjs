import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { balanceAxis, grossAxis, filterRange, grossDaily, explanationData, coveredDays, tickFormatter } from '../assets/p2pk-model.mjs';
const day = 86400;
const fixture = {
  coverage: { from_time: day / 2, to_time: day * 3.5 },
  window_history_from_time: day / 2,
  spends: [{ height: 1, time: day, sats: 2e8, inputs: [{}] }, { height: 2, time: day * 3.2, sats: 4e8, inputs: [{}] }],
  window_history: [[1, day, 3e8, 1, 1]],
};
test('balance axis zooms, pads, rounds and has a finite flat-series floor', () => {
  for (const values of [[400000, 400000], [3500000, 3500000], [1700000, 1700000.5], [1700000, 1719000], [1700000, 1700000], [0, 0], [0, 10]]) {
    const a = balanceAxis(values);
    assert.ok(a.min >= 0);
    assert.ok(a.min === 0 || a.min < Math.min(...values)); assert.ok(a.max > Math.max(...values));
    assert.ok(a.ticks.length >= 4 && a.ticks.length <= 6);
    assert.ok(Number.isFinite(a.max - a.min));
    const step = a.ticks[1] - a.ticks[0];
    a.ticks.forEach((tick, i) => {
      assert.ok(Number.isFinite(tick));
      assert.ok(Math.abs(tick - (a.ticks[0] + i * step)) < 1e-7);
    });
  }
  assert.ok(balanceAxis([1700000, 1719000]).min > 1600000);
});
test('ranges anchor to final observation and include exactly the selected daily dates', () => {
  const rows = Array.from({ length: 400 }, (_, i) => [new Date(i * day * 1000).toISOString().slice(0, 10), i]);
  for (const range of [30, 90, 365]) assert.equal(filterRange(rows, range).length, range);
  assert.equal(filterRange(rows, 'all').length, 400);
  assert.deepEqual(filterRange(null), []);
});
test('gross buckets add disjoint compacted history and feed even in same block, retain zero days and cumulative totals', () => {
  const g = grossDaily(fixture);
  assert.deepEqual(g.rows.map(r => r.sats), [0, 5e8, 0, 4e8]);
  assert.deepEqual(g.rows.map(r => r.cumulative), [0, 5e8, 5e8, 9e8]);
  assert.deepEqual(g.rows.map(r => r.partial), [true, false, false, true]);
  assert.equal(grossDaily({}), null);
  assert.equal(grossDaily({ ...fixture, window_history_from_time: day * 4 }), null);
  assert.equal(grossDaily({ ...fixture, window_history_from_time: day * 2 }).rows[0].sats, 0);
});
test('explanation numbers and complete-day comparison derive from fixture values', () => {
  const daily = [['1970-01-01', 500], ['1970-01-02', 470], ['1970-01-03', 475]];
  const info = explanationData(daily, fixture, { date: 'fixture-date', changes: { p2pk: { 7: -123 } } });
  assert.equal(info.net, -123); assert.equal(info.netEnd, 'fixture-date');
  assert.equal(info.gross.sats, 9e8); assert.equal(info.grossEnd, fixture.coverage.to_time);
  assert.deepEqual(info.comparisons, [{ date: '1970-01-02', net: 30, gross: 5 }, { date: '1970-01-03', net: -5, gross: 0 }]);
  assert.equal(explanationData([], {}, {}).net, null);
  assert.equal(coveredDays(6.99999), '6.9');
});
test('page preserves analytics, relative assets and accurate coverage copy', async () => {
  const html = await readFile(new URL('../p2pk.html', import.meta.url), 'utf8');
  for (const file of ['p2pk.html', 'methodology.html', 'README.md']) {
    assert.doesNotMatch(await readFile(new URL('../' + file, import.meta.url), 'utf8'), /Only fully covered windows are shown/);
  }
  assert.match(html, /assets\/analytics.js/); assert.match(html, /%%SITE_URL%%p2pk.html/);
  assert.match(html, /aria-pressed="true">90d/);
});

// Exercise the actual browser module against a small DOM, including fetched fixture data.
class Element {
  constructor() { this.children = []; this.attributes = {}; this.listeners = {}; this.value = 'day'; this.dataset = {}; }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  setAttribute(k, v) { this.attributes[k] = v; }
  addEventListener(k, fn) { this.listeners[k] = fn; }
  getScreenCTM() { return null; }
  focus() {}
}
test('browser entry renders charts and explanation with keyboard exploration', async () => {
  if (!vm.SourceTextModule) {
    const result = spawnSync(process.execPath, ['--experimental-vm-modules', '--test', '--test-name-pattern=browser entry', fileURLToPath(import.meta.url)], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stdout + result.stderr); return;
  }
  const root = new URL(process.env.QC_SMOKE_SITE ? '../_site/' : '../', import.meta.url);
  const html = await readFile(new URL('p2pk.html', root), 'utf8');
  const ids = new Set([...html.matchAll(/id="([^"]+)"/g)].map(m => m[1]));
  const elements = new Map();
  const buttons = ['30', '90', '365', 'all'].map(range => { const button = new Element(); button.dataset.balanceRange = range; return button; });
  const document = { getElementById(id) { assert.ok(ids.has(id), `Missing HTML element ${id}`); if (!elements.has(id)) elements.set(id, new Element()); return elements.get(id); }, createElement: () => new Element(), createElementNS: () => new Element(), querySelectorAll: () => buttons };
  const daily = [['1970-01-01', 500], ['1970-01-02', 470], ['1970-01-03', 475]];
  const tiny = { txid: 'fixture', height: 1, time: day, sats: 1, inputs: [{ sats: 1 }], destinations: { v0_p2wpkh: 1 } };
  const data = { ...fixture, spends: [tiny], largest: [tiny], generated_at: 'fixture' };
  const context = vm.createContext({ document, Intl, Date, console, fetch: async url => ({ ok: true, json: async () => url.includes('daily') ? daily : url.includes('spends') ? data : { date: '1970-01-03', changes: { p2pk: { 7: -25 } } } }) });
  const cache = new Map();
  async function load(url) {
    if (cache.has(url.href)) return cache.get(url.href);
    const mod = new vm.SourceTextModule(await readFile(url, 'utf8'), { context, identifier: url.href }); cache.set(url.href, mod);
    await mod.link(specifier => load(new URL(specifier, url))); return mod;
  }
  const mod = await load(new URL('assets/p2pk.js', root)); await mod.evaluate();
  assert.equal(elements.get('balance-chart').children.length, 3);
  for (const button of buttons) {
    button.listeners.click();
    for (const other of buttons) assert.equal(other.attributes['aria-pressed'], String(other === button));
  }
  const comparison = elements.get('daily-comparison').children[0];
  assert.equal(comparison.children[2].children.length, 2);
  assert.equal(comparison.children[2].children[0].children[1].textContent, '30');
  assert.match(elements.get('window-comparison').textContent, /Partial — only 3.0 of 7 days scanned/);
  assert.match(elements.get('overlap-comparison').textContent, /net outflow 25 BTC; gross scanned outflow 3 BTC/);
  const texts = n => [n.textContent || '', ...n.children.map(texts)].join(' ');
  assert.match(texts(elements.get('spend-feed')), /0.00000001 BTC/);
  assert.match(texts(elements.get('largest')), /0.00000001 BTC/);
  const [svg, tooltip, live] = elements.get('gross-chart').children;
  const overlay = svg.children.at(-1);
  overlay.listeners.pointermove({ clientX: 0, clientY: 0 });
  overlay.listeners.pointerdown({ clientX: 0, clientY: 0 });
  overlay.listeners.keydown({ key: 'Home', preventDefault() {} });
  assert.match(tooltip.textContent, /1970-01-01.*partial day/);
  overlay.listeners.keydown({ key: 'ArrowRight', preventDefault() {} });
  assert.match(tooltip.textContent, /1970-01-02: 3 BTC/);
  assert.match(elements.get('window-comparison').textContent, /-25 BTC/);
  const chartModule = cache.get(new URL('assets/p2pk-charts.mjs', root).href);
  const target = new Element();
  chartModule.namespace.drawChart(target, [
    { date: '1970-01-01', value: 400000 },
    { date: '1970-01-02', value: 400000 },
    { date: '1970-01-05', value: 400000 },
  ], false);
  const path = target.children[0].children.find(n => n.attributes.class === 'chart-line');
  const xs = [...path.attributes.d.matchAll(/[ML]([\d.]+),/g)].map(m => Number(m[1]));
  assert.equal((xs[2] - xs[1]) / (xs[1] - xs[0]), 3);
  svg.getScreenCTM = () => ({ inverse() { throw new Error('singular'); } });
  svg.createSVGPoint = () => ({ matrixTransform() { return { x: 0 }; } });
  assert.doesNotThrow(() => overlay.listeners.pointermove({ clientX: 0, clientY: 0 }));
  svg.getScreenCTM = () => ({ inverse: () => ({}) });
  const announced = live.textContent;
  overlay.listeners.pointermove({ clientX: 0, clientY: 0 });
  assert.equal(live.textContent, announced);
  overlay.listeners.pointerup({ clientX: 0, clientY: 0 });
  assert.equal(live.textContent, tooltip.textContent);
  assert.equal(overlay.attributes.style, 'touch-action: pan-y');
  assert.match(overlay.attributes['aria-label'], /Values are shown below the chart/);
  for (const missing of [{}, { ...fixture, window_history_from_time: day * 4 }]) {
    chartModule.namespace.renderGrossAndExplanation([], missing, {});
    assert.doesNotMatch(elements.get('overlap-comparison').textContent, /Unavailable BTC/);
    assert.doesNotMatch(elements.get('window-comparison').textContent, /Unavailable BTC/);
    assert.equal(elements.get('daily-comparison').children.length, 0);
    assert.match(texts(elements.get('gross-chart')), missing.coverage ? /history was lost/ : /no valid scan coverage/);
  }
  const bars = svg.children.filter(n => n.attributes.class === 'chart-bar');
  assert.ok(bars.every(n => n.attributes.width < 700 / 4));
});

test('gross axes use distinct rounded zero-anchored ticks, including zero series', () => {
  for (const values of [[0, 0], [1350.00009327, 5150.00045], [0.03, 0.07], [0, 0.004], [0, 0.01], [0, 0.09]]) {
    const axis = grossAxis(values);
    assert.equal(axis.min, 0);
    assert.ok(axis.max >= Math.max(...values));
    assert.equal(new Set(axis.ticks.map(tickFormatter(axis))).size, 5);
  }
});
test('gross buckets ignore non-finite timestamps and amounts', () => {
  const malformed = { ...fixture, spends: [...fixture.spends, { time: NaN, sats: 1 }, { sats: 1 }, { time: day, sats: Infinity }] };
  assert.deepEqual(grossDaily(malformed), grossDaily(fixture));
});
test('comparison pins dated net outflow, includes final complete date, excludes gaps and totals later scan days', () => {
  const start = Date.parse('2026-12-02') / 1000;
  const scan = { coverage: { from_time: start, to_time: start + 5.5 * day }, spends: [
    { time: start + day + 1, sats: 1350.00009327e8, inputs: [{}] },
    { time: start + 2 * day + 1, sats: 5150.00045e8, inputs: [{}] },
    { time: start + 4 * day + 1, sats: 12e8, inputs: [{}] },
  ] };
  const daily = [['2026-12-02', 20000], ['2026-12-03', 18650], ['2026-12-04', 13500], ['2026-12-05', 9000]];
  const info = explanationData(daily, scan, {});
  assert.deepEqual(info.comparisons.map(r => [r.date, r.net]), [['2026-12-03', 1350], ['2026-12-04', 5150], ['2026-12-05', 4500]]);
  assert.equal(info.comparisons[0].gross, 1350.00009327);
  assert.equal(info.sharedNet, 11000);
  assert.ok(Math.abs(info.sharedGross - 6500.00054327) < 1e-8);
  assert.equal(info.grossAfterLastNetDate, 12);
  assert.equal(info.gross.partial, true);
  const gap = explanationData(daily.filter(r => r[0] !== '2026-12-03'), scan, {});
  assert.deepEqual(gap.comparisons.map(r => r.date), ['2026-12-05']);
});

test('tick labels preserve step precision on gross and balance axes', () => {
  for (const axis of [ ...[0.00000004, 0.004, 0.01, 0.09].map(peak => grossAxis([0, peak])), balanceAxis([1700000, 1700000.5]) ]) {
    const labels = axis.ticks.map(tickFormatter(axis));
    assert.equal(new Set(labels).size, axis.ticks.length);
    labels.forEach((label, i) => assert.ok(Math.abs(Number(label.replaceAll(',', '')) - axis.ticks[i]) < 1e-8));
  }
});

test('all-history balance padding never produces negative ticks', () => {
  const axis = balanceAxis([0, 50, 2000000]);
  assert.equal(axis.min, 0);
  assert.ok(axis.ticks.every(tick => tick >= 0));
  assert.ok(axis.max >= 2000000);
});
