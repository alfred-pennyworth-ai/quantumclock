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
