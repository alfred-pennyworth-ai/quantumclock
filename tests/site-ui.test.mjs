import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const source = await readFile(new URL('../assets/site-ui.js', import.meta.url), 'utf8');
const summary = JSON.parse(await readFile(new URL('../data/summary.json', import.meta.url), 'utf8'));

async function render(fetch) {
  const freshness = { textContent: 'Unavailable' };
  const elements = ['total_btc', 'p2pk'].map(key => ({
    dataset: { summary: key }, textContent: 'Unavailable',
  }));
  await vm.runInNewContext(source, {
    fetch, Intl,
    document: {
      getElementById: id => id === 'data-freshness' ? freshness : null,
      querySelectorAll: () => elements,
    },
  });
  return { freshness, elements };
}

test('shared chrome reads dates and balances from the published summary shape', async () => {
  const state = await render(async url => {
    assert.equal(url, 'data/summary.json');
    return { ok: true, json: async () => summary };
  });
  assert.equal(state.freshness.textContent, `${summary.source.last_date} · fetched ${summary.source.fetched_at}`);
  const format = value => `${new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(value)} BTC`;
  assert.equal(state.elements[0].textContent, format(summary.total_btc));
  assert.equal(state.elements[1].textContent, format(summary.types.p2pk.btc));
});

test('shared chrome leaves unavailable values visible on missing data or failed fetch', async () => {
  for (const fetch of [
    async () => { throw Error('offline'); },
    async () => ({ ok: false }),
    async () => ({ ok: true, json: async () => ({}) }),
  ]) {
    const state = await render(fetch);
    assert.equal(state.freshness.textContent, 'Unavailable');
    assert.ok(state.elements.every(element => element.textContent === 'Unavailable'));
  }
});
