import { createHash } from "node:crypto";

// Cache-aware rendezvous affinity — ported from 9routerX
// `internal/routing/cache_affinity.go`. Stateless and deterministic: the same
// prompt prefix always picks the same candidate, so that candidate's upstream
// prompt cache stays warm. No session state is stored anywhere.

const MAX_KEY_RUNES = 4096;

// Explicit key wins: prompt_cache_key / metadata.prompt_cache_key (<=4096
// runes). Otherwise hash the messages before the last user turn — the reusable
// prefix. Fewer than 2 messages, or a single-turn conversation, has no
// reusable prefix and returns "" (caller falls back to plain order).

function textOf(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((b) => {
      if (b?.type === "text") return b.text || "";
      if (b?.type === "tool_result") return textOf(b.content);
      if (b?.type === "tool_use") return JSON.stringify(b.input ?? {});
      return "";
    }).join("\n");
  }
  return "";
}

function runeLen(s) {
  return [...s].length;
}

export function promptCacheKey(body) {
  if (!body || typeof body !== "object") return "";
  const explicit =
    (typeof body.prompt_cache_key === "string" && body.prompt_cache_key) ||
    (typeof body.metadata?.prompt_cache_key === "string" && body.metadata.prompt_cache_key) ||
    "";
  if (explicit && runeLen(explicit) <= MAX_KEY_RUNES) return explicit;

  const messages = Array.isArray(body.messages) ? body.messages : null;
  if (!messages || messages.length < 2) return "";
  // Index of the last user turn; everything before it is the reusable prefix.
  let lastUser = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.role === "user") { lastUser = i; break; }
  }
  if (lastUser < 2) return "";
  const prefix = messages.slice(0, lastUser).map((m) => `${m?.role ?? ""}:${textOf(m?.content)}`).join("\n");
  return createHash("sha256").update(prefix, "utf8").digest("hex");
}

// Highest rendezvous hashing score wins: sha256(key + "\0" + candidate).
export function rendezvousScore(key, candidate) {
  return createHash("sha256").update(`${key}\0${candidate}`, "utf8").digest("hex");
}

export function orderByRendezvous(candidates, key) {
  if (!candidates || candidates.length <= 1 || !key) return [...(candidates || [])];
  return [...candidates].sort((a, b) => {
    const sa = rendezvousScore(key, a);
    const sb = rendezvousScore(key, b);
    return sa < sb ? 1 : sa > sb ? -1 : 0;
  });
}

export function pickByRendezvous(candidates, key) {
  if (!candidates || candidates.length === 0) return null;
  if (candidates.length === 1 || !key) return candidates[0];
  let best = candidates[0];
  let bestScore = rendezvousScore(key, best);
  for (let i = 1; i < candidates.length; i++) {
    const s = rendezvousScore(key, candidates[i]);
    if (s > bestScore) { bestScore = s; best = candidates[i]; }
  }
  return best;
}
