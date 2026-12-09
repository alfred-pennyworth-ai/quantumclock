import { balanceAxis, grossAxis, grossDaily, explanationData, coveredDays, tickFormatter } from './p2pk-model.mjs';
const fmt = n => Number.isFinite(n) ? new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(n) : 'Unavailable';
const btc = n => Number.isFinite(n) ? `${fmt(n)} BTC` : 'Unavailable';
const $ = id => document.getElementById(id);
const node = (tag, text) => { const n = document.createElement(tag); if (text !== undefined) n.textContent = text; return n; };
const stamp = t => Number.isFinite(t) ? new Date(t * 1000).toISOString().replace('T', ' ').replace('.000Z', ' UTC') : 'Unavailable';

export function drawChart(container, rows, gross) {
  if (!rows.length) return;
  const axis = gross ? grossAxis(rows.map(r => r.value)) : balanceAxis(rows.map(r => r.value));
  const cumulativeAxis = grossAxis(rows.map(r => r.cumulative));
  const axisLabel = tickFormatter(axis), cumulativeLabel = tickFormatter(cumulativeAxis);
  const cumulativeMax = cumulativeAxis.max;
  const firstDate = Date.parse(rows[0].date);
  const dateSlots = (Date.parse(rows.at(-1).date) - firstDate) / 86400000 + 1;
  const x = i => 140 + ((Date.parse(rows[i].date) - firstDate) / 86400000 + 0.5) / dateSlots * 700;
  const y = v => 280 - (v - axis.min) / (axis.max - axis.min) * 240;
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 1000 340');
  svg.setAttribute('role', 'group');
  svg.setAttribute('aria-label', gross ? 'Daily gross outflow bars and cumulative outflow line, BTC' : 'P2PK balance, zoomed BTC axis');
  const add = (tag, attrs, text) => {
    const n = document.createElementNS(ns, tag);
    if (tag === 'text') n.setAttribute('class', 'ds-axis');
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    if (text !== undefined) n.textContent = text;
    svg.append(n); return n;
  };
  add('text', { x: 10, y: 18 }, gross ? 'Daily BTC' : 'Balance BTC');
  if (gross) add('text', { x: 850, y: 18 }, 'Cumulative BTC');
  for (const tick of axis.ticks) {
    add('line', { x1: 140, x2: 840, y1: y(tick), y2: y(tick), class: 'chart-grid ds-grid' });
    add('text', { x: 130, y: y(tick) + 4, 'text-anchor': 'end' }, axisLabel(tick));
  }
  if (gross) for (let i = 0; i <= 4; i++) add('text', { x: 850, y: 284 - i * 60 }, cumulativeLabel(cumulativeAxis.ticks[i]));
  for (const i of [...new Set([0, Math.floor((rows.length - 1) / 2), rows.length - 1])]) add('text', { x: x(i), y: 310, 'text-anchor': 'middle' }, rows[i].date);
  if (gross) rows.forEach((r, i) => {
    add('rect', { x: x(i) - 300 / dateSlots, y: r.partial ? 40 : y(r.value), width: 600 / dateSlots, height: r.partial ? 240 : Math.max(0, 280 - y(r.value)), class: r.partial ? 'chart-partial-bg' : 'chart-bar ds-series-7' });
    if (r.partial) {
      add('rect', { x: x(i) - 300 / dateSlots, y: y(r.value), width: 600 / dateSlots, height: Math.max(0, 280 - y(r.value)), class: 'chart-bar ds-series-7' });
      add('text', { x: x(i), y: 330, 'text-anchor': 'middle' }, 'partial day');
    }
  });
  add('path', { d: rows.map((r, i) => `${i ? 'L' : 'M'}${x(i)},${gross ? 280 - r.cumulative / cumulativeMax * 240 : y(r.value)}`).join(' '), class: 'chart-line ds-series-1' });
  const marker = add('line', { x1: x(0), x2: x(0), y1: 40, y2: 280, class: 'chart-cursor' });
  const tooltip = node('p'); tooltip.className = 'chart-tooltip';
  const live = node('p'); live.className = 'chart-live'; live.setAttribute('aria-live', 'polite');
  const overlay = add('rect', { x: 140, y: 35, width: 700, height: 250, fill: 'transparent', tabindex: 0, role: 'group', 'aria-label': 'Explore chart with Left and Right arrow keys, Home and End. Values are shown below the chart.' });
  overlay.setAttribute('style', 'touch-action: pan-y');
  let index = 0;
  const show = (i, announce = false) => {
    index = Math.max(0, Math.min(rows.length - 1, i));
    const r = rows[index];
    marker.setAttribute('x1', x(index)); marker.setAttribute('x2', x(index));
    tooltip.textContent = `${r.date}: ${fmt(r.value)} BTC${gross ? ` gross; ${fmt(r.cumulative)} BTC cumulative${r.partial ? ' · partial day' : ''}` : ''}`;
    if (announce) live.textContent = tooltip.textContent;
  };
  const point = (e, announce = false) => {
    const ctm = svg.getScreenCTM();
    if (!ctm) return;
    const p = svg.createSVGPoint();
    p.x = e.clientX;
    p.y = e.clientY;
    let local;
    try { local = p.matrixTransform(ctm.inverse()); } catch { return; }
    const nearest = rows.reduce((best, _, i) => Math.abs(x(i) - local.x) < Math.abs(x(best) - local.x) ? i : best, 0);
    show(nearest, announce);
  };
  overlay.addEventListener('pointermove', e => point(e));
  overlay.addEventListener('pointerdown', e => { overlay.focus(); point(e, true); });
  overlay.addEventListener('pointerup', e => point(e, true));
  overlay.addEventListener('keydown', e => {
    const next = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: rows.length - 1 }[e.key];
    if (next !== undefined) { e.preventDefault(); show(next, true); }
  });
  container.replaceChildren(svg, tooltip, live); show(rows.length - 1);
}

export function renderGrossAndExplanation(daily, data, summary) {
  const g = grossDaily(data);
  if (g) {
    drawChart($('gross-chart'), g.rows.map(r => ({ ...r, value: r.sats / 1e8, cumulative: r.cumulative / 1e8 })), true);
    $('gross-dates').textContent = `Plotted coverage: ${stamp(g.from)}–${stamp(g.to)}. Boundary days are marked partial; earlier lost history is excluded. Cumulative starts at this plotted coverage.`;
  }
  else {
    const c = data?.coverage;
    $('gross-chart').replaceChildren(node('p', c && Number.isFinite(c.from_time) && Number.isFinite(c.to_time) && c.to_time > c.from_time
      ? 'Unavailable — scan history was lost; no retained history remains in this coverage.'
      : 'Unavailable — no valid scan coverage.'));
    $('gross-dates').textContent = '';
  }
  const info = explanationData(daily, data, summary);
  const partial = info.gross?.partial ? ` (Partial — only ${coveredDays(info.gross.covered_days)} of 7 days scanned)` : '';
  $('window-comparison').textContent = `Bitcoin Years net 7-day balance change: ${btc(info.net)}; window ending ${info.netEnd || 'Unavailable'} (negative means balance fell). Gross scanned 7-day outflow: ${btc(info.gross ? info.gross.sats / 1e8 : null)}${partial}; window ending ${stamp(info.grossEnd)}.`;
  $('overlap-comparison').textContent = `Shared complete UTC days (${info.comparisons.length}): net outflow ${btc(info.sharedNet)}; gross scanned outflow ${btc(info.sharedGross)}. Gross outflow on scanned days after ${info.lastDate || 'the unavailable last Bitcoin Years date'}: ${btc(info.grossAfterLastNetDate)} (not yet in the Bitcoin Years series; includes partial scanned days).`;
  if (!info.comparisons.length) { $('daily-comparison').replaceChildren(); return; }
  const table = node('table'), head = node('thead'), tr = node('tr'), body = node('tbody');
  table.className = 'ds-table';
  table.append(node('caption', 'Shared complete UTC days · BTC'));
  for (const label of ['Date (UTC)', 'Net outflow', 'Gross scanned outflow']) tr.append(node('th', label));
  head.append(tr); table.append(head, body);
  for (const r of info.comparisons) { const row = node('tr'); row.append(node('th', r.date), node('td', fmt(r.net)), node('td', fmt(r.gross))); body.append(row); }
  $('daily-comparison').replaceChildren(table);
}
