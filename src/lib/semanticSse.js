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
