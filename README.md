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

`node scripts/build-site.mjs` assembles `_site/`, replacing `%%SITE_URL%%` in HTML metadata. With SITE_URL unset it uses the default Pages URL. To move to a custom domain, set the repository Actions variable `SITE_URL` to the full base URL (for example `https://example.org/`), configure the Pages custom domain and DNS, and add a `CNAME` file containing the domain; the build copies it. Assets, pages and data use relative URLs for root and subpath hosting. Preview the assembled output, not the HTML templates.

Every page includes the official [PostHog web loader](https://posthog.com/docs/libraries/js) through `assets/analytics.js`. We use PostHog for anonymous usage analytics, including automatic interactions and pageviews, with identified-only person profiles. Its client project key is public. Blocking analytics does not affect the dashboard.

The workflow validates refreshed snapshots before committing summary and chain files. Failed refreshes or tests restore the previous committed snapshots and remove chart data before deploying.
