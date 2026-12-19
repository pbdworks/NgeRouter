import { getSettings } from "@/lib/localDb.js";
import { saveCloudPriceSnapshot, cloudPriceBaseId } from "@/lib/db/repos/cloudPriceRepo.js";

// CloudPrice boot-only snapshot.
//
// Two bulk requests cover everything (no per-model pricing loop — the free
// tier allows ~20 requests per window and the per-model endpoint is useless
// for a 1-second boot):
//   1) GET /api/v1/models?page_size=1000 (+ next_token)
//        -> context_window, max_output_tokens, modalities, ids[]
//   2) GET /api/v1/litellm_model_prices.json (~5 MB)
//        -> one LiteLLM-compatible map with per-token prices for every model:
//           input_cost_per_token / output_cost_per_token /
//           cache_read_input_token_cost / cache_creation_input_token_cost,
//           plus max_input_tokens / max_output_tokens.
//
// Runs ONCE per process boot (from initializeApp), never polled. Fail-open:
// a partial snapshot still lands in the DB, and the static tables + synced
// catalog remain authoritative ahead of it.

const BASE = "https://ai.cloudprice.net/api/v1";
const LIST_PAGE_SIZE = 1000; // OpenAPI maximum — 3991 models fit in 4 pages
const MAX_LIST_PAGES = 10;
const RETRY_DELAYS_MS = [5000, 15000, 30000];

let started = false;
let refreshing = null;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchJsonOnce(url, timeoutMs = 30000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: { Accept: "application/json", "User-Agent": "9router-cloudprice-boot/1.0" },
    });
    if (res.status === 429) {
      const retryAfter = Number(res.headers.get("retry-after"));
      const err = new Error("HTTP 429 rate limited");
      err.retryAfterMs = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : null;
      throw err;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJsonRetry(url, { timeoutMs = 30000, retries = 3 } = {}) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fetchJsonOnce(url, timeoutMs);
    } catch (e) {
      lastError = e;
      if (attempt === retries) break;
      const wait = e.retryAfterMs || RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length - 1)];
      await sleep(wait);
    }
  }
  throw lastError;
}

function normalizeEntry(m) {
  const cw = Number(m?.context_window);
  const mo = Number(m?.max_output_tokens);
  return {
    contextWindow: Number.isFinite(cw) && cw > 0 ? cw : null,
    maxOutput: Number.isFinite(mo) && mo > 0 ? mo : null,
    modalities: m?.modalities || null,
    hasPricing: m?.has_pricing === true,
  };
}

async function fetchModelList() {
  const models = {};
  const aliasMap = {};
  let nextToken = null;
  let pages = 0;
  let scanned = 0;

  do {
    const qs = new URLSearchParams({ page_size: String(LIST_PAGE_SIZE) });
    if (nextToken) qs.set("next_token", nextToken);
    const body = await fetchJsonRetry(`${BASE}/models?${qs.toString()}`);
    const data = Array.isArray(body?.data) ? body.data : [];
    for (const m of data) {
      const base = cloudPriceBaseId(m?.id || m?.name);
      if (!base) continue;
      const entry = normalizeEntry(m);
      if (!models[base]) models[base] = entry;
      for (const alias of m?.ids || []) {
        const ab = cloudPriceBaseId(alias);
        if (!ab) continue;
        aliasMap[ab] = base;
        if (!models[ab]) models[ab] = entry;
      }
    }
    scanned += data.length;
    const hasNext = body?.pagination?.has_next !== false;
    nextToken = hasNext ? (body?.pagination?.next_token || null) : null;
    pages++;
  } while (nextToken && pages < MAX_LIST_PAGES);

  return { models, aliasMap, scanned };
}

function perMillion(value) {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n * 1e6 : null;
}

/**
 * Pure snapshot builder (exported for tests).
 * Converts the raw models list + LiteLLM price map into the stored snapshot:
 *   models:  { [normalizedId]: { contextWindow, maxOutput, modalities?, hasPricing? } }
 *   pricing: { [normalizedId]: { input, output, cached, reasoning, cache_creation } }  // $/1M
 */
export function buildCloudPriceSnapshot({
  models = {},
  aliasMap = {},
  litellm = null,
  fetchedAt = new Date().toISOString(),
  scanned = 0,
  listOk = false,
  pricesOk = false,
} = {}) {
  const nextModels = { ...models };
  const buckets = new Map();
  let litellmRows = 0;

  if (litellm && typeof litellm === "object") {
    for (const [key, row] of Object.entries(litellm)) {
      if (key.startsWith("_") || !row || typeof row !== "object") continue;
      // Token-priced chat rows only; image/audio/embedding cost fields are per
      // request/second and do not translate to $/1M tokens.
      if (row.mode && row.mode !== "chat") continue;
      const input = perMillion(row.input_cost_per_token);
      const output = perMillion(row.output_cost_per_token);
      if (input == null && output == null) continue;

      const price = {
        input: input ?? 0,
        output: output ?? 0,
        cached: perMillion(row.cache_read_input_token_cost) ?? 0,
        reasoning: perMillion(row.reasoning_cost_per_token) ?? (output ?? 0),
        cache_creation: perMillion(row.cache_creation_input_token_cost) ?? (input ?? 0),
      };

      const bases = new Set([cloudPriceBaseId(key), cloudPriceBaseId(row.cloudprice_model_id)]);
      for (const base of bases) {
        if (!base) continue;
        let bucket = buckets.get(base);
        if (!bucket) buckets.set(base, (bucket = new Map()));
        const tk = [price.input, price.output, price.cached].map((v) => v.toFixed(6)).join("|");
        let entry = bucket.get(tk);
        if (!entry) bucket.set(tk, (entry = { price, count: 0 }));
        entry.count++;
      }

      const limitKey = cloudPriceBaseId(key);
      if (limitKey) {
        const cw = Number(row.max_input_tokens) > 0 ? Number(row.max_input_tokens) : null;
        const mo = Number(row.max_output_tokens) > 0
          ? Number(row.max_output_tokens)
          : (Number(row.max_tokens) > 0 ? Number(row.max_tokens) : null);
        if (cw || mo) {
          const existing = nextModels[limitKey];
          if (!existing) {
            nextModels[limitKey] = { contextWindow: cw, maxOutput: mo, modalities: null, hasPricing: true };
          } else if (!existing.contextWindow || !existing.maxOutput) {
            nextModels[limitKey] = {
              ...existing,
              contextWindow: existing.contextWindow || cw,
              maxOutput: existing.maxOutput || mo,
            };
          }
        }
      }
      litellmRows++;
    }
  }

  // Modal tuple per model: the vendor list price appears on every first-party
  // key; reseller gateways are the outliers. Ties take the cheapest input.
  const pricing = {};
  for (const [base, bucket] of buckets) {
    let best = null;
    for (const entry of bucket.values()) {
      if (!best || entry.count > best.count) { best = entry; continue; }
      if (entry.count === best.count) {
        const a = entry.price, b = best.price;
        if (a.input < b.input || (a.input === b.input && a.output < b.output)) best = entry;
      }
    }
    if (best) pricing[base] = best.price;
  }

  // Expand prices across the models-list alias table in both directions.
  for (const [alias, canonical] of Object.entries(aliasMap || {})) {
    if (alias === canonical) continue;
    if (pricing[canonical] && !pricing[alias]) pricing[alias] = pricing[canonical];
    else if (pricing[alias] && !pricing[canonical]) pricing[canonical] = pricing[alias];
  }

  return {
    models: nextModels,
    pricing,
    fetchedAt,
    source: "https://ai.cloudprice.net/api/v1 (models + litellm_model_prices.json)",
    modelCount: Object.keys(nextModels).length,
    pricedCount: Object.keys(pricing).length,
    listEntries: scanned,
    litellmRows,
    listOk,
    pricesOk,
  };
}

export async function fetchCloudPriceSnapshot() {
  const settings = await getSettings().catch(() => ({}));
  if (settings?.cloudPriceEnabled === false) return null;

  let list = { models: {}, aliasMap: {}, scanned: 0 };
  let listOk = false;
  let listError = null;
  try {
    list = await fetchModelList();
    listOk = true;
  } catch (e) {
    listError = e;
  }

  let litellm = null;
  let pricesOk = false;
  let priceError = null;
  try {
    litellm = await fetchJsonRetry(`${BASE}/litellm_model_prices.json`, { timeoutMs: 90000 });
    pricesOk = true;
  } catch (e) {
    priceError = e;
  }

  if (!listOk && !pricesOk) {
    console.log(`[CloudPrice] boot fetch failed (non-fatal): ${listError?.message || "?"} / ${priceError?.message || "?"}`);
    return null;
  }

  const snapshot = buildCloudPriceSnapshot({
    models: list.models,
    aliasMap: list.aliasMap,
    litellm,
    scanned: list.scanned,
    listOk,
    pricesOk,
  });
  await saveCloudPriceSnapshot(snapshot);
  return snapshot;
}

export function startCloudPriceBootFetch() {
  if (started) return;
  started = true;
  fetchCloudPriceSnapshot()
    .then((snap) => {
      if (!snap) return;
      console.log(`[CloudPrice] boot snapshot saved: ${snap.modelCount} models/aliases, ${snap.pricedCount} priced`);
    })
    .catch((e) => console.log("[CloudPrice] boot fetch failed (non-fatal):", e.message));
}

// Manual refresh from the dashboard (POST /api/cloudprice). Coalesces bursts
// into one fetch — CloudPrice free tier is ~20 requests per window.
export function refreshCloudPriceSnapshot() {
  if (refreshing) return refreshing;
  refreshing = fetchCloudPriceSnapshot()
    .then((snap) => {
      if (snap) {
        console.log(`[CloudPrice] manual refresh saved: ${snap.modelCount} models/aliases, ${snap.pricedCount} priced`);
      }
      return snap;
    })
    .finally(() => { refreshing = null; });
  return refreshing;
}
