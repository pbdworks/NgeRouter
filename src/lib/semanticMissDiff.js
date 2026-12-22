import { createHash } from "node:crypto";

// Miss-diff diagnostics for the exact-match semantic cache.
//
// The cache key is a hash over the whole canonical request, so a miss says
// nothing about *why* it missed. This module partitions the canonical request
// into components (identity / model / system / tools / history / params) and
// hashes each one at store time. On a miss, the current request's components
// are compared against the closest stored entry (same owner + lane), which
// turns "0.11% hit rate" into named causes: system prompt changed, history
// grew, last prompt changed, tool-call ids differ, null-vs-absent fields,
// tools merely reordered, ...
//
// Pure and fail-open by design: no DB access here, callers wrap in try/catch.
// Component hashes are computed from the SAME canonicalization buildCacheKey
// uses (volatile fields stripped when normalizeVolatile is on), so a pair of
// requests that differ only in a stripped field hashes identically here too.

const VOLATILE_TOP_LEVEL = ["stream", "metadata", "prompt_cache_key", "promptCacheKey", "cache_key"];
const VOLATILE_MESSAGE_KEYS = ["id", "name"];
const VOLATILE_METADATA_KEYS = ["threadId", "sessionId", "requestId", "traceId"];
const SYSTEM_ROLES = new Set(["system", "developer"]);

export const MISS_COMPONENTS = ["identity", "model", "system", "tools", "history", "params"];
export const MISS_SUBREASONS = [
  "toolCallIds",
  "nullVsAbsent",
  "toolsOrder",
  "historyGrew",
  "historyPrefixChanged",
  "lastUserDiffers",
];

function sha(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

// Keep in sync with canonicalJson in semanticCacheRepo.js (duplicated to
// avoid a circular import; the repo imports this module).
export function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
}

function hashOf(value) {
  return sha(canonicalJson(value ?? null));
}

function frame(parts) {
  let out = "";
  for (const p of parts) {
    const s = p == null ? "" : String(p);
    out += `${Buffer.byteLength(s)}:${s}`;
  }
  return out;
}

// Mirrors the volatile stripping inside buildCacheKey (semanticCacheRepo.js).
function stripVolatile(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return body;
  const out = { ...body };
  delete out.stream;
  for (const k of VOLATILE_TOP_LEVEL) delete out[k];
  for (const arrKey of ["messages", "input"]) {
    if (Array.isArray(out[arrKey])) out[arrKey] = out[arrKey].map(cleanMessage);
  }
  return out;
}

/** Classify a request for metrics/admission: stateless retry vs growing agent turn. */
export function requestClassOf(requestBody) {
  const body = requestBody && typeof requestBody === "object" ? requestBody : {};
  const items = Array.isArray(body.messages) ? body.messages : Array.isArray(body.input) ? body.input : null;
  if (!Array.isArray(items)) return "unknown";
  const history = items.filter((i) => !isSystemItem(i));
  if (history.length <= 2) return "stateless";
  const hasToolCall = history.some((i) => i && typeof i === "object" && (Array.isArray(i.tool_calls) || i.role === "tool"));
  return hasToolCall ? "agent-turn" : "stateless";
}

function lastUserTextOf(items) {
  const last = [...items].reverse().find((i) => i && typeof i === "object" && i.role === "user");
  if (!last) return "";
  const c = last.content;
  if (typeof c === "string") return c;
  if (Array.isArray(c)) return c.map((p) => (typeof p === "string" ? p : p?.text || "")).join(" ");
  return c == null ? "" : String(c);
}

/** Token set of a text for the gated Jaccard similarity fallback. */
export function textTokens(text) {
  const words = String(text || "").toLowerCase().match(/[a-z0-9]+/g) || [];
  const lower = String(text || "").toLowerCase();
  const chars = new Set();
  for (let i = 0; i + 2 < lower.length; i++) chars.add(lower.slice(i, i + 3));
  return new Set([...words, ...chars]);
}

export function jaccard(a, b) {
  if (!a?.size || !b?.size) return 0;
  let inter = 0;
  const [small, big] = a.size <= b.size ? [a, b] : [b, a];
  for (const t of small) if (big.has(t)) inter++;
  return inter / (a.size + b.size - inter);
}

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

function isSystemItem(item) {
  return !!item && typeof item === "object" && SYSTEM_ROLES.has(item.role);
}

// Canonical per-item hashes, in order, for prefix comparisons in classify.
function itemHashes(items) {
  return items.map((i) => hashOf(i ?? null));
}

function isPrefix(prefix, full) {
  if (prefix.length > full.length) return false;
  for (let i = 0; i < prefix.length; i++) if (prefix[i] !== full[i]) return false;
  return true;
}

// Recursively drop keys whose value is null (object fields only; array
// positions are semantic and kept). "null vs absent" is currently part of
// the cache key, so this hash tells us how often that alone causes a miss.
function pruneNulls(value) {
  if (Array.isArray(value)) return value.map(pruneNulls);
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (v === null) continue;
      out[k] = pruneNulls(v);
    }
    return out;
  }
  return value;
}

// Strip per-call ids that never shape the answer: tool_call_id / call_id
// anywhere, and `id` on objects inside a `tool_calls` array. Messages' own
// `id` is already removed by cleanMessage.
function stripToolCallIds(value, insideToolCalls = false) {
  if (Array.isArray(value)) return value.map((v) => stripToolCallIds(v, insideToolCalls));
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (k === "tool_call_id" || k === "call_id") continue;
      if (k === "id" && insideToolCalls) continue;
      out[k] = stripToolCallIds(v, k === "tool_calls");
    }
    return out;
  }
  return value;
}

function toolSortKey(tool) {
  const name = tool?.function?.name || tool?.name || "";
  return `${name}\n${canonicalJson(tool ?? null)}`;
}

// Hash of the tools array sorted by function name: equal hashes with unequal
// raw tools hashes mean the client merely reordered its tools.
function sortedToolsHash(tools) {
  if (!Array.isArray(tools)) return hashOf(tools ?? null);
  const sorted = [...tools].sort((a, b) => {
    const ka = toolSortKey(a);
    const kb = toolSortKey(b);
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });
  return hashOf(sorted);
}

/**
 * Partition a request body into per-component hashes.
 * Returns a small JSON-serializable object safe to persist on the cache entry.
 */
export function computeRequestComponents(requestBody, { ownerId = "", sessionId = null, ignoreSession = false, streaming = false, normalizeVolatile = false } = {}) {
  const canonical = normalizeVolatile
    ? stripVolatile(requestBody)
    : (requestBody && typeof requestBody === "object" && !Array.isArray(requestBody)
      ? (() => { const { stream: _s, ...rest } = requestBody; return rest; })()
      : requestBody);

  const body = canonical && typeof canonical === "object" && !Array.isArray(canonical) ? canonical : {};
  const items = Array.isArray(body.messages) ? body.messages : Array.isArray(body.input) ? body.input : [];
  const systemItems = items.filter(isSystemItem);
  const historyItems = items.filter((i) => !isSystemItem(i));

  const lastUser = [...historyItems].reverse().find((i) => i && typeof i === "object" && i.role === "user");
  const historyHead = lastUser && historyItems[historyItems.length - 1] === lastUser
    ? historyItems.slice(0, -1)
    : historyItems;

  const { model, messages: _m, input: _i, tools, ...rest } = body;
  const params = { ...rest };

  return {
    v: 1,
    lane: streaming ? "stream" : "json",
    identity: sha(frame([ownerId || "", ignoreSession ? "" : sessionId || "", streaming ? "stream" : "json"])),
    model: hashOf(model ?? null),
    system: hashOf(systemItems.length ? systemItems : (body.system ?? null)),
    tools: hashOf(tools ?? null),
    toolsSorted: sortedToolsHash(tools ?? null),
    history: hashOf(historyItems),
    historyNoToolIds: hashOf(stripToolCallIds(historyItems)),
    historyHead: hashOf(historyHead),
    historyItems: itemHashes(historyItems),
    lastUser: hashOf(lastUser ? (lastUser.content ?? null) : null),
    lastUserText: lastUserTextOf(historyItems).slice(0, 4000),
    messageCount: historyItems.length,
    params: hashOf(params),
    nullNorm: hashOf(pruneNulls(body)),
  };
}

const RANK_COMPONENTS = ["identity", "model", "system", "tools", "history", "params"];

/** How many ranked components match between two component objects. */
export function componentMatchCount(a, b) {
  if (!a || !b) return 0;
  let n = 0;
  for (const c of RANK_COMPONENTS) if (a[c] && a[c] === b[c]) n++;
  return n;
}

/**
 * Classify why `current` missed against its closest stored entry `candidate`
 * (both from computeRequestComponents). Returns the differing components and
 * any finer sub-reasons that explain the difference structurally.
 */
export function classifyMissDiff(current, candidate) {
  const differingComponents = RANK_COMPONENTS.filter((c) => !candidate || current[c] !== candidate[c]);
  const matchingComponents = RANK_COMPONENTS.filter((c) => candidate && current[c] === candidate[c]);
  const subReasons = [];

  if (candidate && current.tools !== candidate.tools && current.toolsSorted === candidate.toolsSorted) {
    subReasons.push("toolsOrder");
  }
  // History differs only because per-call tool ids differ.
  if (candidate && current.history !== candidate.history && current.historyNoToolIds === candidate.historyNoToolIds) {
    subReasons.push("toolCallIds");
  }
  // Conversation extended: the candidate's history is a strict prefix of the
  // current one (covers the usual agent loop where the newest item is the
  // assistant/tool reply to the candidate's last prompt).
  const curItems = current.historyItems || [];
  const candItems = candidate?.historyItems || [];
  const grew = candidate && curItems.length > candItems.length && isPrefix(candItems, curItems);
  if (grew) {
    subReasons.push("historyGrew");
  } else if (
    candidate &&
    current.history !== candidate.history &&
    current.historyHead === candidate.historyHead &&
    current.lastUser !== candidate.lastUser
  ) {
    // Same conversation head, new/edit last prompt.
    subReasons.push("lastUserDiffers");
  } else if (
    candidate &&
    current.history !== candidate.history &&
    !subReasons.includes("historyGrew") &&
    !subReasons.includes("toolCallIds")
  ) {
    subReasons.push("historyPrefixChanged");
  }
  // Everything differs only by null-valued fields being present/absent.
  if (candidate && differingComponents.length > 0 && current.nullNorm === candidate.nullNorm) {
    subReasons.push("nullVsAbsent");
  }

  return { differingComponents, matchingComponents, subReasons };
}

/** Empty aggregate for miss-diff counters (persisted inside cache stats kv). */
export function emptyMissDiffStats() {
  return {
    analyzed: 0,
    noCandidate: 0,
    byComponent: Object.fromEntries(MISS_COMPONENTS.map((c) => [c, 0])),
    bySubReason: Object.fromEntries(MISS_SUBREASONS.map((s) => [s, 0])),
    lastAnalyzedAt: null,
    samples: [],
  };
}

/** Fold one classified miss into an aggregate (mutates and returns it). */
export function recordMissDiff(agg, { model, classification, atIso }) {
  const target = agg && typeof agg === "object" ? agg : emptyMissDiffStats();
  target.analyzed = (target.analyzed || 0) + 1;
  target.byComponent = target.byComponent || {};
  target.bySubReason = target.bySubReason || {};
  for (const c of classification.differingComponents) {
    target.byComponent[c] = (target.byComponent[c] || 0) + 1;
  }
  for (const s of classification.subReasons) {
    target.bySubReason[s] = (target.bySubReason[s] || 0) + 1;
  }
  target.lastAnalyzedAt = atIso;
  target.samples = target.samples || [];
  target.samples.unshift({
    at: atIso,
    model: model || null,
    differingComponents: classification.differingComponents,
    subReasons: classification.subReasons,
  });
  if (target.samples.length > 20) target.samples.length = 20;
  return target;
}
