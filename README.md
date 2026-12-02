# Launchpad Survival

**Of every token launched on Solana launchpads, how many still have real liquidity after 7 and 30 days?**

A live, reproducible survival dashboard by launchpad, computed from Coingecko
onchain data. Most launched tokens die fast — this project quantifies it:
survival rate at day 7 / day 30, median remaining liquidity, and how the newest
cohort compares, with the method and sample sizes printed next to every number.

Built for the Superteam Earn / Coingecko "Long Tail" hackathon
(Analytics, Data & Media track).

![Dashboard headline](site/Launchpad%20headline.png)
![Survival by launchpad](site/Launchpad%20chart.png)
<!-- Screenshots: serve site/ (see below) and capture the headline cards and the chart section. -->

## Quick start

Requirements: Node 22+. No dependencies, no build step.

```bash
# 1. (Optional but recommended) get a Coingecko API key — see "Regenerating the data".
#    Without a key the pipeline uses the keyless GeckoTerminal public API.

# 2. Generate the data (writes site/data/survival.json)
node pipeline/build-survival.mjs

# 3. Serve the dashboard
node -e "require('http').createServer((q,s)=>{const f=require('fs'),p=require('path');const fp=p.join('site',q.url==='/'?'index.html':q.url);f.readFile(fp,(e,d)=>{if(e){s.writeHead(404);s.end()}else{s.writeHead(200,{'Content-Type':fp.endsWith('.json')?'application/json':'text/html'});s.end(d)}})}).listen(8080)"
# open http://localhost:8080
```

A sample `site/data/survival.json`, generated from real API responses, is
committed so the dashboard works out of the box.

## How Coingecko API is used

All data comes from Coingecko's onchain API (network `solana`):

- **Cohort sampling (keyed, Analyst plan):** `GET /onchain/pools/megafilter?network=solana`
  paginated; cohort windows are applied from each pool's `pool_created_at`.
  The megafilter is the unbiased way to enumerate pools by creation time.
- **Cohort sampling (keyless fallback):** the same Coingecko onchain data via
  the GeckoTerminal public API — `new_pools` for the newest launches, plus
  top-pool and per-DEX pool listings filtered by `pool_created_at` for the
  7-day / 30-day windows.
- **Current liquidity:** `GET /onchain/networks/solana/tokens/{token}/pools`
  per sampled token; the token's *best* pool is the one with the highest
  `reserve_in_usd`.
- Raw responses are snapshotted to `data/raw/<run-id>/` on every run
  (gitignored) so every figure can be traced back to an API response.

Config is via environment (see `.env.example`): `COINGECKO_API_KEY`,
`COINGECKO_API_BASE` (default `https://pro-api.coingecko.com/api/v3`, key sent
as the `x-cg-pro-api-key` header), plus pacing and page-cap knobs. **Never
commit a key.**

## How Solana is used

Solana is the dataset, not just a logo: every pool, token and DEX/program in
this project is a Solana onchain entity. Cohorts are Solana launchpad launches
(Pump.fun, Raydium LaunchLab, LetsBonk, Moonshot, Meteora DBC and more),
identified by the Solana program/DEX that created the pool, and liquidity is
the live reserve of Solana DEX pools as indexed by Coingecko's onchain API
(network id `solana`).

## Methodology

- **Cohort:** unique base tokens whose pool was created in a launch window —
  the last 24h ("new"), target day −7 ±12h ("7-day"), target day −30 ±12h
  ("30-day"). A token is counted once, under the launchpad of its
  launch-window pool.
- **Alive:** the token's current best pool holds reserve ≥ threshold.
  Primary threshold **$10,000**; $1,000 and $50,000 variants are computed and
  shown alongside.
- **Survival rate:** alive / n, per launchpad, with n printed everywhere.
- **Launchpad mapping** (DEX/program id → launchpad) lives in
  `pipeline/build-survival.mjs` (`LAUNCHPAD_BY_DEX`): `pump-fun` → Pump.fun,
  `pumpswap` → Pump.fun AMM (PumpSwap), `raydium-launchlab` → Raydium
  LaunchLab, `letsbonk-fun` → LetsBonk (Bonk.fun), `moonshot` → Moonshot,
  `moonit` → Moonit, `meteora-dbc` → Meteora DBC, plus Boop.fun, Bags,
  daos.fun, Heaven, Wavebreak, Token Mill, Printr, Clanker, Virtuals, Zora,
  Stonk.fun, Meme.fun, Kickstart. Anything else is "Other / non-launchpad DEX".

### Sampling limits (also rendered on the dashboard from the data file)

- Listings are paginated (max 10 pages × 20 pools). On Solana, `new_pools`
  pages 1–10 cover only ~5–6 minutes of pool creations, so the "new" cohort
  is a ~200-pool sample of the most recent launches, not every launch in 24h.
- In keyless mode the 7d/30d cohorts come from activity-sorted listings, so
  pools that died completely may be missing — older-cohort survival is biased
  upward. The keyed megafilter path removes this bias; the committed sample
  states which mode produced it in its `source` field.
- Best-pool resolution reads page 1 (20 pools) of each token's pool list.
- No history is fabricated: cohorts are built from creation-time filters at
  fetch time, and the snapshot time (`generated_at`) is printed on the page.

## Regenerating the data

```bash
# Keyless (works now, slower, sampling limits above apply)
node pipeline/build-survival.mjs

# Keyed (Analyst plan — unbiased megafilter cohorts)
COINGECKO_API_KEY=your_key node pipeline/build-survival.mjs
```

Re-running refreshes the dashboard in place. Useful knobs: `NEW_PAGES`,
`TOP_PAGES`, `DEX_PAGES`, `MEGAFILTER_PAGES`, `MAX_TOKEN_LOOKUPS`,
`WINDOW_PAD_HOURS`, `OUT_PATH`.

## Layout

```
pipeline/build-survival.mjs   the whole pipeline (Node 22, zero deps)
site/index.html               the dashboard (static, no build step)
site/data/survival.json       generated data (sample committed)
data/raw/                     raw API snapshots per run (gitignored)
PROGRESS.md                   build log: what was verified live, what is pending
SPEC.md                       the project spec this repo implements
```

## Attribution

Data powered by [Coingecko](https://www.coingecko.com) onchain data.
Not financial advice.
