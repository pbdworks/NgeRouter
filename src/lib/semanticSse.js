// Streaming lane helpers for the semantic (exact-match) response cache.
//
// A streamed response is stored as its aggregated SSE payload and replayed one
// event at a time (ported from 9routerX `internal/handlers/chat/streaming_cache.go`).
// Replaying per event keeps clients that expect incremental SSE chunks working;
// a single giant chunk can trip their parser timeouts.

/** Split an SSE payload into events, preserving the original line terminators. */
export function splitSseEvents(body) {
  if (typeof body !== "string" || body.length === 0) return [];
  const events = [];
  let start = 0;
  while (start < body.length) {
    const lf = body.indexOf("\n\n", start);
    const crlf = body.indexOf("\r\n\r\n", start);
    let idx = -1;
    let sepLen = 0;
    if (lf !== -1 && (crlf === -1 || lf < crlf)) {
      idx = lf;
      sepLen = 2;
    } else if (crlf !== -1) {
      idx = crlf;
      sepLen = 4;
    }
    if (idx === -1) {
      const rest = body.slice(start);
      if (rest.trim()) events.push(rest);
      break;
    }
    const event = body.slice(start, idx + sepLen);
    if (event.trim()) events.push(event);
    start = idx + sepLen;
  }
  return events;
}

// --- Shared-lane conversion -------------------------------------------------
// One stored intent can serve both lanes when a payload converts cleanly.
// Stream -> JSON: aggregate the final choice from streamed deltas (OpenAI
// chat.completion passthrough; returns null for anything else).
// JSON -> Stream: emit one content delta + [DONE] from a stored completion.

function parseDataEvents(body) {
  const chunks = [];
  for (const ev of splitSseEvents(body)) {
    for (const line of ev.split(/\r?\n/)) {
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === "[DONE]") continue;
      try { chunks.push(JSON.parse(payload)); } catch { /* keep-going */ }
    }
  }
  return chunks;
}

export function aggregateStreamToJson(body) {
  try {
    const chunks = parseDataEvents(body);
    if (!chunks.length) return null;
    let id = null;
    let created = null;
    let model = null;
    let systemFingerprint;
    let usage = null;
    const toolCalls = new Map();
    const choices = new Map();
    for (const chunk of chunks) {
      if (!chunk || typeof chunk !== "object") continue;
      id = id || chunk.id || null;
      created = created ?? chunk.created ?? null;
      model = model || chunk.model || null;
      if (chunk.system_fingerprint !== undefined) systemFingerprint = chunk.system_fingerprint;
      if (chunk.usage) usage = chunk.usage;
      for (const ch of chunk.choices || []) {
        const idx = ch.index ?? 0;
        if (!choices.has(idx)) choices.set(idx, { role: "assistant", content: "", reasoning: "", toolCalls: new Map(), finishReason: null });
        const cur = choices.get(idx);
        const delta = ch.delta || ch.message || {};
        if (delta.role) cur.role = delta.role;
        if (typeof delta.content === "string") cur.content += delta.content;
        if (typeof delta.reasoning_content === "string") cur.reasoning += delta.reasoning_content;
        if (typeof delta.reasoning === "string") cur.reasoning += delta.reasoning;
        const tcList = delta.tool_calls || [];
        for (const tc of tcList) {
          const ti = tc.index ?? 0;
          if (!cur.toolCalls.has(ti)) cur.toolCalls.set(ti, { id: tc.id || "", type: tc.type || "function", function: { name: "", arguments: "" } });
          const slot = cur.toolCalls.get(ti);
          if (tc.id) slot.id = tc.id;
          if (tc.type) slot.type = tc.type;
          if (tc.function?.name) slot.function.name += tc.function.name;
          if (tc.function?.arguments) slot.function.arguments += tc.function.arguments;
        }
        if (ch.finish_reason) cur.finishReason = ch.finish_reason;
      }
    }
    if (!choices.size) return null;
    const outChoices = [...choices.entries()].sort((a, b) => a[0] - b[0]).map(([index, c]) => {
      const message = { role: c.role };
      if (c.toolCalls.size) {
        message.content = c.content || null;
        message.tool_calls = [...c.toolCalls.entries()].sort((a, b) => a[0] - b[0]).map(([, tc]) => tc);
      } else {
        message.content = c.content;
      }
      if (c.reasoning) message.reasoning_content = c.reasoning;
      return { index, message, finish_reason: c.finishReason || "stop" };
    });
    const out = {
      id: id || "chatcmpl-cached",
      object: "chat.completion",
      created: created ?? Math.floor(Date.now() / 1000),
      model: model || "",
      choices: outChoices,
    };
    if (systemFingerprint !== undefined) out.system_fingerprint = systemFingerprint;
    if (usage) out.usage = usage;
    return JSON.stringify(out);
  } catch {
    return null;
  }
}

export function jsonToStream(bodyJson) {
  try {
    const parsed = typeof bodyJson === "string" ? JSON.parse(bodyJson) : bodyJson;
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.choices)) return null;
    const events = [];
    for (const choice of parsed.choices) {
      const idx = choice.index ?? 0;
      const msg = choice.message || {};
      const base = {
        id: parsed.id || "chatcmpl-cached",
        object: "chat.completion.chunk",
        created: parsed.created ?? Math.floor(Date.now() / 1000),
        model: parsed.model || "",
        choices: [],
      };
      const firstDelta = { role: msg.role || "assistant" };
      if (msg.content) firstDelta.content = msg.content;
      if (msg.reasoning_content) firstDelta.reasoning_content = msg.reasoning_content;
      if (Array.isArray(msg.tool_calls) && msg.tool_calls.length) {
        firstDelta.tool_calls = msg.tool_calls.map((tc, i) => ({
          index: i, id: tc.id || "", type: tc.type || "function",
          function: { name: tc.function?.name || "", arguments: tc.function?.arguments || "" },
        }));
      }
      events.push({ ...base, choices: [{ index: idx, delta: firstDelta, finish_reason: null }] });
      events.push({ ...base, choices: [{ index: idx, delta: {}, finish_reason: choice.finish_reason || "stop" }] });
    }
    if (parsed.usage) {
      events.push({
        id: parsed.id || "chatcmpl-cached", object: "chat.completion.chunk",
        created: parsed.created ?? Math.floor(Date.now() / 1000), model: parsed.model || "",
        choices: [], usage: parsed.usage,
      });
    }
    return events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("") + "data: [DONE]\n\n";
  } catch {
    return null;
  }
}

/** Build a streaming Response that replays a cached SSE payload event by event. */
export function createSseReplayResponse(body, { status = 200, headers = {} } = {}) {
  const events = splitSseEvents(body);
  const encoder = new TextEncoder();
  let index = 0;
  const stream = new ReadableStream({
    pull(controller) {
      if (index >= events.length) {
        controller.close();
        return;
      }
      controller.enqueue(encoder.encode(events[index++]));
    },
    cancel() {
      index = events.length;
    },
  });
  const merged = new Headers(headers);
  if (!merged.has("Content-Type")) merged.set("Content-Type", "text/event-stream; charset=utf-8");
  if (!merged.has("Cache-Control")) merged.set("Cache-Control", "no-cache");
  return new Response(stream, { status, headers: merged });
}

function toUint8Array(chunk) {
  if (chunk instanceof Uint8Array) return chunk;
  if (chunk instanceof ArrayBuffer) return new Uint8Array(chunk);
  if (ArrayBuffer.isView(chunk)) return new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  return null;
}

/**
 * Wrap a streaming response so chunks still flow to the client immediately
 * while the aggregate SSE payload is buffered (up to maxBytes) for cache
 * storage when the stream completes normally. Fail-open: capture/parse errors
 * never alter the client stream, and an aborted stream is not stored.
 */
export function wrapStreamingResponseForCache(response, { maxBytes = 512 * 1024, onComplete } = {}) {
  if (!response?.body) return response;
  const chunks = [];
  let buffered = 0;
  let overflow = false;
  const decoder = new TextDecoder();

  const transform = new TransformStream({
    transform(chunk, controller) {
      if (!overflow) {
        const bytes = toUint8Array(chunk);
        const size = bytes ? bytes.byteLength : 0;
        if (size > maxBytes - buffered) {
          overflow = true;
          chunks.length = 0;
        } else if (bytes) {
          chunks.push(bytes);
          buffered += size;
        }
      }
      controller.enqueue(chunk);
    },
    async flush() {
      if (overflow || buffered === 0) return;
      const merged = new Uint8Array(buffered);
      let offset = 0;
      for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
      }
      try {
        await onComplete?.(decoder.decode(merged));
      } catch { /* fail-open */ }
    },
  });

  const body = response.body.pipeThrough(transform);
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: new Headers(response.headers),
  });
}
