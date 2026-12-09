export const TYPES = ["p2pk", "p2tr", "p2pkh", "p2sh", "p2wpkh", "p2wsh"];
export const WINDOWS = [1, 7, 30, 90, 365];
export function parseCSV(text) {
  const lines = text
    .trim()
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/);
  const header = lines.shift().split(",");
  const required = [
    "date",
    "circulating_supply_btc",
    "exposed_total_btc",
    "structural_btc",
    "operational_btc",
    "exposed_share_pct",
    ...TYPES.flatMap((t) => [`${t}_exposed_btc`, `${t}_exposed_addresses`]),
  ];
  if (required.some((k) => !header.includes(k)))
    throw new Error("CSV header missing required columns");
  let previous = "";
  return lines.map((line) => {
    const cells = line.split(",");
    if (cells.length !== header.length)
      throw new Error("CSV column count mismatch");
    const row = Object.fromEntries(
      header.map((key, i) => [
        key,
        key === "date" ? cells[i] : Number(cells[i]),
      ]),
    );
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(row.date) ||
      !Number.isFinite(Date.parse(row.date)) ||
      row.date <= previous
    )
      throw new Error("Invalid or unordered date");
    previous = row.date;
    if (
      header.some(
        (k, i) =>
          k !== "date" &&
          (cells[i].trim() === "" || !Number.isFinite(row[k]) || row[k] < 0),
      )
    )
      throw new Error("Invalid numeric value");
    const sum = TYPES.reduce((n, t) => n + row[`${t}_exposed_btc`], 0);
    if (
      Math.abs(sum - row.exposed_total_btc) > 5 ||
      Math.abs(
        row.p2pk_exposed_btc + row.p2tr_exposed_btc - row.structural_btc,
      ) > 3 ||
      Math.abs(
        row.structural_btc + row.operational_btc - row.exposed_total_btc,
      ) > 3
    )
      throw new Error(`Type-sum validation failed on ${row.date}`);
    return row;
  });
}
export function summarize(rows) {
  if (!rows.length) throw new Error("Empty series");
  const last = rows.at(-1);
  const fields = {
    p2pk: "p2pk_exposed_btc",
    p2tr: "p2tr_exposed_btc",
    operational: "operational_btc",
    total: "exposed_total_btc",
    ...Object.fromEntries(TYPES.slice(2).map((t) => [t, `${t}_exposed_btc`])),
  };
  const changes = Object.fromEntries(
    Object.entries(fields).map(([name, field]) => [
      name,
      Object.fromEntries(
        WINDOWS.map((days) => {
          const date = new Date(Date.parse(last.date) - days * 86400000)
            .toISOString()
            .slice(0, 10);
          const prior = rows.find((r) => r.date === date);
          return [days, prior ? last[field] - prior[field] : null];
        }),
      ),
    ]),
  );
  const daily = Object.fromEntries(
    [30, 90, 365].map((d) => [
      d,
      changes.p2pk[d] === null ? null : changes.p2pk[d] / d,
    ]),
  );
  return {
    schema_version: 1,
    date: last.date,
    records: rows.length,
    supply_btc: last.circulating_supply_btc,
    total_btc: last.exposed_total_btc,
    share_pct: last.exposed_share_pct,
    structural_btc: last.structural_btc,
    operational_btc: last.operational_btc,
    types: Object.fromEntries(
      TYPES.map((t) => [
        t,
        {
          btc: last[`${t}_exposed_btc`],
          share_pct:
            last.circulating_supply_btc > 0
              ? (last[`${t}_exposed_btc`] / last.circulating_supply_btc) * 100
              : null,
          addresses: last[`${t}_exposed_addresses`],
        },
      ]),
    ),
    changes,
    p2pk_daily_change: daily,
    p2pk_zero_years:
      daily[365] !== null && daily[365] < 0
        ? last.p2pk_exposed_btc / -daily[365] / 365
        : null,
  };
}
