// Read side of the model catalog synced from models.dev.
//
// The file is the source of truth; the only thing held in memory is a parsed
// copy dropped as soon as the file's mtime changes. getCapabilitiesForModel is
// synchronous and runs per request, so the hot path is one stat (~1us) and the
// parse (~0.1ms on a ~18KB file) only reruns after a sync.

import fs from "node:fs";
import path from "node:path";
import { DATA_DIR } from "@/lib/dataDir.js";

export const CATALOG_FILE = path.join(DATA_DIR, "model-catalog.json");
// Trimmed upstream catalog, read by the add-models skill (not by the router).
export const CATALOG_RAW_FILE = path.join(DATA_DIR, "model-catalog-raw.json");

// Older versions are rebuilt even when the upstream ETag is unchanged; v3 also
// carries the per-provider list prices read by pricingRepo.
export const CATALOG_VERSION = 3;

const EMPTY = { models: {}, providers: {}, prices: {} };
let cache = EMPTY;
let cachedMtime = -1;

// "zai-org/GLM-4.6V:free" -> "glm-4.6v"
function baseId(model) {
  if (!model) return "";
  const withoutVendor = model.includes("/") ? model.split("/").pop() : model;
  return withoutVendor.toLowerCase().split(":")[0];
}

function load() {
  let mtime;
  try {
    mtime = fs.statSync(CATALOG_FILE).mtimeMs;
  } catch {
    cache = EMPTY;
    cachedMtime = -1;
    return cache;
  }
  if (mtime === cachedMtime) return cache;

  cachedMtime = mtime;
  try {
    const parsed = JSON.parse(fs.readFileSync(CATALOG_FILE, "utf8"));
    cache = { models: parsed?.models || {}, providers: parsed?.providers || {}, prices: parsed?.prices || {} };
  } catch {
    cache = EMPTY;
  }
  return cache;
}

// Modalities are recorded per gateway upstream, and gateways disagree about the
// same weights — some do not proxy images at all — so the key is provider +
// model, in the local provider id space, exactly like the limits below. Keying
// by model id alone made short ids collide across vendors: "auto", "free" and
// "efficient" are router modes in one catalog and model names in another, and a
// request to the router mode inherited a stranger's vision.
export function getCatalogModalities(provider, model) {
  if (!provider) return null;
  return load().models[`${provider}:${baseId(model)}`] || null;
}

// Context and output limits are a property of the gateway too: each one
// truncates differently, so these stay keyed by provider + model.
export function getCatalogLimits(provider, model) {
  const byProvider = provider && load().providers[provider];
  if (!byProvider) return null;
  return byProvider[model] || byProvider[baseId(model)] || null;
}

// List price published upstream for this provider + model, in the same shape as
// MODEL_PRICING. Server only (pricingRepo); null when the catalog has none.
//
// Provider-qualified prices win. A user-added custom upstream (an
// `openai-compatible-*` node, or any provider the synced catalog does not
// know) has no provider entry of its own, so it falls back to the model-wide
// list price for the same model id — "muse-ember-1-1" resolves to the
// "meta:muse-ember-1.1" row instead of silently costing $0.
function looseModelId(model) {
  if (!model) return "";
  let s = String(model).toLowerCase();
  if (s.includes("/")) s = s.split("/").pop();
  s = s.split(":")[0];
  return s.replace(/_/g, "-").replace(/\.(?=\d)/g, "-");
}

let priceIndex = { source: null, byProviderLoose: null, byModel: null };

function getPriceIndex(prices) {
  if (priceIndex.source === prices) return priceIndex;
  const byProviderLoose = new Map();
  const byModel = new Map();
  for (const [key, price] of Object.entries(prices || {})) {
    if (!price || typeof price !== "object") continue;
    const sep = key.indexOf(":");
    if (sep <= 0) continue;
    const provider = key.slice(0, sep);
    const model = looseModelId(key.slice(sep + 1));
    if (!model) continue;
    byProviderLoose.set(`${provider}:${model}`, price);
    let bucket = byModel.get(model);
    if (!bucket) byModel.set(model, (bucket = []));
    bucket.push(price);
  }
  priceIndex = { source: prices, byProviderLoose, byModel };
  return priceIndex;
}

function priceTuple(p) {
  const n = (v) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  return [n(p.input), n(p.output), n(p.cached), n(p.reasoning)].map(v => v.toFixed(6)).join("|");
}

// Among gateway rows for the same model, the most common rate tuple is the
// vendor list price (outliers are resellers). Ties take the cheapest input.
function modalPrice(candidates) {
  const counts = new Map();
  for (const price of candidates) {
    const key = priceTuple(price);
    let entry = counts.get(key);
    if (!entry) counts.set(key, (entry = { price, count: 0 }));
    entry.count++;
  }
  let best = null;
  for (const entry of counts.values()) {
    if (!best || entry.count > best.count) { best = entry; continue; }
    if (entry.count === best.count) {
      const a = entry.price, b = best.price;
      if ((a.input ?? Infinity) < (b.input ?? Infinity) ||
          (a.input === b.input && (a.output ?? Infinity) < (b.output ?? Infinity))) {
        best = entry;
      }
    }
  }
  return best?.price || null;
}

export function getCatalogPricing(provider, model) {
  if (!model) return null;
  const { prices, providers } = load();
  const loose = looseModelId(model);
  if (provider && prices && typeof prices === "object") {
    const exact = prices[`${provider}:${baseId(model)}`];
    if (exact) return exact;
    const index = getPriceIndex(prices);
    const byProvider = index.byProviderLoose.get(`${provider}:${loose}`);
    if (byProvider) return byProvider;
    // Cross-provider fallback only for upstreams the catalog cannot speak for.
    const knownProvider = !!(providers && providers[provider]);
    const customProvider = String(provider).startsWith("openai-compatible");
    if ((!knownProvider || customProvider) && loose) {
      const bucket = index.byModel.get(loose);
      if (bucket?.length) return modalPrice(bucket);
    }
  }
  return null;
}

// Force a re-read on the next lookup (called right after a sync writes the file).
export function invalidateCatalog() {
  cachedMtime = -1;
}

// Hand the reader to capabilities.js. That module is bundled into the browser
// too, so it cannot import this file directly — the server pushes it in.
export async function installCatalogSource() {
  const { setCatalogSource, setCloudPriceSource } = await import("./capabilities.js");
  setCatalogSource({ getModalities: getCatalogModalities, getLimits: getCatalogLimits });

  // CloudPrice boot snapshot: same mtime-style read, but from the DB table.
  // Loaded lazily per call site via dynamic import to stay off the sync path
  // setup; getLimits is synchronous once installed.
  try {
    const { getCloudPriceSnapshot, lookupCloudPriceModel } = await import("@/lib/db/repos/cloudPriceRepo.js");
    let cached = null;
    let cachedAt = 0;
    let inflight = null;
    const refresh = () => {
      if (inflight) return inflight;
      inflight = getCloudPriceSnapshot()
        .then((snap) => { cached = snap; cachedAt = Date.now(); })
        .catch(() => {})
        .finally(() => { inflight = null; });
      return inflight;
    };
    setCloudPriceSource({
      getLimits: (_provider, model) => {
        if (!model) return null;
        if (!cached || Date.now() - cachedAt > 30000) refresh(); // stale served meanwhile
        return lookupCloudPriceModel(cached, model);
      },
    });
    // Warm the cache asynchronously; subsequent calls see the snapshot.
    refresh();
  } catch {
    // CloudPrice source optional; catalog + tables remain authoritative.
  }
}
