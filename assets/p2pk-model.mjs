export function windowSummary(data, days, now = Date.now() / 1000, { allowPartial = false } = {}) {
  const c = data?.coverage,
    start = now - days * 86400;
  if (!c || !Number.isFinite(c.from_time) || !Number.isFinite(c.to_time) ||
      c.from_time >= now || c.to_time < now) return null;
  const partial = c.from_time > start;
  const coveredFrom = partial ? c.from_time : start;
  if ((partial && !allowPartial) ||
      (data.window_history_from_time ?? data.retained_from_time ?? c.from_time) > coveredFrom)
    return null;
  const metadata = allowPartial ? (partial ? {
    partial: true,
    covered_from_time: coveredFrom,
    covered_to_time: now,
    covered_days: (now - coveredFrom) / 86400,
    window_days: days,
  } : { partial: false }) : {};
  if (!partial && now === c.to_time && data.windows && Object.hasOwn(data.windows, days))
    return data.windows[days] == null ? null : { ...data.windows[days], ...metadata };
  // Full windows exclude their start; partial scans include the first scanned block.
  const inRange = (time) => (partial ? time >= coveredFrom : time > start) && time <= now;
  const rows = data.spends.filter((s) => inRange(s.time));
  const history = (data.window_history || []).filter((r) => inRange(r[1]));
  return {
    ...metadata,
    sats:
      history.reduce((n, r) => n + r[2], 0) +
      rows.reduce((n, s) => n + s.sats, 0),
    txs: rows.length + history.reduce((n, r) => n + r[3], 0),
    inputs:
      history.reduce((n, r) => n + r[4], 0) +
      rows.reduce((n, s) => n + (s.input_count ?? s.inputs.length), 0),
  };
}
export function netChanges(rows, period) {
  const groups = new Map();
  for (let i = 1; i < rows.length; i++) {
    const [date, balance] = rows[i],
      previous = rows[i - 1];
    const d = new Date(date + "T00:00:00Z");
    let key = date;
    if (period === "week") {
      d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
      key = d.toISOString().slice(0, 10);
    }
    if (period === "month") key = date.slice(0, 7);
    const group = groups.get(key) || {
      period: key,
      net_outflow_btc: 0,
      days: 0,
      available: true,
    };
    group.available &&= Date.parse(date) - Date.parse(previous[0]) === 86400000;
    group.net_outflow_btc += previous[1] - balance;
    group.days++;
    groups.set(key, group);
  }
  for (const group of groups.values()) {
    const d = new Date(
      group.period.length === 7
        ? group.period + "-01T00:00:00Z"
        : group.period + "T00:00:00Z",
    );
    const expected =
      period === "week"
        ? 7
        : period === "month"
          ? new Date(
              Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0),
            ).getUTCDate()
          : 1;
    group.partial = group.days !== expected;
  }
  return [...groups.values()]
    .reverse()
    .slice(0, period === "day" ? 90 : period === "week" ? 52 : 24);
}

export function filterRange(rows, days = 90) {
  const clean = (rows || []).filter(([d, v]) => /^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(Date.parse(d)) && Number.isFinite(v)).sort((a, b) => a[0].localeCompare(b[0]));
  const end = Date.parse(clean.at(-1)?.[0]);
  return days === 'all' ? clean : clean.filter(([d]) => Date.parse(d) > end - Number(days) * 86400000);
}

export function balanceAxis(values) {
  values = values.filter(Number.isFinite);
  if (!values.length) return { min: 0, max: 1, ticks: [0, 0.25, 0.5, 0.75, 1] };
  const low = Math.min(...values), high = Math.max(...values);
  const span = Math.max(high - low, Math.abs(high) * 0.00001, 1);
  const raw = (high - low + span * 0.2) / 4;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const candidates = [0.5, 1, 2, 2.5, 5, 10].map(n => n * magnitude).map(step => {
    const min = Math.max(0, Math.floor((low - span * 0.1) / step) * step);
    const max = Math.ceil((high + span * 0.1) / step) * step;
    return { min, max, step, count: Math.round((max - min) / step) + 1 };
  });
  const chosen = candidates.filter(a => a.count >= 4 && a.count <= 6).sort((a, b) => Math.abs(a.count - 5) - Math.abs(b.count - 5))[0];
  if (!chosen) {
    const min = Math.max(0, low - span * 0.1), max = high + span * 0.1;
    return { min, max, ticks: Array.from({ length: 5 }, (_, i) => min + i * (max - min) / 4) };
  }
  const { min, max, step, count } = chosen;
  const ticks = Array.from({ length: count }, (_, i) => min + i * step);
  return { min, max, ticks };
}

// History rows aggregate REMOVED feed transactions by block, not all block
// transactions. A retained transaction in the same block must still be added.
export function grossDaily(data) {
  const c = data?.coverage;
  if (!c || !Number.isFinite(c.from_time) || !Number.isFinite(c.to_time) || c.to_time <= c.from_time) return null;
  const boundary = data.window_history_from_time ?? data.retained_from_time ?? c.from_time;
  // Loss boundaries are exclusive for exact windows. Conservatively omit the
  // boundary second when history starts after coverage, even at UTC midnight.
  const from = Math.max(c.from_time, boundary > c.from_time ? boundary + 1 : boundary);
  if (from >= c.to_time) return null;
  const buckets = new Map();
  for (let day = Math.floor(from / 86400) * 86400; day <= c.to_time; day += 86400) {
    buckets.set(day, { date: new Date(day * 1000).toISOString().slice(0, 10), sats: 0,
      partial: day < from || day + 86400 > c.to_time });
  }
  const add = (time, sats) => {
    if (!Number.isFinite(time) || !Number.isFinite(sats) || time < from || time > c.to_time) return;
    buckets.get(Math.floor(time / 86400) * 86400).sats += sats;
  };
  for (const s of data.spends || []) add(s.time, s.sats);
  for (const r of data.window_history || []) add(r[1], r[2]);
  let cumulative = 0;
  return { from, to: c.to_time, rows: [...buckets.values()].map(r => ({ ...r, cumulative: cumulative += r.sats })) };
}

export function explanationData(daily, data, summary) {
  const gross = grossDaily(data);
  const observations = filterRange(daily, 'all');
  const comparisons = (gross?.rows || []).filter(r => !r.partial).flatMap(r => {
    const index = observations.findIndex(n => n[0] === r.date);
    const previous = observations[index - 1], current = observations[index];
    return previous && current && Date.parse(current[0]) - Date.parse(previous[0]) === 86400000
      ? [{ date: r.date, net: previous[1] - current[1], gross: r.sats / 1e8 }] : [];
  });
  const lastDate = observations.at(-1)?.[0];
  const later = lastDate ? gross?.rows.filter(r => r.date > lastDate) : null;
  return {
    comparisons,
    sharedNet: comparisons.length ? comparisons.reduce((sum, r) => sum + r.net, 0) : null,
    sharedGross: comparisons.length ? comparisons.reduce((sum, r) => sum + r.gross, 0) : null,
    grossAfterLastNetDate: later ? later.reduce((sum, r) => sum + r.sats / 1e8, 0) : null,
    lastDate,
    net: Number.isFinite(summary?.changes?.p2pk?.['7']) ? summary.changes.p2pk['7'] : null,
    netEnd: summary?.date,
    gross: data?.coverage ? windowSummary(data, 7, data.coverage.to_time, { allowPartial: true }) : null,
    grossEnd: data?.coverage?.to_time,

  };
}
export const coveredDays = days => (Math.floor(days * 10) / 10).toFixed(1);

export function grossAxis(values) {
  const peak = Math.max(0, ...values.filter(Number.isFinite));
  const raw = (peak || 1) / 4;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map(n => n * magnitude).find(n => n >= raw);
  const max = step * 4;
  return { min: 0, max, ticks: Array.from({ length: 5 }, (_, i) => i * step) };
}

// Round floating-point step noise before selecting the required decimal places.
export function tickFormatter(axis) {
  const step = Number((axis.ticks[1] - axis.ticks[0]).toPrecision(10));
  let digits = 0;
  while (digits < 8 && Math.abs(Number(step.toFixed(digits)) - step) > Math.abs(step) * 1e-9) digits++;
  return n => new Intl.NumberFormat('en-US', { maximumFractionDigits: digits }).format(n);
}
