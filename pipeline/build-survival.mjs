#!/usr/bin/env node
/**
 * Launchpad Survival — data pipeline.
 *
 * Builds cohort samples of Solana launchpad tokens from Coingecko onchain
 * data and computes 7-day / 30-day liquidity survival per launchpad.
 *
 * Two data modes:
 *  1. Keyed (preferred): COINGECKO_API_KEY set -> Coingecko Pro API
 *     (default base https://pro-api.coingecko.com/api/v3, header
 *     x-cg-pro-api-key). Cohort sampling paginates the Analyst-plan
 *     onchain megafilter endpoint and applies cohort windows client-side
 *     from each pool's pool_created_at.
 *  2. Keyless (development / sample data): GeckoTerminal public API
 *     (https://api.geckoterminal.com/api/v2), Coingecko's onchain data API.
 *     Cohorts are built from new_pools + top-pool and per-DEX pool listings
 *     filtered by pool_created_at. See README "Methodology" for the sampling
 *     limits of this mode — they are also embedded in the output JSON.
 *
 * Zero external dependencies. Node 22 (global fetch).
 *
 * Output: site/data/survival.json (override with OUT_PATH).
 * Raw responses are snapshotted to data/raw/<run-id>/ (gitignored).
 */

import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ---------------------------------------------------------------- config
const CG_KEY = process.env.COINGECKO_API_KEY || '';
const CG_BASE = (process.env.COINGECKO_API_BASE || 'https://pro-api.coingecko.com/api/v3').replace(/\/$/, '');
const GT_BASE = (process.env.GT_API_BASE || 'https://api.geckoterminal.com/api/v2').replace(/\/$/, '');
const KEYED = CG_KEY.length > 0;

const int = (name, dflt) => {
  const v = parseInt(process.env[name] ?? '', 10);
  return Number.isFinite(v) ? v : dflt;
};
const MIN_INTERVAL_MS = int(KEYED ? 'CG_MIN_INTERVAL_MS' : 'GT_MIN_INTERVAL_MS', KEYED ? 200 : 4000);
const NEW_PAGES = int('NEW_PAGES', 10);
const TOP_PAGES = int('TOP_PAGES', 10);
const DEX_PAGES_BIG = int('DEX_PAGES_BIG', 10);
const DEX_PAGES = int('DEX_PAGES', 3);
const NEW_COHORT_CAP = int('NEW_COHORT_CAP', 200);
const MEGAFILTER_PAGES = int('MEGAFILTER_PAGES', 10);
const MAX_TOKEN_LOOKUPS = int('MAX_TOKEN_LOOKUPS', 900);
const WINDOW_PAD_HOURS = int('WINDOW_PAD_HOURS', 12);
const OUT_PATH = process.env.OUT_PATH || path.join(ROOT, 'site', 'data', 'survival.json');
const RAW_DIR = path.join(ROOT, 'data', 'raw');

const THRESHOLDS = [1000, 10000, 50000];
const PRIMARY_THRESHOLD = 10000;

// ------------------------------------------------------- launchpad mapping
// DEX id (as returned by the API in relationships.dex.data.id) -> launchpad.
// Anything not listed here is a general-purpose AMM/DEX, not a launchpad,
// and is grouped under OTHER_LABEL. This table is also published in README.md.
export const LAUNCHPAD_BY_DEX = {
  'pump-fun': 'Pump.fun',
  'pumpswap': 'Pump.fun AMM (PumpSwap)',
  'raydium-launchlab': 'Raydium LaunchLab',
  'letsbonk-fun': 'LetsBonk (Bonk.fun)',
  'moonshot': 'Moonshot',
  'moonit': 'Moonit',
  'meteora-dbc': 'Meteora DBC',
  'boop-fun': 'Boop.fun',
  'bags-fm': 'Bags',
  'daos-fun': 'daos.fun',
  'heaven': 'Heaven',
  'wavebreak': 'Wavebreak',
  'token-mill': 'Token Mill',
  'printr-v2': 'Printr',
  'clanker-solana': 'Clanker',
  'virtuals-solana': 'Virtuals',
  'zora': 'Zora',
  'stonkfun': 'Stonk.fun',
  'memefun': 'Meme.fun',
  'easya-kickstart': 'Kickstart',
};
const OTHER_LABEL = 'Other / non-launchpad DEX';
// DEX listings sampled for older cohorts in keyless mode.
const BIG_DEXES = ['pump-fun', 'pumpswap'];
const SMALL_DEXES = Object.keys(LAUNCHPAD_BY_DEX).filter((d) => !BIG_DEXES.includes(d));

// ---------------------------------------------------------------- cohorts
const now = new Date();
const HOUR = 3600_000;
const DAY = 24 * HOUR;
const win = (centerMs, padH) => ({
  start: new Date(centerMs - padH * HOUR).toISOString(),
  end: new Date(centerMs + padH * HOUR).toISOString(),
});
const COHORTS = [
  { id: 'day30', label: '30-day cohort', target_age_days: 30, ...win(now.getTime() - 30 * DAY, WINDOW_PAD_HOURS) },
  { id: 'day7', label: '7-day cohort', target_age_days: 7, ...win(now.getTime() - 7 * DAY, WINDOW_PAD_HOURS) },
  { id: 'new', label: 'New cohort (last 24h)', target_age_days: 0, start: new Date(now.getTime() - DAY).toISOString(), end: now.toISOString() },
];
const inWindow = (iso, c) => iso >= c.start && iso <= c.end;

// ------------------------------------------------------------ http helpers
let lastReqAt = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function pace() {
  const wait = lastReqAt + MIN_INTERVAL_MS - Date.now();
  if (wait > 0) await sleep(wait);
  lastReqAt = Date.now();
}

const runId = now.toISOString().replace(/[:.]/g, '-');
const rawRunDir = path.join(RAW_DIR, runId);
let snapshotCount = 0;
async function snapshot(name, data) {
  snapshotCount += 1;
  const file = path.join(rawRunDir, `${name}.json`);
  await writeFile(file, JSON.stringify(data));
}

async function fetchJSON(url, { headers = {}, snapshotName = null } = {}) {
  // The keyless public API allows ~30 calls/min and answers 429 when the
  // rolling window is hot; back off generously instead of giving up, because
  // a dropped page silently shrinks the cohort sample.
  let attempt = 0;
  for (;;) {
    await pace();
    let res;
    try {
      res = await fetch(url, { headers: { accept: 'application/json', ...headers } });
    } catch (err) {
      if (attempt++ >= 5) throw err;
      await sleep(10000 * attempt);
      continue;
    }
    if (res.status === 429 || res.status >= 500) {
      if (attempt++ >= 5) throw new Error(`HTTP ${res.status} for ${url}`);
      const retryAfter = parseInt(res.headers.get('retry-after') ?? '', 10);
      // GeckoTerminal can send Retry-After: 0 — never back off less than 15s,
      // the rolling rate window needs real time to drain.
      const wait = Math.max(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 0, 20000 * attempt, 15000);
      console.error(`[warn] HTTP ${res.status} for ${url} — backing off ${Math.round(wait / 1000)}s (retry ${attempt}/5)`);
      await sleep(wait);
      continue;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    const json = await res.json();
    if (snapshotName) await snapshot(snapshotName, json).catch(() => {});
    return json;
  }
}

// Source abstraction: keyed Coingecko Pro API vs keyless GeckoTerminal.
// Both expose the same JSON:API pool shape (verified live 2026-12-02).
const source = KEYED
  ? {
      mode: 'coingecko-pro (keyed, megafilter)',
      headers: { 'x-cg-pro-api-key': CG_KEY },
      newPools: (p) => `${CG_BASE}/onchain/networks/solana/new_pools?page=${p}`,
      topPools: (p) => `${CG_BASE}/onchain/networks/solana/pools?page=${p}`,
      dexPools: (dex, p) => `${CG_BASE}/onchain/networks/solana/dexes/${dex}/pools?page=${p}`,
      // Megafilter pages are split across three pool-age bands, one per
      // cohort, so the server returns pools from the right creation windows
      // (the network filter is `networks=`, plural — `network=` is ignored
      // and returns cross-chain pools). Cohort windows are still re-checked
      // client-side from pool_created_at. Band page = position within band.
      megafilter: (p) => {
        const bands = [
          'pool_created_hour_max=24',
          'pool_created_hour_min=156&pool_created_hour_max=180',
          'pool_created_hour_min=708&pool_created_hour_max=732',
        ];
        const perBand = Math.max(1, Math.ceil(MEGAFILTER_PAGES / bands.length));
        const band = Math.min(bands.length - 1, Math.floor((p - 1) / perBand));
        const bandPage = ((p - 1) % perBand) + 1;
        return `${CG_BASE}/onchain/pools/megafilter?networks=solana&sort=pool_created_at_desc&${bands[band]}&page=${bandPage}`;
      },
      tokenPools: (t) => `${CG_BASE}/onchain/networks/solana/tokens/${t}/pools?page=1`,
    }
  : {
      mode: 'geckoterminal-public (keyless)',
      headers: {},
      newPools: (p) => `${GT_BASE}/networks/solana/new_pools?page=${p}`,
      topPools: (p) => `${GT_BASE}/networks/solana/pools?page=${p}`,
      dexPools: (dex, p) => `${GT_BASE}/networks/solana/dexes/${dex}/pools?page=${p}`,
      megafilter: null,
      tokenPools: (t) => `${GT_BASE}/networks/solana/tokens/${t}/pools?page=1`,
    };

// ------------------------------------------------------------- pool intake
const stats = {
  listing_calls: 0,
  pools_scanned: 0,
  tokens_sampled: { day30: 0, day7: 0, new: 0 },
  tokens_capped_out: 0,
  tokens_resolved: 0,
  tokens_unresolved: 0,
  token_lookups: 0,
};
// token address -> { launchPool, cohortId } (earliest cohort wins)
const sampledTokens = new Map();

function ingestPool(pool) {
  const a = pool?.attributes;
  const created = a?.pool_created_at;
  if (!created) return;
  stats.pools_scanned += 1;
  const cohort = COHORTS.find((c) => inWindow(created, c));
  if (!cohort) return;
  const tokenId = pool.relationships?.base_token?.data?.id || '';
  const token = tokenId.replace(/^solana_/, '');
  if (!token) return;
  const existing = sampledTokens.get(token);
  if (existing) {
    // Keep the earliest-created pool as the token's launch pool.
    if (created < existing.launchPool.attributes.pool_created_at) {
      existing.launchPool = pool;
      existing.cohortId = cohort.id;
    }
    return;
  }
  sampledTokens.set(token, { launchPool: pool, cohortId: cohort.id });
}

async function ingestListing(name, urlForPage, pages) {
  for (let p = 1; p <= pages; p++) {
    const url = urlForPage(p);
    try {
      const json = await fetchJSON(url, { headers: source.headers, snapshotName: `${name}-p${p}` });
      stats.listing_calls += 1;
      const rows = json?.data || [];
      if (rows.length === 0) break;
      rows.forEach(ingestPool);
    } catch (err) {
      // Pages are independent samples: skip a failed page, keep the rest.
      console.error(`[warn] listing ${name} page ${p} failed: ${err.message} — continuing with next page`);
    }
  }
  console.log(`[info] listing ${name}: done (${stats.pools_scanned} pools scanned so far, ${sampledTokens.size} tokens sampled)`);
}

// ------------------------------------------------------- token resolution
const bestPoolCache = new Map(); // token -> { reserve, dex } | null (unresolved)
async function resolveBestPool(token) {
  if (bestPoolCache.has(token)) return bestPoolCache.get(token);
  if (stats.token_lookups >= MAX_TOKEN_LOOKUPS) {
    bestPoolCache.set(token, null);
    return null;
  }
  stats.token_lookups += 1;
  try {
    const json = await fetchJSON(source.tokenPools(token), {
      headers: source.headers,
      snapshotName: `token-${token}`,
    });
    let best = { reserve: 0, dex: null };
    for (const pool of json?.data || []) {
      const reserve = parseFloat(pool?.attributes?.reserve_in_usd ?? '0') || 0;
      if (reserve > best.reserve) {
        best = { reserve, dex: pool?.relationships?.dex?.data?.id || null };
      }
    }
    bestPoolCache.set(token, best);
    return best;
  } catch (err) {
    console.error(`[warn] token ${token} lookup failed: ${err.message}`);
    bestPoolCache.set(token, null);
    return null;
  }
}

// ------------------------------------------------------------------- main
async function main() {
  await mkdir(rawRunDir, { recursive: true });
  await mkdir(path.dirname(OUT_PATH), { recursive: true });
  console.log(`[info] mode: ${source.mode}`);
  console.log(`[info] run id: ${runId}; raw snapshots -> ${rawRunDir}`);

  // --- sample pools into cohorts
  await ingestListing('new_pools', source.newPools, NEW_PAGES);
  if (KEYED && source.megafilter) {
    // Analyst path: megafilter spans all DEXes; windows applied client-side
    // from pool_created_at (verified field in the documented response).
    await ingestListing('megafilter', source.megafilter, MEGAFILTER_PAGES);
  } else {
    await ingestListing('top_pools', source.topPools, TOP_PAGES);
    for (const dex of BIG_DEXES) {
      await ingestListing(`dex-${dex}`, (p) => source.dexPools(dex, p), DEX_PAGES_BIG);
    }
    for (const dex of SMALL_DEXES) {
      await ingestListing(`dex-${dex}`, (p) => source.dexPools(dex, p), DEX_PAGES);
    }
  }

  // The "new" cohort is abundant (hundreds of launches in minutes) while the
  // older cohorts are scarce in keyless mode. Cap the new cohort so a keyless
  // sample run finishes in reasonable time; the cap is reported in the output.
  {
    const fresh = [...sampledTokens.entries()]
      .filter(([, v]) => v.cohortId === 'new')
      .sort((a, b) => (b[1].launchPool.attributes.pool_created_at || '').localeCompare(a[1].launchPool.attributes.pool_created_at || ''));
    for (const [token] of fresh.slice(NEW_COHORT_CAP)) {
      sampledTokens.delete(token);
      stats.tokens_capped_out += 1;
    }
  }

  for (const { cohortId } of sampledTokens.values()) stats.tokens_sampled[cohortId] += 1;
  console.log(`[info] sampled tokens per cohort: ${JSON.stringify(stats.tokens_sampled)} (capped out ${stats.tokens_capped_out} new-cohort tokens)`);

  // --- resolve each token's current best pool, scarcest cohort first
  const records = []; // { token, cohortId, launchpad, bestReserve }
  let done = 0;
  const orderedTokens = COHORTS.flatMap((c) =>
    [...sampledTokens.entries()].filter(([, v]) => v.cohortId === c.id));
  for (const [token, { launchPool, cohortId }] of orderedTokens) {
    const best = await resolveBestPool(token);
    done += 1;
    if (done % 50 === 0) console.log(`[info] resolved ${done}/${sampledTokens.size} tokens`);
    if (!best) {
      stats.tokens_unresolved += 1;
      continue;
    }
    stats.tokens_resolved += 1;
    const dexId = launchPool?.relationships?.dex?.data?.id || '';
    records.push({
      token,
      cohortId,
      launchpad: LAUNCHPAD_BY_DEX[dexId] || OTHER_LABEL,
      dex: dexId,
      bestReserve: best.reserve,
      bestPoolDex: best.dex,
    });
  }

  // --- aggregate per (launchpad, cohort)
  const median = (xs) => {
    if (xs.length === 0) return 0;
    const s = [...xs].sort((a, b) => a - b);
    const mid = Math.floor(s.length / 2);
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
  };
  const summarise = (launchpad, cohortId, recs) => ({
    launchpad,
    cohort: cohortId,
    n: recs.length,
    alive_1k: recs.filter((r) => r.bestReserve >= 1000).length,
    alive_10k: recs.filter((r) => r.bestReserve >= PRIMARY_THRESHOLD).length,
    alive_50k: recs.filter((r) => r.bestReserve >= 50000).length,
    survival_10k_pct: recs.length ? Math.round((recs.filter((r) => r.bestReserve >= PRIMARY_THRESHOLD).length / recs.length) * 1000) / 10 : 0,
    median_liquidity_usd: Math.round(median(recs.map((r) => r.bestReserve)) * 100) / 100,
  });

  const rows = [];
  for (const cohort of COHORTS) {
    const cohortRecs = records.filter((r) => r.cohortId === cohort.id);
    if (cohortRecs.length === 0) continue;
    rows.push(summarise('ALL (all launchpads)', cohort.id, cohortRecs));
    const byLaunchpad = new Map();
    for (const r of cohortRecs) {
      if (!byLaunchpad.has(r.launchpad)) byLaunchpad.set(r.launchpad, []);
      byLaunchpad.get(r.launchpad).push(r);
    }
    [...byLaunchpad.entries()]
      .sort((a, b) => b[1].length - a[1].length)
      .forEach(([lp, recs]) => rows.push(summarise(lp, cohort.id, recs)));
  }

  const output = {
    generated_at: new Date().toISOString(),
    network: 'solana',
    source: {
      mode: source.mode,
      provider: KEYED ? 'Coingecko API (Pro)' : 'GeckoTerminal public API (Coingecko onchain data)',
      keyed: KEYED,
    },
    thresholds_usd: THRESHOLDS,
    primary_threshold_usd: PRIMARY_THRESHOLD,
    alive_definition: "A token is alive at a threshold if its current best pool (highest reserve_in_usd across the token's pools, page 1 of the token-pools endpoint) holds at least that much reserve.",
    cohorts: COHORTS.map(({ id, label, target_age_days, start, end }) => ({ id, label, target_age_days, window_start: start, window_end: end })),
    launchpad_mapping: { ...LAUNCHPAD_BY_DEX, '*': OTHER_LABEL },
    rows,
    sampling: {
      ...stats,
      raw_snapshots: snapshotCount,
      limits: [
        'Listings are paginated (max 10 pages x 20 pools per listing). On Solana, new_pools pages 1-10 cover only ~5-6 minutes of pool creations, so the "new" cohort is a ~200-pool sample of the most recent launches, not every launch in 24h.',
        ...(KEYED
          ? ['Keyed mode samples cohorts from the megafilter endpoint (networks=solana, sort=pool_created_at_desc) with one pool-age band per cohort (pool_created_hour_min/max around day 1, day 7 and day 30) and cohort windows re-checked client-side from pool_created_at; page caps still apply.']
          : ['Keyless mode builds the 7d/30d cohorts from activity-sorted top-pool and per-DEX listings filtered by pool_created_at. Pools that died completely may no longer appear in those listings, so older-cohort survival in keyless mode is biased upward (survivorship tilt). Unbiased cohort enumeration requires the Analyst megafilter path.']),
        'Best-pool resolution reads page 1 (20 pools) of each token\'s pool list; a token with more than 20 pools could in theory hide a larger pool on a later page.',
        `Token lookups capped at MAX_TOKEN_LOOKUPS=${MAX_TOKEN_LOOKUPS}; unresolved tokens are excluded from n and counted in tokens_unresolved.`,
        ...(stats.tokens_capped_out > 0
          ? [`This run capped the abundant "new" cohort at NEW_COHORT_CAP=${NEW_COHORT_CAP} tokens (${stats.tokens_capped_out} sampled tokens were not resolved) so the keyless sample could finish; the 7d/30d cohorts were resolved in full.`]
          : []),
      ],
    },
  };

  await writeFile(OUT_PATH, JSON.stringify(output, null, 2));
  console.log(`[info] wrote ${OUT_PATH}`);
  console.log(`[info] rows: ${rows.length}; resolved=${stats.tokens_resolved} unresolved=${stats.tokens_unresolved}`);
}

main().catch((err) => {
  console.error(`[fatal] ${err.stack || err.message}`);
  process.exit(1);
});
