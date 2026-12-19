import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: vi.fn(),
}));

import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";

// Kenari native provider + Quota Tracker (balance + subscription windows).
// getKenariUsage reads via proxyAwareFetch (undici, not global fetch); stub it.

const BALANCE_OK = {
  object: "account.balance",
  balance_micro_idr: 1891725000,
  reserved_micro_idr: 0,
  available_micro_idr: 1891725000,
  currency: "IDR",
};
const QUOTA_OK = {
  alert_pct: 80,
  coupon: null,
  plan: {
    name: "Indie",
    windows: {
      week: { budget_rp: 75000, used_rp: 14166, remaining_rp: 60834, used_frac: 0.1889, resets_at: "2026-12-22T14:08:08Z" },
      month: { budget_rp: 300000, used_rp: 14166, remaining_rp: 285834, used_frac: 0.0472, resets_at: "2027-01-14T14:08:08Z" },
    },
  },
};

function jsonResponse(status, body) {
  return new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => { vi.mocked(proxyAwareFetch).mockReset(); });

describe("kenari registry", () => {
  it("registers as apikey provider with kn alias, usage flags, multi-transport", async () => {
    const { default: REGISTRY } = await import("../../open-sse/providers/registry/index.js");
    const k = REGISTRY.find((r) => r.id === "kenari");
    expect(k).toBeTruthy();
    expect(k.category).toBe("apikey");
    expect(k.alias).toBe("kenari");
    expect(k.aliases).toContain("kn");
    expect(k.features).toMatchObject({ usage: true, usageApikey: true });
    expect(k.transport.baseUrl).toBe("https://kenari.id/v1/chat/completions");
    expect(k.transport.usage.url).toContain("/account/balance");
    expect(k.transport.usage.quotaUrl).toContain("/account/quota");
    expect(k.passthroughModels).toBe(true);
    expect(k.modelsFetcher).toMatchObject({ url: "https://kenari.id/v1/models", type: "kenari" });

    const formats = (k.transports || []).map((t) => t.format);
    expect(formats).toEqual(expect.arrayContaining(["openai", "claude", "openai-responses"]));

    const ids = k.models.map((m) => m.id);
    expect(ids).toContain("muse-ember-1-1");
    expect(ids).toContain("glm-4-7-flash:free");
    expect(ids.length).toBeGreaterThan(50);
    // T09: media ids are seeded but kind-tagged, so the llm lane excludes them.
    const byId = Object.fromEntries(k.models.map((m) => [m.id, m]));
    expect(byId["gpt-image-2"]).toMatchObject({ kind: "image" });
    expect(byId["whisper-large-v3-turbo"]).toMatchObject({ kind: "stt" });
    expect(byId["gemini-3-8-flash-lite-tts"]).toMatchObject({ kind: "tts" });
    expect(byId["text-embedding-3-large"]).toMatchObject({ kind: "embedding" });
    expect(byId["muse-video"]).toMatchObject({ kind: "video" });
    expect(byId["clairic:free"]).toMatchObject({ kind: "systemone", payloadShape: "fields" });
    expect(k.serviceKinds).toEqual(expect.arrayContaining(["llm", "embedding", "image", "tts", "stt", "video", "systemone", "webSearch", "webFetch"]));
    expect(k.searchConfig?.baseUrl).toBe("https://kenari.id/v1/web/search");
    expect(k.fetchConfig?.baseUrl).toBe("https://kenari.id/v1/web/fetch");
  });

  it("alias kn resolves to kenari in model parsing", async () => {
    const { parseModel } = await import("../../open-sse/services/model.js");
    expect(parseModel("kn/muse-ember-1-1")).toMatchObject({ provider: "kenari", model: "muse-ember-1-1" });
    expect(parseModel("kenari/muse-ember-1-1")).toMatchObject({ provider: "kenari", model: "muse-ember-1-1" });
  });

  it("surfaces in USAGE_SUPPORTED_PROVIDERS / USAGE_APIKEY_PROVIDERS", async () => {
    const { USAGE_SUPPORTED_PROVIDERS, USAGE_APIKEY_PROVIDERS, AI_PROVIDERS } = await import("../../src/shared/constants/providers.js");
    expect(USAGE_SUPPORTED_PROVIDERS).toContain("kenari");
    expect(USAGE_APIKEY_PROVIDERS).toContain("kenari");
    expect(AI_PROVIDERS.kenari?.name).toBe("Kenari");
  });
});

describe("kenari suggested-models filter", () => {
  it("keeps only chat-capable models, preserves context_length", async () => {
    const { FILTERS } = await import("../../src/app/api/providers/suggested-models/filters.js");
    const out = FILTERS.kenari([
      { id: "claude-sonnet-5", name: "Claude Sonnet 5", protocols: ["openai-chat", "anthropic-messages"], context_length: 1000000 },
      { id: "gpt-image-2", name: "GPT Image 2", protocols: [] },
      { id: "muse-ember-1-1", name: "Muse Ember 1.1", protocols: ["openai-chat"], context_length: 1048576 },
      { bad: true },
    ]);
    expect(out.map((m) => m.id)).toEqual(["claude-sonnet-5", "muse-ember-1-1"]);
    expect(out[1].contextLength).toBe(1048576);
  });
});

describe("getKenariUsage", () => {
  it("normalizes balance µIDR→Rp and plan windows from used_frac", async () => {
    vi.mocked(proxyAwareFetch).mockImplementation(async (url) => {
      if (String(url).includes("/account/balance")) return jsonResponse(200, BALANCE_OK);
      if (String(url).includes("/account/quota")) return jsonResponse(200, QUOTA_OK);
      throw new Error(`unexpected url ${url}`);
    });
    const { getKenariUsage } = await import("../../open-sse/services/usage/kenari.js");
    const usage = await getKenariUsage("kn-test", null);

    expect(usage.plan).toBe("Kenari (Indie)");
    expect(usage.quotas["Balance (IDR)"]).toMatchObject({
      total: 1891.725, isCreditBalance: true, currency: "IDR",
    });
    expect(usage.quotas["Plan (7d)"]).toMatchObject({
      used: 14166, total: 75000, remainingPercentage: 81, unit: "IDR",
    });
    expect(usage.quotas["Plan (7d)"].resetAt).toBe("2026-12-22T14:08:08.000Z");
    expect(usage.quotas["Plan (30d)"]).toMatchObject({ remainingPercentage: 95 });
    // Plan detail for the Quota Tracker header: name + expiry (month window reset).
    expect(usage.planName).toBe("Indie");
    expect(usage.planExpiresAt).toBe("2027-01-14T14:08:08.000Z");
    expect(usage.alertPct).toBe(80);
  });

  it("401 → auth message; 403 shared/restricted → friendly message", async () => {
    const { getKenariUsage } = await import("../../open-sse/services/usage/kenari.js");

    vi.mocked(proxyAwareFetch).mockResolvedValue(jsonResponse(401, "invalid api key"));
    expect((await getKenariUsage("kn-bad", null)).message).toMatch(/authentication failed/i);

    vi.mocked(proxyAwareFetch).mockResolvedValue(jsonResponse(403, JSON.stringify({ error: { code: "restricted_key_not_allowed" } })));
    expect((await getKenariUsage("kn-restricted", null)).message).toMatch(/unrestricted key/i);
  });

  it("quota failure does not sink the balance row", async () => {
    vi.mocked(proxyAwareFetch).mockImplementation(async (url) =>
      String(url).includes("/account/balance")
        ? jsonResponse(200, BALANCE_OK)
        : jsonResponse(500, "internal_error"));
    const { getKenariUsage } = await import("../../open-sse/services/usage/kenari.js");
    const usage = await getKenariUsage("kn-test", null);
    expect(usage.quotas["Balance (IDR)"]).toBeTruthy();
    expect(usage.quotas["Plan (7d)"]).toBeUndefined();
    expect(usage.planName).toBeNull();
    expect(usage.planExpiresAt).toBeNull();
  });

  it("no key → guidance message, no fetch", async () => {
    vi.mocked(proxyAwareFetch).mockRejectedValue(new Error("must not fetch"));
    const { getKenariUsage } = await import("../../open-sse/services/usage/kenari.js");
    expect((await getKenariUsage("", null)).message).toMatch(/not available/i);
    expect((await getKenariUsage(null, null)).message).toMatch(/not available/i);
  });
});

describe("kenari parseQuotaData (Quota Tracker UI)", () => {
  it("maps balance + windows + coupon; empty stays empty", async () => {
    const { parseQuotaData } = await import("../../src/app/(dashboard)/dashboard/usage/components/ProviderLimits/utils.js");
    const rows = parseQuotaData("kenari", {
      plan: "Kenari (Indie)",
      quotas: {
        "Balance (IDR)": { used: 0, total: 1891.725, remainingPercentage: 100, resetAt: null, unlimited: false, isCreditBalance: true, currency: "IDR" },
        "Plan (7d)": { used: 14166, total: 75000, remainingPercentage: 81, resetAt: "2026-12-22T14:08:08.000Z", unlimited: false, unit: "IDR" },
        "Coupon (Promo)": { used: 5000, total: 25000, remainingPercentage: 100, resetAt: "2027-01-01T00:00:00.000Z", unlimited: false, isCreditBalance: true, currency: "IDR", recurring: false },
      },
    });
    const byName = Object.fromEntries(rows.map((r) => [r.name, r]));
    expect(byName["Balance (IDR)"]).toMatchObject({ isCreditBalance: true, currency: "IDR" });
    expect(byName["Plan (7d)"]).toMatchObject({ used: 14166, total: 75000, remainingPercentage: 81, unit: "IDR" });
    expect(byName["Coupon (Promo)"]).toMatchObject({ recurring: false });

    expect(parseQuotaData("kenari", { plan: "Kenari", message: "x" })).toEqual([]);
  });
});

describe("kenari plan date formatting (Quota Tracker header)", () => {
  it("formats ISO expiry as day month year; null for missing/invalid", async () => {
    const { formatPlanDate } = await import("../../src/app/(dashboard)/dashboard/usage/components/ProviderLimits/utils.js");
    expect(formatPlanDate("2027-01-14T14:08:08.000Z")).toBe("14 Jan 2027");
    expect(formatPlanDate(null)).toBeNull();
    expect(formatPlanDate("not-a-date")).toBeNull();
  });
});

describe("kenari provider logo", () => {
  it("ships public/providers/kenari.png (128x128)", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const file = path.join(import.meta.dirname, "../../public/providers/kenari.png");
    expect(fs.existsSync(file)).toBe(true);
    const buf = fs.readFileSync(file);
    expect(buf.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    expect(buf.readUInt32BE(16)).toBe(128);
    expect(buf.readUInt32BE(20)).toBe(128);
    const { getProviderIconSrc } = await import("../../src/shared/utils/providerIcon.js");
    expect(getProviderIconSrc("kenari")).toBe("/providers/kenari.png");
    expect(getProviderIconSrc("kn")).toBe("/providers/kn.png");
  });
});
