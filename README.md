# Quantumclock

A sober static dashboard of bitcoin held behind public keys visible on-chain. No quantum computer can break these keys today. Published at https://alfred-pennyworth-ai.github.io/quantumclock/.

## Data and method

- [Bitcoin Years, from Bitview data](https://bitcoinyears.com/quantum/) supplies the daily [CSV](https://bitcoinyears.com/data/quantum/exposure.csv), under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/); [dataset DOI](https://doi.org/10.5281/zenodo.24952817). Figure dates and fetch timestamps are displayed. Six non-overlapping script types; source normally lags 2–3 days. P2MS and genesis output excluded.
- [mempool.space](https://mempool.space/) public API supplies tip height and USD/EUR/GBP price context. No keys. Its API data is separate from the Bitcoin Years licence.
- Cross-check links only: [btc.network](https://btc.network/quantum-exposure), [QDay BTC](https://qdaybtc.com/), [Elliptic Curve](https://ellipticcurve.net/).

Changes subtract exact calendar-day observations. Daily P2PK rates divide changes by window length. Years to zero is computed only for a negative 365-day rate, assuming that rate persists; it is not a forecast. Net changes do not establish secure migration. See methodology.html for scope and limitations.

## Run locally (Node 22)

```sh
node scripts/build-data.mjs
node --test tests/*.test.mjs
node scripts/build-site.mjs
python3 -m http.server 8000 --directory _site
```

Open http://localhost:8000/ . No dependencies or bundler. All site assets and data paths are relative for GitHub Pages subpath hosting.

The fetch script requests the CSV once per successful run, validates headers/numbers/category sums (up to 5 BTC rounding tolerance), and computes all windows from daily history. Network failures warn and retain previous files; invalid data fails with a nonzero exit. Requests retry at most three times, respect Retry-After, and use a descriptive user agent. Long Retry-After responses defer to the next run.

Small summary.json and chain.json snapshots are committed. series.json is a compact weekly chart series generated on every workflow run and never committed. Failed exposure fetches remove the chart series so the chart shows unavailable. No large raw CSV is committed. GitHub Actions refreshes daily at 06:20 UTC, on pushes to main and manually, commits snapshots, and deploys the same run to Pages.

Tune source constants, request limits, sampling cadence and validation in scripts/build-data.mjs and scripts/data-lib.mjs; change the schedule in .github/workflows/deploy.yml. Chart colors/layout live in assets/. Do not loosen validation to conceal source disagreements. Missing data must remain unavailable.

## Hosting and analytics

`node scripts/build-site.mjs` assembles `_site/` from the HTML templates and reads the existing data snapshots. Assets, pages and data use relative URLs for root and subpath hosting. Preview the assembled output, not the HTML templates.

## Deployments

The source repository publishes the [preview](https://alfred-pennyworth-ai.github.io/quantumclock/): feedback enabled, robots noindex, canonical links to [production](https://alfred-pennyworth-ai.github.io/quantumclock-prod/). Production is indexable, self-canonical, and contains no feedback assets. The 404 page is always noindex with no canonical.

The existing refresh, validation and snapshot persistence workflow builds both outputs, deploys preview, then publishes production into `site/` in `alfred-pennyworth-ai/quantumclock-prod`. Configure the source repository secret `PROD_DEPLOY_KEY` with write access to that repository. The production Pages workflow is maintained in `deploy/prod-pages.yml` and copied during publication; the production repository README is preserved.

Optional Actions variables `SITE_URL` (preview) and `PROD_SITE_URL` (production) override the default Pages URLs. For a production custom domain, set `PROD_SITE_URL`, configure Pages and DNS; the build generates CNAME from that host only for production. Preview never copies a source CNAME.

Local builds (Node 22, no data refresh):

```sh
DEPLOY_ENV=preview FEEDBACK=1 SITE_URL=https://alfred-pennyworth-ai.github.io/quantumclock/ node scripts/build-site.mjs /tmp/quantumclock-preview
DEPLOY_ENV=prod FEEDBACK=0 SITE_URL=https://alfred-pennyworth-ai.github.io/quantumclock-prod/ node scripts/build-site.mjs /tmp/quantumclock-prod
```

`DEPLOY_ENV` defaults to `preview`; `FEEDBACK` defaults to 1 for preview and 0 for prod. `PROD_URL` overrides the preview canonical destination. URLs must be HTTP(S) bases without credentials, query or fragment; trailing slashes are normalized. `GITHUB_SHA`, when set, supplies a 12-character build marker. Analytics registers the build environment alongside the site name.


Every page includes the official [PostHog web loader](https://posthog.com/docs/libraries/js) through `assets/analytics.js`. We use PostHog for anonymous usage analytics, including automatic interactions and pageviews, with identified-only person profiles. Its client project key is public. Blocking analytics does not affect the dashboard.

The workflow validates refreshed snapshots before committing summary and chain files. Failed refreshes or tests restore the previous committed snapshots and remove chart data before deploying.

## P2PK rotation

`p2pk.html` adds Bitcoin Years daily balances and net outflows (previous balance minus ending balance), alongside a separately verified gross P2PK spend feed. `data/p2pk-daily.json` is generated each refresh, like `series.json`, and is not committed. Missing daily history or scan coverage renders unavailable. `data/p2pk-spends.json` starts with explicit unavailable coverage; no sample spends or estimated totals are published.

The operator can run the initial backfill once (do not run this as a routine check):

```sh
node scripts/p2pk-scan.mjs --backfill-days 90 --max-requests 60000 --max-minutes 600
```

Backfill walks backwards from tip minus two blocks, or from the earliest existing coverage. It resumes from cached complete blocks and checkpoints fully verified progress every 25 blocks or 30 seconds, and at completion or stop, to the output, so a budget stop leaves a valid contiguous partial scan. Re-running the same command extends the same coverage until the requested days are covered. Blocks are downloaded once as raw bytes, never paginated through transaction lists, and never stored raw. Only candidate transactions and distinct funding metadata require JSON lookups. Requests are sequential, at least one second apart per host, alternate hosts by height, and honor Retry-After with bounded retry/failover. `.cache/p2pk/` holds completed block results and permanent funding metadata; it is ignored by git.

Routine continuation (also run daily by Actions, with a 45-minute job timeout):

```sh
node scripts/p2pk-scan.mjs --max-blocks 250 --max-requests 6000 --max-minutes 25
```

The committed coverage includes endpoint hashes, allowing continuation on a fresh runner without a cache. With no coverage, incremental mode bootstraps the latest 250 confirmed blocks. A mismatch at the endpoint triggers rollback to a known matching anchor (checking cached or recent committed anchors in descending order, otherwise the committed first block); a deeper reorg can require a new scan. The scanner caches only completely verified heights and writes atomically. It normally keeps full input details for the newest 300 transactions and every ≥50 BTC move. Before reaching the 1 MB output limit it compacts older large moves, then oversized recent records, then trims feed rows older than about 120 days and advances `retained_from_time`. Exceptional dense recent histories shorten the feed further while retaining exact 7/30/90-day contributions grouped by block (`window_history` entries are `[height,time,sats,txs,inputs]`, with `window_history_from_time` disclosing aggregate retention). Coverage, all-coverage totals and the top ten remain separate from feed retention; ages are rounded to 0.1 days. Rollbacks publish immediately. Budget stops are clean; other failures return nonzero after saving completed verified progress. Actions keeps that progress if snapshot tests pass; validation failure restores only `data/p2pk-spends.json` with `git checkout -- data/p2pk-spends.json`. Tests run before snapshot commits, including after fallback restoration. Offline `--rebuild-from-cache` selects the newest contiguous run ending at the highest cached height, reports skipped islands, and snapshots the run once. Round-one full-input block caches remain supported.

For a bounded live check without replacing published data:

```sh
node scripts/p2pk-scan.mjs --max-blocks 3 --max-requests 80 --max-minutes 3 --cache-dir .cache/p2pk-check --output .cache/p2pk-check/spends.json
```

`--cache-dir`, `--output`, `--max-blocks`, `--max-requests`, `--max-minutes` and `--backfill-days` accept explicit paths or positive integer limits. When a proxy is required, recent Node 22 versions support `node --use-env-proxy ...`. No credentials are needed. See the methodology for timestamp precision, gross/net differences, funding age, coinbase-era definitions, and the absence of miner attribution.

Rebuild offline with `node scripts/p2pk-scan.mjs --rebuild-from-cache --cache-dir .cache/p2pk --output data/p2pk-spends.json`. This makes zero network requests and uses the newest contiguous run ending at the highest cached height. Existing round-one block and funding cache files remain compatible. Normal resume only rechecks cached hashes within the latest 12 tip blocks.

The scanner accepts `--min-interval-ms` (positive integer, default 1000) for the minimum request gap per host. Use `--hosts https://mempool.space/api` to select one host, or pass comma-separated HTTP(S) Esplora base URLs (including `http:` for local mirrors; empty or duplicate entries are rejected). The published `source` lists the configured hosts (default: mempool.space and blockstream.info). HTTP 429 cools down each host for exponentially increasing delays from 30 seconds to 15 minutes, honoring a larger Retry-After. Success resets that host’s 429 counter. Requests fail over immediately; cooled hosts are skipped until eligible. When all hosts cool down, the scanner waits for the earliest cooldown or stops cleanly at its wall-clock budget. Snapshots are constructed only at checkpoints (25 blocks, 30 seconds, or stop). The output keeps twenty largest-move candidates and publishes ten. `largest_exact_count` tracks the guaranteed prefix after replacements or rollbacks so reserve refills cannot silently claim lost ranking accuracy. Discarded feed aggregates retain rollback/replacement totals for up to 1000 block/time groups; older accounting is marked by `lost_through_height`. Touching older discarded accounting requires offline rebuild rather than guessing totals. Window availability advances only when window detail is actually discarded.

Partial P2PK windows sum only the scanned range, without annualising or extrapolating. The operator backfill extends coverage backwards; later commits will turn windows into full windows as coverage grows. Lost window data remains unavailable.
