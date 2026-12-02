# PROGRESS — Launchpad Survival

Build log. Every claim below is backed by an actual call or file. Times UTC.

## Stage 1 — Endpoint verification — DONE (2026-12-02 ~03:53–03:58 UTC)

Environment: Node v24.22.1, curl, jq present. `COINGECKO_API_KEY` NOT set in env
(Analyst key still in claim process) → sample data is built in keyless mode.

### Verified live (real curl calls, HTTP 200 unless noted)
- `GET api.geckoterminal.com/api/v2/networks/solana/new_pools?page=1..10`
  - 20 pools/page. Page 1 covered pool_created_at 03:51:42–03:52:16Z (~34 s);
    page 10 reached back to 03:47:04Z. **All 10 pages ≈ 200 pools ≈ 5–6 minutes
    of Solana pool creations.** This is a hard sampling limit for the "new"
    cohort and is stated on the dashboard.
  - Response carries `attributes.pool_created_at`, `attributes.reserve_in_usd`,
    `relationships.dex.data.id`, `relationships.base_token.data.id` — everything
    the cohort builder needs.
- `GET .../networks/solana/pools?page=1` (top pools) — 200. Page-1 creation
  dates spanned 2026-05-01 → 2026-12-01 (sorted by size/activity, not age).
- `GET .../networks/solana/dexes` — 200. Launchpad DEX ids confirmed present:
  `pump-fun`, `pumpswap`, `raydium-launchlab`, `letsbonk-fun`, `moonshot`,
  `moonit`, `meteora-dbc`, `boop-fun`, `bags-fm`, `daos-fun`, `heaven`,
  `wavebreak`, `token-mill`, `printr-v2`, `clanker-solana`, `virtuals-solana`,
  `zora`, `stonkfun`, `memefun`, `easya-kickstart`.
- `GET .../networks/solana/dexes/pump-fun/pools?page=1` — 200; creation dates
  2026-11-24 → 2026-12-02. Page 10 reached back to 2026-11-13. → DEX listings
  can feed the 7-day cohort keyless; the 30-day window (2026-11-02 ±12h) is at
  or beyond page-10 reach for high-volume DEXes, so 30-day n will be small.
- `GET .../networks/solana/dexes/raydium-launchlab/pools?page=5` — 200;
  page 5 covered only 2026-12-01 (high creation volume → shallow time reach).
- `GET .../networks/solana/tokens/{token}/pools?page=1` — 200; returns the
  token's pools with per-pool `reserve_in_usd` + dex → used to resolve each
  token's current BEST pool (the SPEC "alive" definition).
- `GET .../networks/solana/pools/{pool}/ohlcv/hour` — 200 (context charts only;
  not required for survival numbers).
- `GET api.coingecko.com/api/v3/onchain/networks/solana/new_pools` (free
  Coingecko API, no key) — 200. Noted; pipeline default keyless source remains
  GeckoTerminal (same Coingecko onchain data family, purpose-built public API).

### Pending the Analyst key (NOT verified — no key yet)
- `GET pro-api.coingecko.com/api/v3/onchain/pools/megafilter?network=solana`
  without a key → **HTTP 401, error_code 10002 "API Key Missing"** (verified
  2026-12-02). The keyed pipeline path is implemented from the official docs
  (docs.coingecko.com/reference/pools-megafilter): paginate megafilter for
  network=solana and apply cohort windows client-side from `pool_created_at`
  (a field the documented response example carries). Server-side filter params
  can be added as an optimisation once the key lands; client-side windowing is
  correct regardless. **This path has never been run with a key.**

### Keyless cohort strategy (what the committed sample uses)
- **new (last 24h):** `new_pools` pages 1–10 (≈200 most recent pools).
- **day7 / day30:** pools from top-pools pages + per-launchpad DEX pool
  listings, filtered by `pool_created_at` into D-7 ±12h / D-30 ±12h windows.
  These listings are activity-sorted, so older-cohort samples over-represent
  pools that are still listed/active — a survivorship tilt that is stated in
  the output JSON, the README and on the dashboard. Unbiased cohort
  enumeration is exactly what the Analyst megafilter path is for.
- Each sampled pool's base token is resolved once via token-pools (page 1) to
  its current best pool; alive = best reserve ≥ threshold ($1k/$10k/$50k).

## Stage 2 — Pipeline — DONE (2026-12-02 ~04:00 UTC)
- `pipeline/build-survival.mjs` — Node 22, zero dependencies, `node --check` OK.
  Two modes: keyed Coingecko Pro (megafilter sampling, windows applied
  client-side from `pool_created_at`) and keyless GeckoTerminal (new_pools +
  top-pools + per-DEX listings). Launchpad mapping table in code (20 DEX ids +
  "Other / non-launchpad DEX"). Raw responses snapshotted to
  `data/raw/<run-id>/` (gitignored). Output → `site/data/survival.json`.
- First run attempt hit HTTP 429s (pacing sat exactly at the ~30/min public
  cap; new_pools stopped at page 5, top_pools page 1 dropped). Run killed and
  pipeline hardened: default keyless pacing 2600 ms, 429 backoff 20s×attempt
  (Retry-After honoured, 5 retries), failed listing pages are skipped rather
  than aborting the listing. `.env.example` + `.gitignore` written.

## Stage 3 — Sample data — DONE (2026-12-02, run 4: 04:19–04:58 UTC)
- `site/data/survival.json` generated end-to-end from live API responses
  (generated_at 2026-12-02T04:58:51Z, mode geckoterminal-public keyless).
  1,227 pools scanned; 211 tokens resolved, **0 unresolved**; 287 raw
  response snapshots (2.9 MB) under `data/raw/2026-12-02T04-19-10-872Z/`.
- Cohort sizes: **new n=200** (575 more sampled but capped out, disclosed in
  the JSON), **day7 n=10**, **day30 n=1**.
- Headline numbers (alive = best pool reserve ≥ $10k):
  - New cohort (last 24h): **6.0%** ≥ $10k (12/200), 65% ≥ $1k, median
    best-pool liquidity **$1,647**. Pump.fun alone: n=107, 0% ≥ $10k
    (bonding-curve pools sit below the threshold pre-graduation);
    Pump.fun AMM/PumpSwap (graduated): n=19, 31.6% ≥ $10k.
  - 7-day cohort: **10%** ≥ $10k (1/10), 100% ≥ $1k, median $1,604 —
    small n, and the 100%-≥$1k figure shows the disclosed survivorship tilt
    of activity-sorted keyless listings.
  - 30-day cohort: n=1 (one Moonshot token, best reserve $5,683 → not alive
    at $10k). Anecdote-grade only; n is printed on the page.
- JSON validated with jq + a Node structural check (all dashboard fields
  present, alive counts monotonic 1k ≥ 10k ≥ 50k, alive ≤ n).
- Second run attempt exposed a real bug: GeckoTerminal sends
  `Retry-After: 0` on some 429s, so backoff collapsed to 0s and pages were
  dropped. Fixed: backoff is now max(Retry-After if >0, 20s×attempt, 15s
  floor). Third run (started 2026-12-02 04:00 UTC) completed all listings
  (1,407 pools scanned) but sampled cohorts were lopsided —
  **new: 934, day7: 12, day30: 1** — because the keyless listings are
  activity-sorted and the SPEC cohort windows are ±12h: older pools almost
  never surface in them. During token resolution the shared egress IP's
  rate window saturated (nearly every call needed one 20s backoff), and the
  run was stopped before finishing. Pipeline adjusted (definitions unchanged):
  resolution order is now scarcest-cohort-first (day30 → day7 → new), the
  abundant new cohort is capped per run (`NEW_COHORT_CAP=200`, counted and
  disclosed in the output JSON), small-DEX listing depth trimmed to 3 pages,
  keyless pacing raised to 4000 ms. The thin keyless 7d/30d samples are an
  honest property of the keyless listings — full cohort enumeration is what
  the pending Analyst megafilter path does.
## Stage 4 — Dashboard — DONE + VERIFIED (2026-12-02)
- `site/index.html` — single self-contained page (no CDN, no build step):
  headline cards, hand-rolled SVG bar chart (7d vs 30d survival by launchpad),
  cohort comparison table, per-launchpad detail tables at $1k/$10k/$50k,
  methodology + launchpad mapping + sampling limits rendered from the JSON,
  Coingecko attribution. Renders entirely from `site/data/survival.json`.
- Verified locally: served `site/` with a static server —
  `GET /index.html` → HTTP 200 (12,120 bytes), `GET /data/survival.json` →
  HTTP 200 (6,289 bytes); the JSON passed a structural check for every field
  the page's JS reads. (No screenshot capture in this environment — the two
  README screenshot placeholders, `site/screenshot-headline.png` and
  `site/screenshot-chart.png`, still need capturing at submission time.)

## Stage 5 — README + repo hygiene — DONE (2026-12-02)
- `README.md` (setup, "How Coingecko API is used", "How Solana is used",
  methodology + mapping table, sampling limits, regeneration commands),
  `.env.example` (no real key anywhere in the repo), `.gitignore`
  (`.env`, `data/raw/`, logs).

## Still pending (outside this build)
- **Analyst key** → re-run keyed: `COINGECKO_API_KEY=... node pipeline/build-survival.mjs`
  for unbiased megafilter cohorts (the keyless 7d/30d n of 10/1 becomes a
  full enumeration). The keyed path is implemented but has never run.
- Submission packaging (parent agent's call): GitHub repo, deployment,
  screenshots, ≤3-min demo video, Superteam submission. Deadline
  2026-12-15 23:59 UTC.

## Addendum — 2026-12-02 (post-build fix, keyed run)

- The first keyed run was aborted: the megafilter query used `network=solana`,
  which the API ignores (the filter is `networks=`, plural), so it sampled
  cross-chain pools. Fixed in commit d978394: `networks=solana`,
  `sort=pool_created_at_desc`, and one pool-age band per cohort
  (`pool_created_hour_min/max` around day 1 / 7 / 30), windows re-checked
  client-side from `pool_created_at`.
- Keyed re-run (2026-12-02T05:08:41Z, via a localhost credential proxy so the
  API key never enters env/files): cohorts new n=188, day7 n=148, day30 n=199.
  Headline: 9.6% of new launches hold >= $10k within 24h; 7-day survival 2.7%
  (Pump.fun 0.8%, n=130); 30-day survival 11.6% (older-band samples skew
  toward pools still indexed — see the sampling notes rendered in the
  dashboard and in survival.json).
- README screenshots captured from this keyed snapshot
  (site/screenshot-headline.png, site/screenshot-chart.png).
