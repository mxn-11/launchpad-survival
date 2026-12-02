# Launchpad Survival — Analytics track spec

**Track:** Superteam Earn / Coingecko "Long Tail: Analytics, Data & Media"
**One-liner:** Of every token launched on Solana launchpads, how many still have real liquidity after 7 and 30 days? A live, reproducible survival dashboard by launchpad.

## Insight (the story judges should take away)
Most launched tokens die fast. We quantify it per launchpad: survival rate at day 7 / day 30, median remaining liquidity, and how the newest cohort compares with older ones — all computed from Coingecko onchain data, with the method and sample sizes on the page.

## Definitions (fixed, published on the dashboard + README)
- **Cohort:** pools created in a time window (e.g. the 24h of D-7 for the "7-day" cohort, D-30 for "30-day", D-1 for "new").
- **Launchpad:** identified from the pool's DEX/program (e.g. Pump.fun AMM, LetsBonk/Raydium LaunchLab, Moonshot) — mapping table lives in code + README; unidentified pools go to "Other".
- **Alive:** the token's best pool currently holds reserve ≥ **$10,000** (threshold shown on page; also compute $1k and $50k variants in the data file).
- **Survival rate:** alive / cohort size, per launchpad, with n printed next to every number.

## Data (Coingecko API, network `solana`) — verify each endpoint live during build
- Onchain megafilter sorted/filtered by pool creation time for cohort sampling (Analyst-plan endpoint; if unavailable, fall back to newest-pools pages + creation timestamps).
- Pools by token / token pools for current best-pool liquidity.
- Pool OHLCV where needed for context charts.
- Pipeline snapshots raw responses to `data/raw/` (gitignored if large) and emits `data/survival.json` with: generated_at, cohort windows, per-launchpad rows {launchpad, cohort, n, alive_1k, alive_10k, alive_50k, median_liquidity_usd}.

## Form (per track FAQ: submit the tool, static site is fine)
- `pipeline/` — Node 22 zero-dep script: `COINGECKO_API_KEY` in env → fetches cohorts → writes `site/data/survival.json`. Rerunnable; a scheduled re-run refreshes the dashboard.
- `site/` — static dashboard (no build step): headline survival numbers, per-launchpad table + bar chart (hand-rolled SVG/canvas, no CDN deps), cohort comparison, methodology section, Coingecko attribution, snapshot timestamp.
- Sample output committed so judges see it without a key; README explains how to regenerate with their own key.

## Honesty rules
- Every figure carries its n and the snapshot time; sampling limits (e.g. megafilter page caps) are stated, not hidden.
- No fabricated history: cohorts are built from creation-time filters at fetch time, and the method says so.

## Deliverables for submission
- Live dashboard URL, public GitHub repo, README (setup, "How Coingecko API is used", "How Solana is used", methodology, screenshots), demo video ≤3 min walking the insight.
