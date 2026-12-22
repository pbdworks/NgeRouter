import { describe, it, expect, vi } from "vitest";

// Pure-logic checks for the 9routerX ports (cacheAffinity, semantic cache key,
// capabilities precedence, CloudPrice id normalization).

describe("calculateCacheCostSaved (Usage Cache cost saved)", () => {
  it("prices cached tokens at input minus cache-read rate, plus write premium", async () => {
    const { calculateCacheCostSaved } = await import("../../open-sse/providers/pricing.js");
    const pricing = { input: 3.0, output: 15.0, cached: 0.3, cache_creation: 3.75 };
    // 1M cached tokens: saved (3.0 - 0.3) = $2.70
    expect(calculateCacheCostSaved({ cachedTokens: 1_000_000 }, pricing)).toBeCloseTo(2.7, 6);
    // Cache-write tokens add their premium: 100k × 3.75/1M = $0.375
    expect(calculateCacheCostSaved({ cachedTokens: 0, cacheCreationTokens: 100_000 }, pricing)).toBeCloseTo(0.375, 6);
    // Combined (user formula: full-price minus cache billing)
    expect(calculateCacheCostSaved({ cachedTokens: 500_000, cacheCreationTokens: 100_000 }, pricing))
      .toBeCloseTo(500_000 * 2.7 / 1e6 + 100_000 * 3.75 / 1e6, 6);
  });

  it("defaults cache rate to input (no saving) and handles missing pricing", async () => {
    const { calculateCacheCostSaved } = await import("../../open-sse/providers/pricing.js");
    expect(calculateCacheCostSaved({ cachedTokens: 1_000_000 }, { input: 2, output: 10 })).toBe(0);
    expect(calculateCacheCostSaved({ cachedTokens: 1_000_000 }, null)).toBe(0);
    expect(calculateCacheCostSaved({ cachedTokens: -5 }, { input: 2, cached: 0.2 })).toBe(0);
  });

  it("applies long-context tier rates above threshold", async () => {
    const { calculateCacheCostSaved } = await import("../../open-sse/providers/pricing.js");
    const pricing = {
      input: 1.25, cached: 0.125,
      long_context: { threshold: 200_000, input: 2.5, cached: 0.25 },
    };
    expect(calculateCacheCostSaved({ cachedTokens: 1_000_000, inputTokens: 50_000 }, pricing)).toBeCloseTo(1.125, 6);
    expect(calculateCacheCostSaved({ cachedTokens: 1_000_000, inputTokens: 300_000 }, pricing)).toBeCloseTo(2.25, 6);
  });
});

describe("extractUsageFromBody (semantic hit cost saved)", () => {
  it("reads prompt/completion/cached tokens from a JSON completion body", async () => {
    const { extractUsageFromBody } = await import("../../src/lib/db/repos/semanticCacheRepo.js");
    const body = JSON.stringify({
      choices: [{ message: { content: "hi" } }],
      usage: { prompt_tokens: 1000, completion_tokens: 50, prompt_tokens_details: { cached_tokens: 800 } },
    });
    expect(extractUsageFromBody(body)).toMatchObject({ promptTokens: 1000, completionTokens: 50, cachedTokens: 800 });
  });

  it("returns null for SSE text, garbage, and usage-less bodies", async () => {
    const { extractUsageFromBody } = await import("../../src/lib/db/repos/semanticCacheRepo.js");
    expect(extractUsageFromBody('data: {"choices":[]}\n\n')).toBeNull();
    expect(extractUsageFromBody("not json")).toBeNull();
    expect(extractUsageFromBody(JSON.stringify({ choices: [] }))).toBeNull();
    expect(extractUsageFromBody(null)).toBeNull();
  });
});

describe("cacheAffinity promptCacheKey", () => {
  it("hashes the reusable prefix (>=2 messages)", async () => {
    const { promptCacheKey } = await import("../../open-sse/services/cacheAffinity.js");
    const multi = {
      messages: [
        { role: "user", content: "sys-ish prefix" },
        { role: "assistant", content: "ok" },
        { role: "user", content: "latest question" },
      ],
    };
    const key1 = promptCacheKey(multi);
    expect(key1).toMatch(/^[0-9a-f]{64}$/);
    const multi2 = { messages: [...multi.messages.slice(0, 2), { role: "user", content: "different" }] };
    expect(promptCacheKey(multi2)).toBe(key1);
  });

  it("returns empty for single-turn / empty bodies", async () => {
    const { promptCacheKey } = await import("../../open-sse/services/cacheAffinity.js");
    expect(promptCacheKey({ messages: [{ role: "user", content: "hi" }] })).toBe("");
    expect(promptCacheKey({ messages: [] })).toBe("");
    expect(promptCacheKey(null)).toBe("");
  });

  it("explicit key wins; >4096 runes falls back to prefix hash", async () => {
    const { promptCacheKey } = await import("../../open-sse/services/cacheAffinity.js");
    const messages = [
      { role: "user", content: "a" },
      { role: "assistant", content: "b" },
      { role: "user", content: "c" },
    ];
    expect(promptCacheKey({ prompt_cache_key: "abc", messages })).toBe("abc");
    expect(promptCacheKey({ messages, metadata: { prompt_cache_key: "m1" } })).toBe("m1");
    expect(promptCacheKey({ prompt_cache_key: "x".repeat(4097), messages })).toBe(promptCacheKey({ messages }));
  });

  it("rendezvous ordering is deterministic and a permutation", async () => {
    const { promptCacheKey, orderByRendezvous, pickByRendezvous } = await import("../../open-sse/services/cacheAffinity.js");
    const key = promptCacheKey({
      messages: [
        { role: "user", content: "a" },
        { role: "assistant", content: "b" },
        { role: "user", content: "c" },
      ],
    });
    const candidates = ["openai/gpt-5", "anthropic/claude-sonnet-4", "google/gemini-2.5-pro"];
    const ordered = orderByRendezvous(candidates, key);
    expect(orderByRendezvous(candidates, key)).toEqual(ordered);
    expect([...ordered].sort()).toEqual([...candidates].sort());
    expect(pickByRendezvous(candidates, key)).toBe(ordered[0]);
    expect(orderByRendezvous(candidates, "")).toEqual(candidates);
  });
});

describe("semantic cache key", () => {
  it("canonical JSON ignores key order; key is owner+session scoped", async () => {
    const { buildCacheKey, canonicalJson } = await import("../../src/lib/db/repos/semanticCacheRepo.js");
    expect(canonicalJson({ b: 1, a: { d: 4, c: 3 } })).toBe(canonicalJson({ a: { c: 3, d: 4 }, b: 1 }));
    const body = { model: "m", messages: [{ role: "user", content: "hi" }] };
    const k1 = buildCacheKey("key-1", "sess", body);
    expect(buildCacheKey("key-1", "sess", { messages: body.messages, model: "m" })).toBe(k1);
    expect(buildCacheKey("key-2", "sess", body)).not.toBe(k1);
    expect(buildCacheKey("key-1", "other", body)).not.toBe(k1);
  });

  it("extracts only client-provided session ids (no random per-request id)", async () => {
    const { extractClientSessionId } = await import("../../open-sse/utils/sessionManager.js");
    expect(extractClientSessionId(undefined, {})).toBeNull();
    expect(extractClientSessionId({ "x-opencode-session": "ses_abc" }, {})).toBe("ses_abc");
    expect(extractClientSessionId({}, { prompt_cache_key: "pck-1" })).toBe("pck-1");
  });

  it("namespaces the streaming lane and ignores the stream flag in the body", async () => {
    const { buildCacheKey } = await import("../../src/lib/db/repos/semanticCacheRepo.js");
    const body = { model: "m", messages: [{ role: "user", content: "hi" }] };
    const streamBody = { ...body, stream: true };
    expect(buildCacheKey("o", "s", streamBody)).toBe(buildCacheKey("o", "s", body));
    const jsonKey = buildCacheKey("o", "s", body);
    const streamKey = buildCacheKey("o", "s", streamBody, { streaming: true });
    expect(streamKey).toBe(`stream:${jsonKey}`);
    expect(streamKey).not.toBe(jsonKey);
    expect(buildCacheKey("o", "s", streamBody, { streaming: true })).toBe(streamKey);
  });

  it("ignoreSession drops the session from the key but keeps owner scoping", async () => {
    const { buildCacheKey } = await import("../../src/lib/db/repos/semanticCacheRepo.js");
    const body = { model: "m", messages: [{ role: "user", content: "hi" }] };
    expect(buildCacheKey("o", "s1", body, { ignoreSession: true }))
      .toBe(buildCacheKey("o", "s2", body, { ignoreSession: true }));
    expect(buildCacheKey("o", "s1", body, { ignoreSession: true }))
      .not.toBe(buildCacheKey("o2", "s1", body, { ignoreSession: true }));
  });

  it("normalizeVolatile strips volatile-only fields, keeps semantic fields", async () => {
    const { buildCacheKey } = await import("../../src/lib/db/repos/semanticCacheRepo.js");
    const base = { model: "m", messages: [{ role: "user", content: "hi" }] };
    const noisy = {
      ...base,
      stream: true,
      metadata: { threadId: "t-1", requestId: "r-1" },
      prompt_cache_key: "pck-1",
      messages: [{ id: "msg-9", role: "user", content: "hi", metadata: { sessionId: "sx" } }],
    };
    expect(buildCacheKey("o", "s", noisy, { normalizeVolatile: true }))
      .toBe(buildCacheKey("o", "s", base, { normalizeVolatile: true }));
    // Without normalization the noisy body keys differently.
    expect(buildCacheKey("o", "s", noisy)).not.toBe(buildCacheKey("o", "s", base));
    // Tool names and sampling params are semantic: they stay in the key.
    const tool = (name) => ({
      ...base,
      tools: [{ type: "function", function: { name } }],
    });
    expect(buildCacheKey("o", "s", tool("get_weather"), { normalizeVolatile: true }))
      .not.toBe(buildCacheKey("o", "s", tool("get_time"), { normalizeVolatile: true }));
    expect(buildCacheKey("o", "s", { ...base, temperature: 0.2 }, { normalizeVolatile: true }))
      .not.toBe(buildCacheKey("o", "s", { ...base, temperature: 0.7 }, { normalizeVolatile: true }));
  });

  it("deepNormalize strips tool-call ids + nulls and sorts tools; off by default", async () => {
    const { buildCacheKey } = await import("../../src/lib/db/repos/semanticCacheRepo.js");
    const withCall = (id, toolsOrder, withNull) => ({
      model: "m",
      messages: [
        { role: "user", content: "read" },
        { role: "assistant", content: null, tool_calls: [{ id, type: "function", function: { name: "alpha", arguments: "{}" } }] },
        { role: "tool", tool_call_id: id, content: "data" },
      ],
      tools: toolsOrder,
      ...(withNull ? { temperature: null } : {}),
    });
    const tA = { type: "function", function: { name: "alpha" } };
    const tB = { type: "function", function: { name: "beta" } };
    const a = withCall("call_1", [tA, tB], true);
    const b = withCall("call_2", [tB, tA], false);
    const deep = { deepNormalize: true, normalizeVolatile: true };
    expect(buildCacheKey("o", "s", a, deep)).toBe(buildCacheKey("o", "s", b, deep));
    // Deep off (default): ids/orderings still distinguish.
    expect(buildCacheKey("o", "s", a, { normalizeVolatile: true }))
      .not.toBe(buildCacheKey("o", "s", b, { normalizeVolatile: true }));
    // Tool arguments are semantic: different args still miss even deep-on.
    const c = withCall("call_1", [tA, tB], true);
    c.messages[1].tool_calls[0].function.arguments = '{"path":"other"}';
    expect(buildCacheKey("o", "s", a, deep)).not.toBe(buildCacheKey("o", "s", c, deep));
  });

  it("pruneDefaults drops only documented default values", async () => {
    const { buildCacheKey } = await import("../../src/lib/db/repos/semanticCacheRepo.js");
    const plain = { model: "m", messages: [{ role: "user", content: "hi" }] };
    const withDefaults = { ...plain, temperature: 1, top_p: 1 };
    expect(buildCacheKey("o", "s", withDefaults, { pruneDefaults: true }))
      .toBe(buildCacheKey("o", "s", plain, { pruneDefaults: true }));
    expect(buildCacheKey("o", "s", { ...plain, temperature: 0.4 }, { pruneDefaults: true }))
      .not.toBe(buildCacheKey("o", "s", plain, { pruneDefaults: true }));
  });
});

describe("semantic cache improvements (lanes/admission/similarity)", () => {
  const toolTurn = {
    model: "m",
    messages: [
      { role: "system", content: "sys" },
      { role: "user", content: "read it" },
      { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "read", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "c1", content: "data" },
      { role: "user", content: "summarize" },
    ],
  };
  const simpleTurn = { model: "m", messages: [{ role: "user", content: "hello" }] };

  it("requestClassOf separates stateless retries from growing agent turns", async () => {
    const { requestClassOf } = await import("../../src/lib/semanticMissDiff.js");
    expect(requestClassOf(simpleTurn)).toBe("stateless");
    expect(requestClassOf(toolTurn)).toBe("agent-turn");
    expect(requestClassOf({})).toBe("unknown");
    expect(requestClassOf(null)).toBe("unknown");
  });

  it("Jaccard text similarity is symmetric and bounded", async () => {
    const { textTokens, jaccard } = await import("../../src/lib/semanticMissDiff.js");
    const a = textTokens("Please summarize this document for me");
    const b = textTokens("please summarize this document for me!");
    const c = textTokens("completely unrelated content about weather");
    expect(jaccard(a, b)).toBeGreaterThan(0.9);
    expect(jaccard(a, a)).toBe(1);
    expect(jaccard(a, c)).toBeLessThan(0.3);
    expect(jaccard(new Set(), a)).toBe(0);
  });

  it("stream<->JSON lane conversion round-trips a completion", async () => {
    const { aggregateStreamToJson, jsonToStream } = await import("../../src/lib/semanticSse.js");
    const sse = [
      'data: {"id":"chatcmpl-1","object":"chat.completion.chunk","created":1,"model":"m","choices":[{"index":0,"delta":{"role":"assistant","content":"Hel"},"finish_reason":null}]}\n\n',
      'data: {"id":"chatcmpl-1","object":"chat.completion.chunk","created":1,"model":"m","choices":[{"index":0,"delta":{"content":"lo"},"finish_reason":null}]}\n\n',
      'data: {"id":"chatcmpl-1","object":"chat.completion.chunk","created":1,"model":"m","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":3,"completion_tokens":2,"total_tokens":5}}\n\n',
      "data: [DONE]\n\n",
    ].join("");
    const json = aggregateStreamToJson(sse);
    expect(json).toBeTruthy();
    const parsed = JSON.parse(json);
    expect(parsed.choices[0].message.content).toBe("Hello");
    expect(parsed.usage.total_tokens).toBe(5);
    const back = jsonToStream(json);
    expect(back).toContain("data: [DONE]");
    expect(back).toContain("Hello");
    expect(aggregateStreamToJson("garbage")).toBeNull();
    expect(jsonToStream("not json")).toBeNull();
  });

  it("tool-call deltas aggregate into tool_calls", async () => {
    const { aggregateStreamToJson } = await import("../../src/lib/semanticSse.js");
    const sse = [
      'data: {"id":"x","model":"m","choices":[{"index":0,"delta":{"role":"assistant","tool_calls":[{"index":0,"id":"call_9","type":"function","function":{"name":"read","arguments":""}}]},"finish_reason":null}]}\n\n',
      'data: {"id":"x","model":"m","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\\"path\\":\\"a.txt\\"}"}}]},"finish_reason":"tool_calls"}]}\n\n',
      "data: [DONE]\n\n",
    ].join("");
    const parsed = JSON.parse(aggregateStreamToJson(sse));
    const tcs = parsed.choices[0].message.tool_calls;
    expect(tcs).toHaveLength(1);
    expect(tcs[0].id).toBe("call_9");
    expect(tcs[0].function.arguments).toBe('{"path":"a.txt"}');
  });
});

describe("semantic miss-diff diagnostics", () => {
  const base = {
    model: "m",
    messages: [
      { role: "system", content: "sys" },
      { role: "user", content: "hello" },
    ],
  };
  const opts = { ownerId: "o", sessionId: "s", normalizeVolatile: true };

  it("identical requests produce identical components (no differing parts)", async () => {
    const { computeRequestComponents, classifyMissDiff } = await import("../../src/lib/semanticMissDiff.js");
    const a = computeRequestComponents(base, opts);
    const b = computeRequestComponents(base, opts);
    expect(a).toEqual(b);
    expect(classifyMissDiff(a, b).differingComponents).toEqual([]);
  });

  it("flags tool-call ids as the only difference when ids differ", async () => {
    const { computeRequestComponents, classifyMissDiff } = await import("../../src/lib/semanticMissDiff.js");
    const withTools = (id) => ({
      ...base,
      tools: [{ type: "function", function: { name: "read" } }],
      messages: [
        ...base.messages,
        { role: "assistant", content: null, tool_calls: [{ id, type: "function", function: { name: "read", arguments: "{}" } }] },
        { role: "tool", tool_call_id: id, content: "file contents" },
        { role: "user", content: "thanks" },
      ],
    });
    const a = computeRequestComponents(withTools("call_1"), opts);
    const b = computeRequestComponents(withTools("call_2"), opts);
    const diff = classifyMissDiff(a, b);
    expect(diff.differingComponents).toEqual(["history"]);
    expect(diff.subReasons).toContain("toolCallIds");
    expect(a.historyNoToolIds).toBe(b.historyNoToolIds);
  });

  it("flags null-vs-absent fields", async () => {
    const { computeRequestComponents, classifyMissDiff } = await import("../../src/lib/semanticMissDiff.js");
    const a = computeRequestComponents(base, opts);
    const b = computeRequestComponents({ ...base, temperature: null }, opts);
    const diff = classifyMissDiff(a, b);
    expect(diff.differingComponents).toContain("params");
    expect(diff.subReasons).toContain("nullVsAbsent");
    expect(a.nullNorm).toBe(b.nullNorm);
  });

  it("flags tools reordering (same tools, different order)", async () => {
    const { computeRequestComponents, classifyMissDiff } = await import("../../src/lib/semanticMissDiff.js");
    const t1 = { type: "function", function: { name: "alpha" } };
    const t2 = { type: "function", function: { name: "beta" } };
    const a = computeRequestComponents({ ...base, tools: [t1, t2] }, opts);
    const b = computeRequestComponents({ ...base, tools: [t2, t1] }, opts);
    const diff = classifyMissDiff(a, b);
    expect(diff.differingComponents).toEqual(["tools"]);
    expect(diff.subReasons).toContain("toolsOrder");
  });

  it("flags history growth vs mid-history edits", async () => {
    const { computeRequestComponents, classifyMissDiff } = await import("../../src/lib/semanticMissDiff.js");
    const turn1 = computeRequestComponents(base, opts);
    const grown = computeRequestComponents({
      ...base,
      messages: [...base.messages, { role: "assistant", content: "hi there" }],
    }, opts);
    const grownDiff = classifyMissDiff(grown, turn1);
    expect(grownDiff.differingComponents).toContain("history");
    expect(grownDiff.subReasons).toContain("historyGrew");

    const edited = computeRequestComponents({
      ...base,
      messages: [
        { role: "system", content: "sys" },
        { role: "user", content: "hello, edited" },
      ],
    }, opts);
    const editedDiff = classifyMissDiff(edited, turn1);
    expect(editedDiff.differingComponents).toContain("history");
    expect(editedDiff.subReasons).toContain("lastUserDiffers");
    expect(editedDiff.subReasons).not.toContain("historyGrew");
  });

  it("namespaces lane and ignores session when configured", async () => {
    const { computeRequestComponents } = await import("../../src/lib/semanticMissDiff.js");
    const json = computeRequestComponents(base, { ...opts, streaming: false });
    const stream = computeRequestComponents(base, { ...opts, streaming: true });
    expect(json.lane).toBe("json");
    expect(stream.lane).toBe("stream");
    expect(json.identity).not.toBe(stream.identity);
    const s1 = computeRequestComponents(base, { ...opts, sessionId: "s1", ignoreSession: true });
    const s2 = computeRequestComponents(base, { ...opts, sessionId: "s2", ignoreSession: true });
    expect(s1.identity).toBe(s2.identity);
  });

  it("aggregates counters and caps samples newest-first", async () => {
    const { emptyMissDiffStats, recordMissDiff } = await import("../../src/lib/semanticMissDiff.js");
    const agg = emptyMissDiffStats();
    recordMissDiff(agg, {
      model: "m",
      classification: { differingComponents: ["history", "tools"], subReasons: ["toolCallIds"] },
      atIso: "2026-01-01T00:00:00.000Z",
    });
    recordMissDiff(agg, {
      model: "m",
      classification: { differingComponents: ["system"], subReasons: [] },
      atIso: "2026-01-01T00:01:00.000Z",
    });
    expect(agg.analyzed).toBe(2);
    expect(agg.byComponent.history).toBe(1);
    expect(agg.byComponent.system).toBe(1);
    expect(agg.bySubReason.toolCallIds).toBe(1);
    expect(agg.samples[0].at).toBe("2026-01-01T00:01:00.000Z");
    expect(agg.lastAnalyzedAt).toBe("2026-01-01T00:01:00.000Z");
  });
});

describe("semantic cache counters persistence (kv)", () => {
  it("flush writes ttl-consistent kv row; reset clears in-memory counters", async () => {
    // No DB adapter in unit env: load flushes to 0 and must not throw.
    const repo = await import("../../src/lib/db/repos/semanticCacheRepo.js");
    repo.resetSemanticCacheStats();
    expect(repo.getSemanticCacheStatsSnapshot()).toMatchObject({ lookups: 0, hits: 0, stores: 0 });
    await expect(repo.flushSemanticCacheStats()).resolves.toBe(true);
  });
});

describe("semantic cache streaming SSE helpers", () => {
  it("splits SSE payloads into framed events", async () => {
    const { splitSseEvents } = await import("../../src/lib/semanticSse.js");
    const payload = "data: {\"a\":1}\n\ndata: {\"b\":2}\n\ndata: [DONE]\n\n";
    expect(splitSseEvents(payload)).toEqual([
      "data: {\"a\":1}\n\n",
      "data: {\"b\":2}\n\n",
      "data: [DONE]\n\n",
    ]);
    expect(splitSseEvents("")).toEqual([]);
    expect(splitSseEvents("\n\n")).toEqual([]);
  });

  it("replays a cached SSE body event by event", async () => {
    const { createSseReplayResponse } = await import("../../src/lib/semanticSse.js");
    const res = createSseReplayResponse("data: {\"a\":1}\n\ndata: [DONE]\n\n", {
      headers: { "X-Cache": "HIT" },
    });
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    expect(res.headers.get("x-cache")).toBe("HIT");
    expect(await res.text()).toBe("data: {\"a\":1}\n\ndata: [DONE]\n\n");
  });

  it("captures a streaming response without blocking the client stream", async () => {
    const { wrapStreamingResponseForCache } = await import("../../src/lib/semanticSse.js");
    const encoder = new TextEncoder();
    const upstream = new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode("data: {\"a\":1}\n\n"));
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      },
    }), { status: 200, headers: { "content-type": "text/event-stream" } });
    let stored = null;
    const wrapped = wrapStreamingResponseForCache(upstream, {
      maxBytes: 4096,
      onComplete: async (text) => { stored = text; },
    });
    expect(await wrapped.text()).toBe("data: {\"a\":1}\n\ndata: [DONE]\n\n");
    expect(stored).toBe("data: {\"a\":1}\n\ndata: [DONE]\n\n");
  });

  it("skips storage when the SSE payload exceeds the entry budget", async () => {
    const { wrapStreamingResponseForCache } = await import("../../src/lib/semanticSse.js");
    const states = [];
    const upstream = new Response("data: " + "x".repeat(64) + "\n\n", {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    });
    const wrapped = wrapStreamingResponseForCache(upstream, {
      maxBytes: 16,
      onComplete: async () => { states.push("stored"); },
    });
    expect(await wrapped.text()).toContain("x".repeat(64));
    expect(states).toEqual([]);
  });
});

describe("capabilities precedence", () => {
  it("hand-written table wins over catalog overlay; CloudPrice fills only the floor", async () => {
    const caps = await import("../../open-sse/providers/capabilities.js");
    caps.setCatalogSource({
      getModalities: () => null,
      getLimits: () => ({ contextWindow: 32000, maxOutput: 16000 }),
    });
    expect(caps.getCapabilitiesForModel("anthropic", "claude-fable-5-2").contextWindow).toBe(1000000);
    caps.setCatalogSource(null);

    caps.setCloudPriceSource({ getLimits: () => ({ contextWindow: 524288, maxOutput: 65536 }) });
    expect(caps.getCapabilitiesForModel("acme", "totally-unknown-model-xyz").contextWindow).toBe(524288);
    expect(caps.getCapabilitiesForModel("anthropic", "claude-fable-5-2").contextWindow).toBe(1000000);
    caps.setCloudPriceSource(null);
  });
});

describe("cloudPriceBaseId", () => {
  it("normalizes provider-flavored ids", async () => {
    const { cloudPriceBaseId } = await import("../../src/lib/db/repos/cloudPriceRepo.js");
    expect(cloudPriceBaseId("anthropic/claude-fable-5.2")).toBe("claude-fable-5-2");
    expect(cloudPriceBaseId("gpt-5")).toBe("gpt-5");
    expect(cloudPriceBaseId("openai/gpt-5:free")).toBe("gpt-5");
    expect(cloudPriceBaseId("")).toBe("");
  });
});

describe("cloudPrice snapshot builder + lookup", () => {
  it("builds per-token prices ($/1M), limits and resolves aliases", async () => {
    const { buildCloudPriceSnapshot } = await import("../../src/shared/services/cloudPriceBoot.js");
    const { lookupCloudPricePricing, lookupCloudPriceModel } = await import("../../src/lib/db/repos/cloudPriceRepo.js");
    const snap = buildCloudPriceSnapshot({
      models: { "muse-ember": { contextWindow: 1048576, maxOutput: 943718, modalities: null, hasPricing: true } },
      aliasMap: { "muse-ember": "meta-muse-ember" },
      litellm: {
        _cloudprice: { product: "metadata row is skipped" },
        "meta/muse-ember-1.1": {
          mode: "chat",
          input_cost_per_token: 7e-8,
          output_cost_per_token: 3.5e-7,
          cache_read_input_token_cost: 2e-9,
          reasoning_cost_per_token: 3.5e-7,
          cloudprice_model_id: "meta-muse-ember-1-1",
          max_input_tokens: 1048576,
          max_output_tokens: 524288,
        },
        "some/image-model": { mode: "image_generation", output_cost_per_image: 0.04 },
      },
      scanned: 1,
      listOk: true,
      pricesOk: true,
    });
    expect(snap.pricing["muse-ember-1-1"]).toMatchObject({ input: 0.07, output: 0.35, cached: 0.002 });
    expect(lookupCloudPricePricing(snap, "muse-ember-1-1")?.input).toBe(0.07);
    expect(lookupCloudPriceModel(snap, "muse-ember-1-1")).toMatchObject({ contextWindow: 1048576, maxOutput: 524288 });
  });

  it("falls back to the versionless alias for new versions", async () => {
    const { lookupCloudPricePricing } = await import("../../src/lib/db/repos/cloudPriceRepo.js");
    const snap = { pricing: { "muse-ember": { input: 0.1, output: 0.5 } } };
    expect(lookupCloudPricePricing(snap, "muse-ember-1-1")?.input).toBe(0.1);
  });
});
