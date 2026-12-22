import { NextResponse } from "next/server";
import { getSettings } from "@/lib/localDb.js";
import {
  getSemanticCacheStats, clearSemanticCache, listSemanticCacheEntries, deleteSemanticCacheEntry,
  storeSemanticCache, buildCacheKey,
} from "@/lib/db/repos/semanticCacheRepo.js";
import { getUsageStats, getCacheCostSaved } from "@/lib/db/repos/usageRepo.js";
import { extractApiKey } from "@/sse/services/auth.js";

/**
 * GET /api/cache — semantic cache stats + recent entries
 * POST /api/cache — store one entry manually (dashboard admin only)
 * DELETE /api/cache — clear all entries
 * DELETE /api/cache?keyHash=... — delete one entry
 */
export async function GET(request) {
  try {
    const url = new URL(request.url);
    const limit = url.searchParams.get("limit");
    const [stats, entries, usage, cacheSavings] = await Promise.all([
      getSemanticCacheStats(await getSettings()),
      listSemanticCacheEntries(limit ? Number(limit) : 50),
      getUsageStats("all").catch(() => null),
      getCacheCostSaved().catch(() => null),
    ]);
    // Upstream provider prompt-cache hit rate from recorded token usage.
    // prompt_tokens is cache-inclusive, so cached/prompt is the hit share.
    // Cost saved prices the cached tokens per model at current rates:
    //   cachedTokens × (input − cached)/1M + cacheCreationTokens × creation/1M
    const promptCache = usage
      ? {
          promptTokens: usage.totalPromptTokens || 0,
          cachedTokens: usage.totalCachedTokens || 0,
          requests: usage.totalRequests || 0,
          hitRate: usage.totalPromptTokens ? (usage.totalCachedTokens || 0) / usage.totalPromptTokens : 0,
          costSaved: cacheSavings?.costSaved ?? 0,
          costSavedByModel: (cacheSavings?.models || []).map((m) => ({
            provider: m.provider,
            model: m.model,
            requests: m.requests,
            promptTokens: m.promptTokens,
            cachedTokens: m.cachedTokens,
            cost: m.cost,
            costSaved: m.costSaved,
            priced: m.priced,
            pricing: m.pricing,
          })),
        }
      : null;
    return NextResponse.json({ stats, entries, promptCache });
  } catch (error) {
    console.error("Error fetching cache stats:", error);
    return NextResponse.json({ error: "Failed to fetch cache stats" }, { status: 500 });
  }
}

export async function DELETE(request) {
  try {
    const url = new URL(request.url);
    const keyHash = url.searchParams.get("keyHash");
    if (keyHash) {
      const ok = await deleteSemanticCacheEntry(keyHash);
      return NextResponse.json({ deleted: ok ? 1 : 0 });
    }
    const deleted = await clearSemanticCache();
    return NextResponse.json({ deleted });
  } catch (error) {
    console.error("Error clearing cache:", error);
    return NextResponse.json({ error: "Failed to clear cache" }, { status: 500 });
  }
}

export async function POST(request) {
  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const requestBody = body?.requestBody;
  const responseBody = body?.responseBody;
  if (!requestBody || typeof requestBody !== "object" || Array.isArray(requestBody)) {
    return NextResponse.json(
      { error: "requestBody (object) is required — the exact chat request body to seed" },
      { status: 400 }
    );
  }
  if (typeof responseBody !== "string" || responseBody.length === 0) {
    return NextResponse.json(
      { error: "responseBody (non-empty string) is required — the raw response payload to replay" },
      { status: 400 }
    );
  }

  const settings = await getSettings();
  if (settings.semanticCacheEnabled !== true) {
    return NextResponse.json(
      { error: "Semantic cache is disabled (enable it in Token Saver first)" },
      { status: 400 }
    );
  }

  // Owner must be the string lookup uses. Lookup owner is
  // `keyAccess.apiKeyId || apiKey || "local"`, and keyAccess is null for an
  // ordinary (unrestricted, within-limits) key — so the effective owner is
  // the RAW API key string, not its record id. Mirror that exactly here;
  // body ownerId still overrides for pre-seeding (e.g. restricted-key ids).
  let ownerId = typeof body.ownerId === "string" && body.ownerId ? body.ownerId : null;
  if (!ownerId) {
    ownerId = extractApiKey(request) || "local";
  }
  const sessionId = typeof body.sessionId === "string" && body.sessionId ? body.sessionId : null;
  const streaming = body.streaming === true;
  const statusCode = Number(body.statusCode) || 200;
  const contentType = typeof body.contentType === "string" && body.contentType
    ? body.contentType
    : (streaming ? "text/event-stream; charset=utf-8" : "application/json");
  const model = typeof body.model === "string" && body.model ? body.model : (requestBody.model || null);
  const provider = typeof body.provider === "string" && body.provider ? body.provider : null;

  const ok = await storeSemanticCache({
    ownerId, sessionId, requestBody, model, provider,
    statusCode, contentType, responseBody, settings, streaming,
  }).catch(() => false);
  if (!ok) {
    return NextResponse.json(
      { error: "Entry rejected (oversized, non-2xx, or storage failed)" },
      { status: 400 }
    );
  }

  // Echo the key so the caller can verify lookup will hit with the same body.
  const keyHash = buildCacheKey(ownerId, sessionId, requestBody, {
    streaming,
    ignoreSession: settings.semanticCacheIgnoreSession === true,
    normalizeVolatile: settings.semanticCacheNormalizeVolatile !== false,
    deepNormalize: settings.semanticCacheKeyDeepNormalize === true,
    pruneDefaults: settings.semanticCacheKeyDefaultPrune === true,
  });
  return NextResponse.json({ success: true, keyHash, ownerId, sessionId, streaming, model });
}
