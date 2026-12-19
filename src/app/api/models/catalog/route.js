import { NextResponse } from "next/server";
import { PROVIDER_ID_TO_ALIAS, getModelsByProviderId } from "@/shared/constants/models";
import { AI_PROVIDERS, FREE_PROVIDERS, getProviderAlias } from "@/shared/constants/providers";
import { getProviderConnections } from "@/lib/db/repos/connectionsRepo.js";
import { getCustomModels, getModelAliases } from "@/lib/db/repos/aliasRepo.js";
import { getDisabledModels } from "@/lib/db/repos/disabledModelsRepo.js";
import { getPricingForModel } from "@/lib/db/repos/pricingRepo.js";
import { resolveCommandCodeModels } from "open-sse/services/commandcodeModels.js";
import { resolveZedModels } from "open-sse/shared/zedAuth.js";
import { resolveCursorModels } from "open-sse/services/cursorModels.js";
import { resolveClinepassModels, resolveClineModels } from "open-sse/services/clinepassModels.js";

// Live-catalog providers (mirrors LIVE_CATALOG_PROVIDERS in selectableModels.js
// and LIVE_MODEL_RESOLVERS in /api/v1/models). Their real catalog comes from
// the upstream API, not the static table — e.g. CommandCode exposes
// meta/muse-ember-1.1 live but only a small static subset in PROVIDER_MODELS.
// When a live resolver returns models, they replace the static base list;
// `enabledModels` still wins (same rule as buildModelsList). Any failure
// falls back to the static list so Model List never regresses.
const LIVE_CATALOG_RESOLVERS = {
  commandcode: async () => {
    const result = await resolveCommandCodeModels();
    if (!result?.models?.length) return null;
    return result.models.map(({ id, name }) => ({ id, name }));
  },
  zed: async (conn) => {
    const result = await resolveZedModels({
      accessToken: conn.accessToken,
      providerSpecificData: conn.providerSpecificData || {},
    });
    if (!result?.models?.length) return null;
    return result.models.filter((m) => !m.isDisabled).map((m) => ({ id: m.id, name: m.name }));
  },
  cursor: async (conn) => {
    const result = await resolveCursorModels({
      accessToken: conn.accessToken,
      providerSpecificData: conn.providerSpecificData || {},
    }, { log: console });
    return result?.models?.length ? result.models.map((m) => ({ id: m.id, name: m.name })) : null;
  },
  clinepass: async (conn) => {
    const result = await resolveClinepassModels({
      accessToken: conn.accessToken,
      apiKey: conn.apiKey,
    });
    return result?.models?.length ? result.models.map((m) => ({ id: m.id, name: m.name })) : null;
  },
  cline: async (conn) => {
    const result = await resolveClineModels({
      accessToken: conn.accessToken,
      apiKey: conn.apiKey,
    });
    return result?.models?.length ? result.models.map((m) => ({ id: m.id, name: m.name })) : null;
  },
};

export const dynamic = "force-dynamic";

// GET /api/models/catalog — models from REGISTERED providers only:
// providers with an active connection (isActive !== false) plus noAuth free
// providers, mirroring buildModelsList in /api/v1/models. Grouped by bare
// model id; one row can carry several provider badges. Live-catalog providers
// (commandcode/cursor/zed/cline/clinepass) resolve their upstream catalog and
// replace the static base list unless enabledModels pins a subset. Public
// price per 1M tokens from the shared pricing resolver (user pricing → static
// table → models.dev sync → CloudPrice snapshot), resolved once per distinct
// model.
export async function GET() {
  try {
    const connections = (await getProviderConnections().catch(() => []))
      .filter((c) => c?.isActive !== false);

    const activeByProvider = new Map();
    for (const conn of connections) {
      if (conn?.provider && !activeByProvider.has(conn.provider)) {
        activeByProvider.set(conn.provider, conn);
      }
    }
    for (const [id, provider] of Object.entries(FREE_PROVIDERS || {})) {
      if (provider?.noAuth && !provider?.hidden && !activeByProvider.has(id)) {
        activeByProvider.set(id, { id: "noauth", provider: id, isActive: true });
      }
    }

    const [customModels, modelAliases, disabledByAlias] = await Promise.all([
      getCustomModels().catch(() => []),
      getModelAliases().catch(() => ({})),
      getDisabledModels().catch(() => ({})),
    ]);
    const isDisabled = (alias, modelId) =>
      Array.isArray(disabledByAlias[alias]) && disabledByAlias[alias].includes(modelId);
    const stripPrefix = (modelId, ...prefixes) => {
      for (const p of prefixes) {
        if (p && modelId.startsWith(`${p}/`)) return modelId.slice(p.length + 1);
      }
      return modelId;
    };

    const byModel = new Map();
    const addModel = (providerId, badgeAlias, bareId, name) => {
      const modelId = String(bareId || "").trim();
      if (!modelId) return;
      if (!byModel.has(modelId)) {
        byModel.set(modelId, { model: modelId, name: name || modelId, providers: [], pairs: [] });
      }
      const row = byModel.get(modelId);
      if (!row.providers.includes(badgeAlias)) row.providers.push(badgeAlias);
      if (!row.pairs.some((p) => p.providerId === providerId && p.alias === badgeAlias)) {
        row.pairs.push({ providerId, alias: badgeAlias });
      }
      if ((!row.name || row.name === modelId) && name && name !== modelId) row.name = name;
    };

    for (const [providerId, conn] of activeByProvider.entries()) {
      if (AI_PROVIDERS[providerId]?.hidden) continue;
      const staticAlias = PROVIDER_ID_TO_ALIAS[providerId] || providerId;
      const outputAlias = (
        conn?.providerSpecificData?.prefix
        || getProviderAlias(providerId)
        || staticAlias
      ).trim();
      const staticModels = getModelsByProviderId(providerId);
      const staticNameById = new Map(
        staticModels.filter((m) => m?.id).map((m) => [m.id, m.name]),
      );

      const enabledModels = conn?.providerSpecificData?.enabledModels;
      const hasExplicit = Array.isArray(enabledModels) && enabledModels.length > 0;

      // Live catalog (CommandCode/Cursor/Zed/…) replaces the static base list
      // unless the user pinned enabledModels. Kept in an entries map so live
      // names survive addModel's "prefer a real name" rule below.
      const liveResolver = LIVE_CATALOG_RESOLVERS[providerId];
      let liveEntries = null;
      if (liveResolver && !hasExplicit) {
        try {
          const live = await liveResolver(conn);
          if (live?.length) {
            liveEntries = live
              .filter((m) => m?.id)
              .map((m) => ({ id: stripPrefix(String(m.id).trim(), outputAlias, staticAlias, providerId), name: m.name }));
          }
        } catch (err) {
          console.log(`Catalog live fetch failed for ${providerId}: ${err?.message || err}`);
        }
      }
      const liveNameById = new Map((liveEntries || []).map((m) => [m.id, m.name]));

      const baseIds = hasExplicit
        ? [...new Set(
            enabledModels
              .filter((id) => typeof id === "string" && id.trim() !== "")
              .map((id) => stripPrefix(id, outputAlias, staticAlias, providerId)),
          )]
        : liveEntries
          ? liveEntries.map((m) => m.id)
          : staticModels.map((m) => m.id).filter(Boolean);

      const customForProvider = customModels
        .filter((m) => m?.id
          && (m.kind || m.type || "llm") === "llm"
          && (m.providerAlias === staticAlias || m.providerAlias === outputAlias || m.providerAlias === providerId))
        .map((m) => ({ id: String(m.id).trim(), name: m.name }));
      const customNameById = new Map(customForProvider.map((m) => [m.id, m.name]));

      const aliasIds = Object.values(modelAliases || {})
        .filter((full) => typeof full === "string" && full.includes("/"))
        .map((full) => {
          const slash = full.indexOf("/");
          const prefix = full.slice(0, slash);
          return prefix === outputAlias || prefix === staticAlias || prefix === providerId
            ? full.slice(slash + 1)
            : null;
        })
        .filter(Boolean);

      for (const modelId of new Set([...baseIds, ...customForProvider.map((m) => m.id), ...aliasIds])) {
        if (!modelId) continue;
        if (isDisabled(outputAlias, modelId) || isDisabled(staticAlias, modelId) || isDisabled(providerId, modelId)) continue;
        addModel(providerId, outputAlias, modelId, customNameById.get(modelId) || liveNameById.get(modelId) || staticNameById.get(modelId));
      }
    }

    const rows = [...byModel.values()];
    const pricingByModel = new Map();
    await Promise.all(rows.map(async (row) => {
      for (const { providerId, alias } of row.pairs) {
        let pricing = await getPricingForModel(providerId, row.model).catch(() => null);
        if (!pricing && alias !== providerId) {
          pricing = await getPricingForModel(alias, row.model).catch(() => null);
        }
        if (pricing) { pricingByModel.set(row.model, pricing); break; }
      }
    }));

    const models = rows
      .map((r) => {
        const pricing = pricingByModel.get(r.model);
        return {
          model: r.model,
          name: r.name,
          providers: r.providers,
          pricing: pricing
            ? {
                input: pricing.input ?? null,
                output: pricing.output ?? null,
                cached: pricing.cached ?? null,
                cacheCreation: pricing.cache_creation ?? pricing.cacheCreation ?? null,
              }
            : null,
        };
      })
      .sort((a, b) => a.model.localeCompare(b.model));

    return NextResponse.json({ models, providerCount: activeByProvider.size });
  } catch (error) {
    console.log("Error fetching model catalog:", error);
    return NextResponse.json({ error: "Failed to fetch model catalog" }, { status: 500 });
  }
}
