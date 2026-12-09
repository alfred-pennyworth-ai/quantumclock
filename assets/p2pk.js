import { drawChart, renderGrossAndExplanation } from "./p2pk-charts.mjs";
import { windowSummary, netChanges, filterRange, coveredDays } from "./p2pk-model.mjs";
const $ = (id) => document.getElementById(id);
const fmt = (n, d = 8) =>
  n == null
    ? "Unavailable"
    : new Intl.NumberFormat("en-US", { maximumFractionDigits: d }).format(n);
const typeName = (t) => t.replace(/^v[01]_/, "").toUpperCase();
const btc = (n, digits = 8) => `${fmt(n / 1e8, digits)} BTC`;
const utc = (n) =>
  new Date(n * 1000).toISOString().replace("T", " ").replace(".000Z", " UTC");
const el = (tag, text, className) => {
  const n = document.createElement(tag);
  if (text !== undefined) n.textContent = text;
  if (className) n.className = className;
  return n;
};
async function load(name) {
  try {
    const r = await fetch(`data/${name}.json`);
    if (!r.ok) return null;
    return await r.json();
  } catch {
    return null;
  }
}
const [daily, data, summary] = await Promise.all(
  ["p2pk-daily", "p2pk-spends", "summary"].map(load),
);
if (summary?.source)
  $("trend-source").textContent =
    `Figure date: ${summary.source.last_date}; fetched ${summary.source.fetched_at}. Source normally lags 2–3 days.`;
if (daily?.length > 1) {
  const rows = filterRange(daily, "all");
  if (rows.length > 1) {
    const renderBalance = (range = 90) => {
      const selected = filterRange(rows, range);
      drawChart($("balance-chart"), selected.map(([date, value]) => ({ date, value })), false);
      $("trend-dates").textContent = `${selected[0][0]}–${selected.at(-1)[0]} · daily observations · BTC · zoomed balance axis`;
    };
    for (const button of document.querySelectorAll("[data-balance-range]")) {
      button.addEventListener("click", () => {
        for (const other of document.querySelectorAll("[data-balance-range]")) other.setAttribute("aria-pressed", String(other === button));
        renderBalance(button.dataset.balanceRange);
      });
    }
    renderBalance();
    const renderNet = () => {
      $("net-rows").replaceChildren();
      const period = $("net-period").value;
      for (const r of netChanges(rows, period)) {
        const tr = el("tr");
        tr.append(
          el("th", r.period),
          el(
            "td",
            r.available
              ? fmt(r.net_outflow_btc)
              : "Unavailable — missing daily observations",
          ),
          el("td", `${r.days}${r.partial ? " (partial period)" : ""}`),
        );
        $("net-rows").append(tr);
      }
      $("net-status").textContent =
        "Outflow is positive; growth is negative. ISO weeks start Monday (shown by start date). Partial first/current periods are marked.";
    };
    $("net-period").addEventListener("change", renderNet);
    renderNet();
  }
}
renderGrossAndExplanation(daily, data, summary);
const c = data?.coverage;
const coverage = c
  ? `${utc(c.from_time)}–${utc(c.to_time)}`
  : "no completed blocks";
$("coverage").textContent = c
  ? `Contiguous scan: blocks ${c.from_height}–${c.to_height} (${fmt(c.blocks_scanned, 0)} blocks), ${coverage}.`
  : `Unavailable — ${data?.unavailable_reason || "no completed on-chain scan has been published"}.`;
if (c)
  $("scan-freshness").textContent =
    `Snapshot generated ${data.generated_at}. Endpoint: ${utc(c.to_time)}; scanner stops at tip minus 2 blocks. Retained feed rows begin ${utc(Math.max(c.from_time, data.retained_from_time || 0))}. Check these dates for freshness.`;
for (const days of [7, 30, 90]) {
  const card = el("article", undefined, "card ds-stat"),
    result = c ? windowSummary(data, days, c.to_time, { allowPartial: true }) : null;
  card.append(
    el("p", `BTC moved out of P2PK · last ${days} days`, "ds-stat__label"),
    el(
      "strong",
      result ? btc(result.sats, 2) : `Unavailable — scan covers only ${coverage}`,
    ),
  );
  if (result?.partial)
    card.append(el("p", `Partial — only ${coveredDays(result.covered_days)} of ${days} days scanned (since ${utc(result.covered_from_time)}); more history is being backfilled`));
  if (result)
    card.append(
      el(
        "p",
        `${fmt(result.inputs, 0)} P2PK input${result.inputs === 1 ? "" : "s"} / ${fmt(result.txs, 0)} transaction${result.txs === 1 ? "" : "s"}`,
      ),
    );
  $("outflow-cards").append(card);
}
function txLink(s) {
  const a = el("a", s.txid);
  a.href = `https://mempool.space/tx/${s.txid}`;
  a.className = "txid";
  return a;
}
if (c) {
  const spends = data.spends;
  const txCount = data.totals?.txs ?? spends.length;
  const inputCount =
    data.totals?.inputs ??
    spends.reduce((n, s) => n + (s.input_count ?? s.inputs.length), 0);
  $("scan-counts").textContent =
    `${fmt(txCount, 0)} transaction${txCount === 1 ? "" : "s"} / ${fmt(inputCount, 0)} P2PK input spend${inputCount === 1 ? "" : "s"} in scanned coverage.`;
  $("largest").replaceChildren();
  $("spend-feed").replaceChildren();
  if (!spends.length) {
    $("largest").append(
      el("p", "No P2PK spends found in the scanned coverage."),
    );
    $("spend-feed").append(
      el("p", "No P2PK spends found in the scanned coverage."),
    );
  }
  for (const s of data.largest ||
    [...spends].sort((a, b) => b.sats - a.sats).slice(0, 10)) {
    const p = el("p", `${btc(s.sats)} · block ${s.height} · ${utc(s.time)} · `);
    p.append(txLink(s));
    $("largest").append(p);
  }
  let shown = 0;
  const more = () => {
    const stop = Math.min(shown + 25, 200, spends.length);
    while (shown < stop) {
      const s = spends[shown++],
        article = el(
          "article",
          undefined,
          s.sats >= 50e8 ? "spend large-move" : "spend ds-card",
        );
      article.append(
        txLink(s),
        el(
          "p",
          `Block ${s.height} · ${utc(s.time)} · ${btc(s.sats)} from ${s.input_count ?? s.inputs.length} P2PK input${(s.input_count ?? s.inputs.length) === 1 ? "" : "s"}${s.sats >= 50e8 ? " · ≥50 BTC" : ""}`,
        ),
      );
      const details = el("details"),
        label = el(
          "summary",
          `Funding details (${s.input_count ?? s.inputs.length} input${(s.input_count ?? s.inputs.length) === 1 ? "" : "s"})`,
        );
      details.append(label);
      if (!s.inputs)
        details.append(
          el(
            "p",
            `${s.coinbase_era_inputs} coinbase-era input${s.coinbase_era_inputs === 1 ? "" : "s"} · funding years ${s.min_funding_year ?? "Unavailable"}–${s.max_funding_year ?? "Unavailable"} · oldest age ${s.oldest_age_days == null ? "Unavailable" : fmt(s.oldest_age_days, 1) + " days"}`,
          ),
        );
      for (const input of s.inputs || [])
        details.append(
          el(
            "p",
            `${btc(input.sats)} · funding block ${input.funding_height ?? "Unavailable"} · ${input.coinbase ? "mining" : "funding"} year ${input.funding_year ?? "Unavailable"} · coin age ${input.age_days == null ? "Unavailable" : `${fmt(input.age_days / 365.25, 2)} years / ${fmt(input.age_days, 1)} days`} · coinbase: ${input.coinbase ? "yes" : "no"}${input.coinbase_era ? " · 2009–2010 coinbase era" : ""}`,
          ),
        );
      article.append(
        details,
        el(
          "p",
          `P2PK → ${Object.keys(s.destinations).map(typeName).join(", ")} · ${Object.entries(
            s.destinations,
          )
            .map(([t, n]) => `${typeName(t)}: ${btc(n)}`)
            .join(" · ")}`,
        ),
      );
      $("spend-feed").append(article);
    }
    $("show-more").hidden = shown >= Math.min(200, spends.length);
  };
  $("show-more").addEventListener("click", more);
  more();
}
