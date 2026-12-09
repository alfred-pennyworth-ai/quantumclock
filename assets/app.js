const $ = (id) => document.getElementById(id);
const number = (n, digits = 0) =>
  n == null
    ? "Unavailable"
    : new Intl.NumberFormat("en-US", { maximumFractionDigits: digits }).format(
        n,
      );
const percent = (n) => n == null ? "Unavailable" : `${number(n, 3)}%`;
const delta = (n) =>
  n == null ? "Unavailable" : `${n > 0 ? "+" : ""}${number(n)} BTC`;
async function load(name) {
  try {
    const r = await fetch(`data/${name}.json`);
    if (!r.ok) throw Error(r.status);
    return await r.json();
  } catch {
    return null;
  }
}
const [summary, chain, series] = await Promise.all(
  ["summary", "chain", "series"].map(load),
);
if (chain)
  $("chain").textContent =
    `Chain context: block ${number(chain.height)} at fetch ${chain.fetched_at}. BTC/USD $${number(chain.prices.USD)} · price timestamp ${chain.price_timestamp}. This is not the exposure snapshot’s block height.`;
if (summary) {
  $("dashboard").hidden = false;
  $("headline").textContent =
    `${number(summary.total_btc)} BTC (${percent(summary.share_pct)} of supply) behind a visible public key, as of ${summary.date}`;
  $("structural").textContent = `${number(summary.structural_btc)} BTC`;
  $("operational").textContent = `${number(summary.operational_btc)} BTC`;
  $("p2pk").textContent =
    `${number(summary.types.p2pk.btc)} BTC in P2PK outputs`;
  $("keys").textContent =
    `${number(summary.types.p2pk.addresses)} exposed keys (source count).`;
  $("usd").textContent = chain
    ? `Total exposed balance ≈ $${number(summary.total_btc * chain.prices.USD)} USD at the mempool.space price timestamp ${chain.price_timestamp}; approximate valuation, not realizable market value.`
    : "USD valuation unavailable.";
  for (const days of [30, 90, 365]) {
    const card = document.createElement("article");
    card.className = "card ds-stat";
    const label = document.createElement("p");
    label.className = "ds-stat__label";
    label.textContent = `${days}-day P2PK change`;
    const value = document.createElement("strong");
    value.textContent = delta(summary.changes.p2pk[days]);
    const rate = document.createElement("p");
    rate.className = "ds-stat__note";
    rate.textContent =
      summary.p2pk_daily_change[days] == null
        ? "Daily average unavailable."
        : `${summary.p2pk_daily_change[days] > 0 ? "+" : ""}${number(summary.p2pk_daily_change[days], 2)} BTC / day on average`;
    card.append(value, label, rate);
    $("clocks").append(card);
  }
  $("extrapolation").textContent =
    summary.p2pk_zero_years == null
      ? "Straight-line extrapolation unavailable: a negative 365-day average P2PK change is required."
      : `At the 365-day average net change, the P2PK balance would take ${number(summary.p2pk_zero_years, 1)} years to reach zero. This straight-line extrapolation is not a forecast; behavior and rates can change.`;
  for (const [type, data] of Object.entries(summary.types)) {
    const row = document.createElement("tr");
    [
      type.toUpperCase(),
      number(data.btc),
      percent(data.share_pct),
      number(data.addresses),
      delta(summary.changes[type]?.[365]),
    ].forEach((value, i) => {
      const cell = document.createElement(i ? "td" : "th");
      if (!i) cell.scope = "row";
      cell.textContent = value;
      row.append(cell);
    });
    $("types").append(row);
  }
  $("provenance").textContent =
    `Figure date: ${summary.source.last_date}. Exposure data fetched: ${summary.source.fetched_at}. Changes and extrapolation computed by Quantumclock. Source normally lags 2–3 days; consult these dates for freshness.`;
}
function chart(range) {
  if (!series?.rows?.length) return false;
  const cutoff =
    range === "all"
      ? -Infinity
      : Date.parse(series.rows.at(-1)[0]) - Number(range) * 86400000;
  const rows = series.rows.filter((r) => Date.parse(r[0]) >= cutoff);
  if (rows.length < 2) return false;
  const width = 1000,
    height = 360,
    left = 80,
    bottom = 320;
  const max = Math.max(...rows.flatMap((r) => r.slice(1, 4))) * 1.05 || 1;
  const start = Date.parse(rows[0][0]),
    end = Date.parse(rows.at(-1)[0]);
  const x = (r) => left + ((Date.parse(r[0]) - start) / (end - start)) * 900;
  const y = (value) => bottom - (value / max) * 295;
  const paths = [1, 2, 3]
    .map(
      (column, i) =>
        `<path d="${rows.map((r, j) => `${j ? "L" : "M"}${x(r).toFixed(1)},${y(r[column]).toFixed(1)}`).join(" ")}" fill="none" class="ds-series-${[1, 7, 5][i]}" stroke-width="2.5"/>`,
    )
    .join("");
  const grid = [0, 0.25, 0.5, 0.75, 1]
    .map(
      (f) =>
        `<line x1="80" x2="980" y1="${y(max * f)}" y2="${y(max * f)}" class="ds-grid"/><text class="ds-axis" x="70" y="${y(max * f) + 4}" text-anchor="end">${((max * f) / 1e6).toFixed(1)}M</text>`,
    )
    .join("");
  $("chart").innerHTML =
    `<svg viewBox="0 0 ${width} ${height}" role="img" aria-labelledby="chart-title chart-description"><title id="chart-title">Exposed bitcoin balances over time</title><desc id="chart-description">P2PK in green, Taproot in blue, operational in orange. ${rows[0][0]} to ${rows.at(-1)[0]}. Vertical scale in millions of BTC. Exact latest values are in the script table.</desc>${grid}${paths}<text class="ds-axis" x="80" y="350">${rows[0][0]}</text><text class="ds-axis" x="980" y="350" text-anchor="end">${rows.at(-1)[0]}</text></svg>`;
  $("chart-dates").textContent = `${rows[0][0]} to ${rows.at(-1)[0]}`;
  return true;
}
chart("all");
$("ranges").addEventListener("click", (event) => {
  const button = event.target.closest("button");
  if (!button) return;
  if (!chart(button.dataset.range)) return;
  for (const child of $("ranges").querySelectorAll("button"))
    child.setAttribute("aria-pressed", String(child === button));
});
