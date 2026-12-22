import { createHash } from "node:crypto";
import { getAdapter } from "../driver.js";
import { getSettings } from "./settingsRepo.js";
import {
  computeRequestComponents, classifyMissDiff, componentMatchCount,
  emptyMissDiffStats, recordMissDiff, requestClassOf, textTokens, jaccard,
} from "@/lib/semanticMissDiff.js";

// Local response cache — ported from 9routerX `internal/semanticcache`.
// Default mode is exact-match: the key is a SHA-256 over ownerID + sessionID
// + canonical JSON of the whole client request (Stream forced false
// upstream), length-framed so ("ab","c") and ("a","bc") never collide, and
// hit similarity is always 1.0.
//
//
// Successful responses are stored and served in two lanes — JSON
// (non-streaming) and SSE (streaming, opt-in via the same setting). The lane
// is namespaced in the key so a stream answer never serves a non-stream
// request. A hit never bypasses API-key auth: chat.js resolves the key first
// and passes its id as ownerId, so one tenant can never read another's entry.

const DEFAULT_TTL_MINUTES = 1440;
const DEFAULT_MAX_ENTRIES = 1000;
const DEFAULT_MAX_BYTES = 64 * 1024 * 1024;
const DEFAULT_MAX_ENTRY_BYTES = 512 * 1024;

function emptyLaneStats() {
  return {
    json: { lookups: 0, hits: 0 },
    stream: { lookups: 0, hits: 0 },
    byClass: {
      stateless: { lookups: 0, hits: 0 },
      "agent-turn": { lookups: 0, hits: 0 },
      unknown: { lookups: 0, hits: 0 },
    },
  };
}

let stats = {
  lookups: 0, hits: 0, stores: 0, skippedStores: 0, evictions: 0,
  hitCostSaved: 0, hitTokensSaved: 0, hitCostPriced: 0,
  missDiff: emptyMissDiffStats(), lanes: emptyLaneStats(),
};
let statsLoaded = false;
let statsLoadPromise = null;
let statsDirty = false;
let statsFlushTimer = null;
const STATS_KV_SCOPE = "semanticCacheStats";
const STATS_KV_KEY = "current";
// ponytail: coalesced flush every 2s; getSemanticCacheStats flushes first, so
// at most ~2s of increments are lost on a hard kill. Single row in `kv`.
const STATS_FLUSH_MS = 2000;

function scheduleStatsFlush() {
  statsDirty = true;
  if (statsFlushTimer) return;
  statsFlushTimer = setTimeout(() => {
    statsFlushTimer = null;
    flushSemanticCacheStats().catch(() => {});
  }, STATS_FLUSH_MS);
  statsFlushTimer.unref?.();
}

function loadSemanticCacheStats() {
  if (statsLoaded) return Promise.resolve();
  if (!statsLoadPromise) {
    statsLoadPromise = (async () => {
      try {
        const db = await getAdapter();
        const row = db.get(`SELECT value FROM kv WHERE scope = ? AND key = ?`, [STATS_KV_SCOPE, STATS_KV_KEY]);
        if (row) {
          const saved = JSON.parse(row.value);
          for (const k of Object.keys(stats)) {
            if (k === "missDiff" || k === "lanes") {
              if (saved?.[k] && typeof saved[k] === "object") stats[k] = saved[k];
              continue;
            }
            const n = Number(saved?.[k]);
            if (Number.isFinite(n) && n > 0) stats[k] = n;
          }
        }
      } catch { /* fail-open: counters start at 0 */ }
      statsLoaded = true;
    })();
  }
  return statsLoadPromise;
}

export async function flushSemanticCacheStats() {
  if (statsFlushTimer) { clearTimeout(statsFlushTimer); statsFlushTimer = null; }
  if (!statsDirty) return true;
  await loadSemanticCacheStats();
  const snapshot = { ...stats };
  const db = await getAdapter();
  db.run(
    `INSERT INTO kv(scope, key, value) VALUES(?, ?, ?) ON CONFLICT(scope, key) DO UPDATE SET value = excluded.value`,
    [STATS_KV_SCOPE, STATS_KV_KEY, JSON.stringify(snapshot)]
  );
  statsDirty = false;
  return true;
}

function settingsCacheConfig(settings) {
  const streamTtl = Number(settings?.semanticCacheStreamTTL) || 0;
  return {
    enabled: settings?.semanticCacheEnabled === true,
    ignoreSession: settings?.semanticCacheIgnoreSession === true,
    normalizeVolatile: settings?.semanticCacheNormalizeVolatile !== false,
    missDiffEnabled: settings?.semanticCacheMissDiffEnabled !== false,
    missDiffCandidates: Math.min(Math.max(1, Number(settings?.semanticCacheMissDiffCandidates) || 50), 500),
    admission: settings?.semanticCacheAdmission === "agent-turns" ? "agent-turns" : "off",
    sharedLanes: settings?.semanticCacheSharedLanes === true,
    similarityEnabled: settings?.semanticCacheSimilarityEnabled === true,
    keyDeepNormalize: settings?.semanticCacheKeyDeepNormalize === true,
    keyDefaultPrune: settings?.semanticCacheKeyDefaultPrune === true,
    ttlMinutes: numOr(settings?.semanticCacheTTL, DEFAULT_TTL_MINUTES),
    streamTtlMinutes: streamTtl > 0 ? streamTtl : numOr(settings?.semanticCacheTTL, DEFAULT_TTL_MINUTES),
    maxEntries: numOr(settings?.semanticCacheMaxEntries, DEFAULT_MAX_ENTRIES),
    maxBytes: numOr(settings?.semanticCacheMaxBytes, DEFAULT_MAX_BYTES),
    maxEntryBytes: numOr(settings?.semanticCacheMaxEntryBytes, DEFAULT_MAX_ENTRY_BYTES),
  };
}

function laneKey(streaming) {
  return streaming ? "stream" : "json";
}

function bumpLane({ streaming = false, requestBody = null, hit = false } = {}) {
  stats.lanes = stats.lanes || emptyLaneStats();
  const lane = laneKey(streaming);
  stats.lanes[lane] = stats.lanes[lane] || { lookups: 0, hits: 0 };
  stats.lanes[lane].lookups++;
  if (hit) stats.lanes[lane].hits++;
  const cls = requestClassOf(requestBody);
  stats.lanes.byClass = stats.lanes.byClass || {};
  stats.lanes.byClass[cls] = stats.lanes.byClass[cls] || { lookups: 0, hits: 0 };
  stats.lanes.byClass[cls].lookups++;
  if (hit) stats.lanes.byClass[cls].hits++;
}

export function laneStatsSnapshot() {
  const lanes = stats.lanes || emptyLaneStats();
  const withRate = (b) => ({ lookups: b?.lookups || 0, hits: b?.hits || 0, hitRate: b?.lookups ? (b.hits || 0) / b.lookups : 0 });
  return {
    json: withRate(lanes.json),
    stream: withRate(lanes.stream),
    byClass: {
      stateless: withRate(lanes.byClass?.stateless),
      "agent-turn": withRate(lanes.byClass?.["agent-turn"]),
      unknown: withRate(lanes.byClass?.unknown),
    },
  };
}

function numOr(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function frame(parts) {
  let out = "";
  for (const p of parts) {
    const s = p == null ? "" : String(p);
    out += `${Buffer.byteLength(s)}:${s}`;
  }
  return out;
}

// Canonical JSON: stable key order so key orderings of the same request hit.
export function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
}

// Fields that never change the answer: transport flags, client metadata,
// per-message ids, and prompt-cache routing keys. Everything else (model,
// messages content, tools, temperature, history) stays in the key — dropping
// any of those would serve a wrong answer on a "hit". Applied only inside
// buildCacheKey (lookup/store), never to the body sent upstream.
const VOLATILE_TOP_LEVEL = ["stream", "metadata", "prompt_cache_key", "promptCacheKey", "cache_key"];
const VOLATILE_MESSAGE_KEYS = ["id", "name"];
const VOLATILE_METADATA_KEYS = ["threadId", "sessionId", "requestId", "traceId"];

function cleanMessage(item) {
  if (!item || typeof item !== "object" || Array.isArray(item)) return item;
  const out = { ...item };
  for (const k of VOLATILE_MESSAGE_KEYS) delete out[k];
  if (out.metadata && typeof out.metadata === "object" && !Array.isArray(out.metadata)) {
    const meta = { ...out.metadata };
    for (const mk of VOLATILE_METADATA_KEYS) delete meta[mk];
    if (Object.keys(meta).length) out.metadata = meta;
    else delete out.metadata;
  }
  return out;
}

// Deep key normalization (opt-in): removes per-call tool ids anywhere,
// drops null-valued keys, and sorts the tools array by function identity.
// These never shape the answer — ids name a call within one request, null
// means "not set", and tool order does not change semantics — but they DO
// make otherwise-identical retries miss. Applied only inside buildCacheKey.
function stripToolCallIdsDeep(value, insideToolCalls = false) {
  if (Array.isArray(value)) return value.map((v) => stripToolCallIdsDeep(v, insideToolCalls));
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (k === "tool_call_id" || k === "call_id") continue;
      if (k === "id" && insideToolCalls) continue;
      if (v === null) continue;
      out[k] = stripToolCallIdsDeep(v, k === "tool_calls");
    }
    return out;
  }
  return value;
}

function pruneNullsDeep(value) {
  if (Array.isArray(value)) return value.map(pruneNullsDeep);
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (v === null) continue;
      out[k] = pruneNullsDeep(v);
    }
    return out;
  }
  return value;
}

function sortToolsForKey(tools) {
  if (!Array.isArray(tools)) return tools;
  const keyOf = (t) => `${t?.function?.name || t?.name || ""}\n${canonicalJson(t ?? null)}`;
  return [...tools].sort((a, b) => {
    const ka = keyOf(a);
    const kb = keyOf(b);
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });
}

// Documented provider defaults that clients send inconsistently (present vs
// absent). Only pruned when the value equals the documented default, so a
// non-default value still distinguishes the key. Opt-in; keep this list to
// fields whose default is stable across OpenAI/Anthropic-compatible APIs.
const DEFAULT_PRUNED_FIELDS = {
  temperature: 1,
  top_p: 1,
  stream: false,
};

function pruneDefaultFields(body) {
  const out = { ...body };
  for (const [k, def] of Object.entries(DEFAULT_PRUNED_FIELDS)) {
    if (out[k] === def) delete out[k];
  }
  return out;
}

export function buildCacheKey(ownerId, sessionId, requestBody, { streaming = false, ignoreSession = false, normalizeVolatile = false, deepNormalize = false, pruneDefaults = false } = {}) {
  // The transport lane is not part of the answer: `stream` is stripped from
  // the canonical request and only namespaces the key when streaming.
  let canonical = requestBody;
  if (requestBody && typeof requestBody === "object" && !Array.isArray(requestBody)) {
    const { stream: _stream, ...rest } = requestBody;
    canonical = { ...rest };
    if (normalizeVolatile) {
      for (const k of VOLATILE_TOP_LEVEL) delete canonical[k];
      // Message ids only: stripVolatile-style recursion must not touch tool
      // definitions (function.name) or other nested objects.
      for (const arrKey of ["messages", "input"]) {
        if (Array.isArray(canonical[arrKey])) canonical[arrKey] = canonical[arrKey].map(cleanMessage);
      }
    }
    if (deepNormalize) {
      canonical = stripToolCallIdsDeep(canonical);
      canonical = pruneNullsDeep(canonical);
      if (Array.isArray(canonical.tools)) canonical.tools = sortToolsForKey(canonical.tools);
    }
    if (pruneDefaults) canonical = pruneDefaultFields(canonical);
  }
  const payload = frame([ownerId || "", ignoreSession ? "" : sessionId || "", canonicalJson(canonical ?? {})]);
  const base = createHash("sha256").update(payload, "utf8").digest("hex");
  return streaming ? `stream:${base}` : base;
}

function iso(ms) {
  return new Date(ms).toISOString();
}

// Token usage embedded in a cached JSON response body, if any. JSON lane
// bodies are full chat completions carrying `usage`; SSE aggregates are not
// parsed here (their usage lives in the final chunk — see chat.js capture,
// which re-derives it via extractUsageFromAggregate). Fail-open: any parse
// problem yields null and the hit simply contributes no saved-cost estimate.
export function extractUsageFromBody(text) {
  if (typeof text !== "string" || !text) return null;
  try {
    const body = JSON.parse(text);
    const u = body?.usage;
    if (!u || typeof u !== "object") return null;
    const prompt = Number(u.prompt_tokens) || 0;
    const completion = Number(u.completion_tokens) || 0;
    if (!prompt && !completion) return null;
    return {
      promptTokens: prompt,
      completionTokens: completion,
      cachedTokens: Number(u.prompt_tokens_details?.cached_tokens) || Number(u.cached_tokens) || 0,
      cacheCreationTokens: Number(u.cache_creation_input_tokens) || 0,
    };
  } catch {
    return null;
  }
}

async function pruneExpired(db, nowIso) {
  db.run(`DELETE FROM semanticCacheEntries WHERE expiresAt <= ?`, [nowIso]);
}

// LRU eviction: drop least-recently-accessed rows until both budgets hold.
async function enforceBudgets(db, cfg) {
  const row = db.get(
    `SELECT COUNT(*) AS n, COALESCE(SUM(byteSize), 0) AS bytes FROM semanticCacheEntries`
  );
  let excess = Math.max(0, (row?.n || 0) - cfg.maxEntries);
  let overBytes = (row?.bytes || 0) > cfg.maxBytes;
  if (!excess && !overBytes) return 0;

  let evicted = 0;
  const candidates = db.all(
    `SELECT keyHash, byteSize FROM semanticCacheEntries ORDER BY lastAccessedAt ASC LIMIT 500`
  );
  let bytes = row?.bytes || 0;
  for (const c of candidates) {
    if (excess <= 0 && bytes <= cfg.maxBytes) break;
    db.run(`DELETE FROM semanticCacheEntries WHERE keyHash = ?`, [c.keyHash]);
    evicted++;
    excess--;
    bytes -= c.byteSize || 0;
  }
  return evicted;
}

/**
 * Look up a cached response. Returns { statusCode, contentType, body } or null.
 * `requestBody` must be the request with stream normalized to false.
 *
 * On a hit, the cached body's embedded token usage (when the stored body is a
 * full JSON completion) is priced at the entry's model/provider and added to
 * the in-process cost-saved counters — the tokens a hit did not have to pay
 * for upstream. SSE aggregates carry no single `usage` object here; their
 * hits skip pricing (fail-open, same as unparseable bodies).
 */
export async function lookupSemanticCache({ ownerId, sessionId, requestBody, settings, streaming = false }) {
  const cfg = settingsCacheConfig(settings || (await getSettings()));
  if (!cfg.enabled) return null;
  await loadSemanticCacheStats();
  stats.lookups++;
  bumpLane({ streaming, requestBody, hit: false });
  scheduleStatsFlush();

  const keyOpts = { streaming, ignoreSession: cfg.ignoreSession, normalizeVolatile: cfg.normalizeVolatile, deepNormalize: cfg.keyDeepNormalize, pruneDefaults: cfg.keyDefaultPrune };
  const keyHash = buildCacheKey(ownerId, sessionId, requestBody, keyOpts);
  const db = await getAdapter();
  const now = Date.now();
  let row = db.get(`SELECT * FROM semanticCacheEntries WHERE keyHash = ?`, [keyHash]);
  let servedLane = laneKey(streaming);

  if (!row && cfg.sharedLanes) {
    const altHash = buildCacheKey(ownerId, sessionId, requestBody, { ...keyOpts, streaming: !streaming });
    row = db.get(`SELECT * FROM semanticCacheEntries WHERE keyHash = ?`, [altHash]);
    if (row) servedLane = laneKey(!streaming);
  }

  if (!row) {
    // Diagnostics + optional gated-similarity fallback. Diagnostics never
    // change hit behavior; similarity only serves when enabled and the
    // prefix (system/tools/params/historyHead/model) matches exactly.
    if (cfg.missDiffEnabled || cfg.similarityEnabled) {
      try {
        const current = computeRequestComponents(requestBody, {
          ownerId, sessionId, ignoreSession: cfg.ignoreSession,
          streaming, normalizeVolatile: cfg.normalizeVolatile,
        });
        const laneSet = cfg.sharedLanes ? ["json", "stream"] : [current.lane];
        const candLimit = cfg.missDiffCandidates * (cfg.sharedLanes ? 2 : 1);
        let candidates = [];
        try {
          // Indexed path first (compModel/compLastUser): closest candidates
          // for this owner without scanning the whole recent window.
          const indexed = db.all(
            `SELECT components, model, keyHash, responseBody, contentType, statusCode, expiresAt FROM semanticCacheEntries
              WHERE ownerId = ? AND components IS NOT NULL AND expiresAt > ? AND (compModel = ? OR compLastUser = ?)
              ORDER BY lastAccessedAt DESC LIMIT ?`,
            [ownerId || "", iso(now), current.model, current.lastUser, candLimit]
          );
          candidates = indexed;
          if (candidates.length < candLimit) {
            for (const c of db.all(
              `SELECT components, model, keyHash, responseBody, contentType, statusCode, expiresAt FROM semanticCacheEntries
                WHERE ownerId = ? AND components IS NOT NULL AND expiresAt > ?
                ORDER BY lastAccessedAt DESC LIMIT ?`,
              [ownerId || "", iso(now), candLimit]
            )) {
              if (candidates.length >= candLimit) break;
              if (!candidates.some((x) => x.keyHash === c.keyHash)) candidates.push(c);
            }
          }
        } catch {
          candidates = db.all(
            `SELECT components, model, keyHash, responseBody, contentType, statusCode, expiresAt FROM semanticCacheEntries
              WHERE ownerId = ? AND components IS NOT NULL AND expiresAt > ?
              ORDER BY lastAccessedAt DESC LIMIT ?`,
            [ownerId || "", iso(now), candLimit]
          );
        }
        let best = null;
        let bestScore = -1;
        for (const c of candidates) {
          let parsed;
          try { parsed = JSON.parse(c.components); } catch { continue; }
          if (!parsed || !laneSet.includes(parsed.lane)) continue;
          const score = componentMatchCount(current, parsed);
          if (score > bestScore) { bestScore = score; best = parsed; }
        }
        if (best && cfg.missDiffEnabled) {
          recordMissDiff(stats.missDiff, {
            model: requestBody?.model || null,
            classification: classifyMissDiff(current, best),
            atIso: iso(now),
          });
        } else if (!best && cfg.missDiffEnabled) {
          stats.missDiff = stats.missDiff || emptyMissDiffStats();
          stats.missDiff.analyzed = (stats.missDiff.analyzed || 0) + 1;
          stats.missDiff.noCandidate = (stats.missDiff.noCandidate || 0) + 1;
          stats.missDiff.lastAnalyzedAt = iso(now);
        }
        if (cfg.similarityEnabled && current.lastUserText) {
          const threshold = Math.min(0.99, Math.max(0.5, Number(settings?.semanticCacheSimilarityThreshold) || 0.85));
          const curTokens = textTokens(current.lastUserText);
          for (const c of candidates) {
            let parsed;
            try { parsed = JSON.parse(c.components); } catch { continue; }
            if (!parsed || !laneSet.includes(parsed.lane)) continue;
            if (parsed.system !== current.system || parsed.tools !== current.tools || parsed.params !== current.params || parsed.historyHead !== current.historyHead || parsed.model !== current.model) continue;
            if (!c.expiresAt || Date.parse(c.expiresAt) <= now) continue;
            const score = jaccard(curTokens, textTokens(parsed.lastUserText || ""));
            if (score >= threshold) {
              stats.hits++;
              bumpLane({ streaming, requestBody, hit: true });
              scheduleStatsFlush();
              db.run(`UPDATE semanticCacheEntries SET lastAccessedAt = ? WHERE keyHash = ?`, [iso(now), c.keyHash]).catch?.(() => {});
              return {
                statusCode: c.statusCode || 200,
                contentType: c.contentType || "application/json",
                body: c.responseBody,
                score,
                similarityHit: true,
                storedAsStream: parsed.lane === "stream",
                needsConversion: parsed.lane !== current.lane,
                keyHash: c.keyHash,
              };
            }
          }
        }
        scheduleStatsFlush();
      } catch { /* diagnostics/similarity fail-open */ }
    }
    return null;
  }

  if (Date.parse(row.expiresAt) <= now) {
    db.run(`DELETE FROM semanticCacheEntries WHERE keyHash = ?`, [keyHash]);
    return null;
  }
  db.run(`UPDATE semanticCacheEntries SET lastAccessedAt = ? WHERE keyHash = ?`, [iso(now), keyHash]).catch?.(() => {});
  stats.hits++;
  bumpLane({ streaming, requestBody, hit: true });
  scheduleStatsFlush();
  // Cost saved by this hit: price the avoided upstream call. Fire-and-forget
  // pricing (DB-backed, cached 5s) must never delay or break the replay.
  const usage = extractUsageFromBody(row.responseBody);
  if (usage && (usage.promptTokens || usage.completionTokens)) {
    const savedTokens = usage.promptTokens + usage.completionTokens;
    stats.hitTokensSaved += savedTokens;
    import("./pricingRepo.js").then(async ({ getPricingForModel }) => {
      const pricing = await getPricingForModel(row.provider, row.model).catch(() => null);
      if (!pricing) return;
      const { calculateCostFromTokens } = await import("open-sse/providers/pricing.js");
      const full = calculateCostFromTokens({
        prompt_tokens: usage.promptTokens,
        completion_tokens: usage.completionTokens,
        cached_tokens: usage.cachedTokens,
        cache_creation_input_tokens: usage.cacheCreationTokens,
      }, pricing);
      stats.hitCostSaved += full;
      stats.hitCostPriced++;
    }).catch(() => {});
  }
  scheduleStatsFlush();
  return {
    statusCode: row.statusCode || 200,
    contentType: row.contentType || "application/json",
    body: row.responseBody,
    score: 1.0,
    // Shared-lane exact hit: the stored entry may live in the alternate lane;
    // the handler must convert its payload to the requested lane's format.
    storedAsStream: servedLane === "stream",
    needsConversion: servedLane !== laneKey(streaming),
  };
}

/**
 * Store a successful non-streaming response. No-op when disabled, oversized,
 * or the budget is zero. Fail-open: any storage error is swallowed by callers.
 */
export async function storeSemanticCache({ ownerId, sessionId, requestBody, model, provider, statusCode, contentType, responseBody, settings, streaming = false }) {
  await loadSemanticCacheStats();
  const cfg = settingsCacheConfig(settings || (await getSettings()));
  if (!cfg.enabled) return false;
  if (!responseBody || typeof responseBody !== "string") return false;
  if (statusCode < 200 || statusCode >= 300) return false;

  const byteSize = Buffer.byteLength(responseBody, "utf8");
  if (byteSize === 0 || byteSize > cfg.maxEntryBytes) return false;

  // Admission: optionally skip likely one-shot growing agent turns (they
  // almost never repeat verbatim; storing them only churns the budget).
  if (cfg.admission === "agent-turns" && requestClassOf(requestBody) === "agent-turn") {
    stats.skippedStores = (stats.skippedStores || 0) + 1;
    scheduleStatsFlush();
    return false;
  }

  const keyHash = buildCacheKey(ownerId, sessionId, requestBody, { streaming, ignoreSession: cfg.ignoreSession, normalizeVolatile: cfg.normalizeVolatile, deepNormalize: cfg.keyDeepNormalize, pruneDefaults: cfg.keyDefaultPrune });
  const now = Date.now();
  const db = await getAdapter();
  // Per-component hashes for miss-diff diagnostics (fail-open).
  let componentsJson = null;
  let compModel = null;
  let compLastUser = null;
  try {
    const comps = computeRequestComponents(requestBody, {
      ownerId, sessionId, ignoreSession: cfg.ignoreSession,
      streaming, normalizeVolatile: cfg.normalizeVolatile,
    });
    componentsJson = JSON.stringify(comps);
    compModel = comps.model || null;
    compLastUser = comps.lastUser || null;
  } catch { /* diagnostics fail-open */ }
  db.run(
    `INSERT INTO semanticCacheEntries
       (keyHash, ownerId, sessionId, model, provider, statusCode, contentType, responseBody, byteSize, createdAt, expiresAt, lastAccessedAt, components, compModel, compLastUser)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(keyHash) DO UPDATE SET
       statusCode = excluded.statusCode, contentType = excluded.contentType,
       responseBody = excluded.responseBody, byteSize = excluded.byteSize,
       expiresAt = excluded.expiresAt, lastAccessedAt = excluded.lastAccessedAt,
       components = excluded.components, compModel = excluded.compModel, compLastUser = excluded.compLastUser`,
    [
      keyHash,
      ownerId || "",
      cfg.ignoreSession ? null : (sessionId || null),
      model || null,
      provider || null,
      statusCode || 200,
      contentType || "application/json",
      responseBody,
      byteSize,
      iso(now),
      iso(now + (streaming ? cfg.streamTtlMinutes : cfg.ttlMinutes) * 60000),
      iso(now),
      componentsJson,
      compModel,
      compLastUser,
    ]
  );
  stats.stores++;
  scheduleStatsFlush();
  await pruneExpired(db, iso(now));
  stats.evictions += await enforceBudgets(db, cfg);
  scheduleStatsFlush();
  return true;
}

export async function listSemanticCacheEntries(limit = 50) {
  const db = await getAdapter();
  await pruneExpired(db, iso(Date.now()));
  const safeLimit = Math.min(Math.max(1, Number(limit) || 50), 500);
  const rows = db.all(
    `SELECT keyHash, ownerId, sessionId, model, provider, statusCode, byteSize, createdAt, expiresAt, lastAccessedAt
       FROM semanticCacheEntries ORDER BY lastAccessedAt DESC LIMIT ?`,
    [safeLimit]
  );
  return rows.map((r) => ({
    keyHash: r.keyHash,
    ownerId: r.ownerId,
    sessionId: r.sessionId,
    model: r.model,
    provider: r.provider,
    statusCode: r.statusCode,
    byteSize: r.byteSize,
    createdAt: r.createdAt,
    expiresAt: r.expiresAt,
    lastAccessedAt: r.lastAccessedAt,
  }));
}

export async function deleteSemanticCacheEntry(keyHash) {
  if (!keyHash) return false;
  const db = await getAdapter();
  const before = db.get(`SELECT COUNT(*) AS n FROM semanticCacheEntries WHERE keyHash = ?`, [keyHash]);
  db.run(`DELETE FROM semanticCacheEntries WHERE keyHash = ?`, [keyHash]);
  return (before?.n || 0) > 0;
}

export async function clearSemanticCache() {
  const db = await getAdapter();
  const before = db.get(`SELECT COUNT(*) AS n FROM semanticCacheEntries`);
  db.run(`DELETE FROM semanticCacheEntries`);
  return before?.n || 0;
}

export function getSemanticCacheStatsSnapshot() {
  return { ...stats };
}

export async function getSemanticCacheStats(settings) {
  const cfg = settingsCacheConfig(settings || (await getSettings()));
  await loadSemanticCacheStats();
  await flushSemanticCacheStats().catch(() => {});
  const db = await getAdapter();
  await pruneExpired(db, iso(Date.now()));
  const row = db.get(
    `SELECT COUNT(*) AS entries, COALESCE(SUM(byteSize), 0) AS bytes FROM semanticCacheEntries`
  );
  return {
    enabled: cfg.enabled,
    entries: row?.entries || 0,
    bytes: row?.bytes || 0,
    maxEntries: cfg.maxEntries,
    maxBytes: cfg.maxBytes,
    maxEntryBytes: cfg.maxEntryBytes,
    ttlMinutes: cfg.ttlMinutes,
    ignoreSession: cfg.ignoreSession,
    normalizeVolatile: cfg.normalizeVolatile,
    lookups: stats.lookups,
    hits: stats.hits,
    stores: stats.stores,
    skippedStores: stats.skippedStores || 0,
    evictions: stats.evictions,
    hitRate: stats.lookups ? stats.hits / stats.lookups : 0,
    lanes: laneStatsSnapshot(),
    admission: cfg.admission,
    sharedLanes: cfg.sharedLanes,
    similarityEnabled: cfg.similarityEnabled,
    keyDeepNormalize: cfg.keyDeepNormalize,
    keyDefaultPrune: cfg.keyDefaultPrune,
    missDiffEnabled: cfg.missDiffEnabled,
    streamTtlMinutes: cfg.streamTtlMinutes,
    // Persisted in kv (scope semanticCacheStats); survives restart.
    // Prompt-cache savings live in usageRepo.getCacheCostSaved instead.
    costSaved: stats.hitCostSaved,
    tokensSaved: stats.hitTokensSaved,
    costPricedHits: stats.hitCostPriced,
    missDiff: stats.missDiff || emptyMissDiffStats(),
  };
}

// Test/reset helper: counters persisted in kv (scope semanticCacheStats).
export function resetSemanticCacheStats() {
  stats = {
    lookups: 0, hits: 0, stores: 0, skippedStores: 0, evictions: 0,
    hitCostSaved: 0, hitTokensSaved: 0, hitCostPriced: 0,
    missDiff: emptyMissDiffStats(), lanes: emptyLaneStats(),
  };
  statsDirty = false;
  if (statsFlushTimer) { clearTimeout(statsFlushTimer); statsFlushTimer = null; }
}
