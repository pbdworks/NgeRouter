/**
 * Kenari usage — wallet balance + subscription windows.
 *
 *   GET https://kenari.id/v1/account/balance  → micro-IDR wallet (own unrestricted key only)
 *   GET https://kenari.id/v1/account/quota    → plan windows in Rupiah + optional coupon
 *   Auth: Bearer <apiKey>
 *
 * Live shape (probed 2026-12-19):
 *   balance → { object:"account.balance", balance_micro_idr, reserved_micro_idr,
 *               available_micro_idr, currency:"IDR" }   (Rp1 = 1,000,000 µIDR)
 *   quota   → { plan:{ name, windows:{ five_hour|week|month:
 *                    { budget_rp, used_rp, remaining_rp, used_frac, resets_at } } } | null,
 *               coupon:{ name, used_rp, remaining_rp|null, expires_at, scope_models } | null,
 *               alert_pct }
 *
 * Plan detail: the quota API carries no explicit expires_at — per the Kenari
 * subscriptions doc the monthly rolling window resets at the plan cycle end,
 * so the month window's resets_at is the plan expiry (fallback: latest reset
 * among the windows). Exposed as `planExpiresAt` + `planName` alongside the
 * legacy `plan` string for the Quota Tracker header.
 *
 * Errors: 401 invalid key (plain text), 403 shared_key_not_allowed /
 * restricted_key_not_allowed (key is scoped/shared — chat still works, the
 * account endpoints refuse it), 500 internal_error. Balance is the primary
 * read; quota is best-effort so a restricted key still shows its wallet.
 *
 * Dashboard rows: balance is a credit row (Rp, like DeepSeek), plan windows
 * are used/total Rupiah rows with a reset, coupon is a credit row when its
 * remaining is known. `used_frac` is authoritative for the bar (rolling
 * windows can report used_rp slightly ahead of budget_rp).
 */

import { proxyAwareFetch } from "../../utils/proxyFetch.js";
import { parseResetTime, toFiniteNumber, U } from "./shared.js";

const BALANCE_URL = U("kenari").url || "https://kenari.id/v1/account/balance";
const QUOTA_URL = U("kenari").quotaUrl || "https://kenari.id/v1/account/quota";
const PLAN = "Kenari";
const WINDOW_LABELS = {
  five_hour: "Plan (5h)",
  week: "Plan (7d)",
  month: "Plan (30d)",
};

function authHeaders(apiKey) {
  return { Authorization: `Bearer ${apiKey.trim()}`, Accept: "application/json" };
}

function microIdrToRp(micro) {
  return Math.round(toFiniteNumber(micro, 0)) / 1_000_000;
}

function readErrorCode(text) {
  if (typeof text !== "string") return null;
  try {
    const body = JSON.parse(text);
    return body?.error?.code || body?.code || null;
  } catch {
    return text.includes("shared_key_not_allowed") ? "shared_key_not_allowed"
      : text.includes("restricted_key_not_allowed") ? "restricted_key_not_allowed"
      : null;
  }
}

function balanceQuota(body) {
  const available = body?.available_micro_idr ?? body?.balance_micro_idr;
  if (available === undefined) return null;
  const rp = microIdrToRp(available);
  return {
    // used/total inverted like DeepRelay/DeepSeek: money still available.
    used: 0,
    total: Math.max(0, rp),
    remainingPercentage: rp > 0 ? 100 : 0,
    resetAt: null,
    unlimited: false,
    isCreditBalance: true,
    currency: "IDR",
    reservedMicroIdr: toFiniteNumber(body?.reserved_micro_idr, 0),
  };
}

function planQuotas(quotaBody) {
  const quotas = {};
  const plan = quotaBody?.plan;
  const windows = plan?.windows;
  if (windows && typeof windows === "object") {
    for (const key of ["five_hour", "week", "month"]) {
      const w = windows[key];
      if (!w || typeof w !== "object") continue;
      const budget = toFiniteNumber(w.budget_rp, 0);
      const used = toFiniteNumber(w.used_rp, 0);
      const frac = typeof w.used_frac === "number" && Number.isFinite(w.used_frac)
        ? Math.min(1, Math.max(0, w.used_frac))
        : budget > 0 ? Math.min(1, used / budget) : 0;
      quotas[WINDOW_LABELS[key]] = {
        used: Math.round(used),
        total: Math.round(budget),
        // Bar from used_frac directly — normalize to remainingPercentage so
        // rounding in used_rp/budget_rp cannot flip the bar.
        remainingPercentage: Math.round((1 - frac) * 100),
        resetAt: parseResetTime(w.resets_at),
        unlimited: false,
        unit: "IDR",
        remainingRp: Math.round(toFiniteNumber(w.remaining_rp, 0)),
      };
    }
  }

  const coupon = quotaBody?.coupon;
  if (coupon && typeof coupon === "object" && coupon.remaining_rp !== null && coupon.remaining_rp !== undefined) {
    const remaining = toFiniteNumber(coupon.remaining_rp, 0);
    quotas[`Coupon (${coupon.name || "coupon"})`] = {
      used: Math.round(toFiniteNumber(coupon.used_rp, 0)),
      total: Math.round(toFiniteNumber(coupon.used_rp, 0) + remaining),
      remainingPercentage: remaining > 0 ? 100 : 0,
      resetAt: parseResetTime(coupon.expires_at),
      unlimited: false,
      isCreditBalance: true,
      currency: "IDR",
      recurring: false,
    };
  }
  return quotas;
}

async function fetchJson(url, apiKey, proxyOptions) {
  const response = await proxyAwareFetch(url, { method: "GET", headers: authHeaders(apiKey) }, proxyOptions);
  const text = await response.text().catch(() => "");
  let body = null;
  try { body = JSON.parse(text); } catch { /* plain-text errors stay text */ }
  return { response, body, text };
}

/**
 * @param {string|null|undefined} apiKey
 * @param {object|null} proxyOptions
 */
export async function getKenariUsage(apiKey, proxyOptions = null) {
  if (!apiKey || typeof apiKey !== "string" || !apiKey.trim()) {
    return { message: "Kenari API key not available. Add a key to view usage." };
  }

  try {
    const bal = await fetchJson(BALANCE_URL, apiKey, proxyOptions);

    if (bal.response.status === 401) {
      return { plan: PLAN, message: "Kenari authentication failed. Check the API key." };
    }
    if (bal.response.status === 403) {
      const code = readErrorCode(bal.text);
      return {
        plan: PLAN,
        message: code === "shared_key_not_allowed" || code === "restricted_key_not_allowed"
          ? "Kenari key is shared/restricted — account balance and quota are only readable with your own unrestricted key. Chat calls still work."
          : "Kenari access forbidden for this API key.",
      };
    }
    if (!bal.response.ok) {
      return {
        plan: PLAN,
        message: `Kenari balance API error (${bal.response.status})${bal.text ? `: ${bal.text.slice(0, 120)}` : ""}`,
      };
    }
    if (!bal.body || typeof bal.body !== "object") {
      return { plan: PLAN, message: "Kenari balance response was not JSON." };
    }

    const quotas = {};
    const balance = balanceQuota(bal.body);
    if (balance) quotas["Balance (IDR)"] = balance;
    if (Object.keys(quotas).length === 0) {
      return { plan: PLAN, message: "Kenari connected. No balance data returned." };
    }

    // Quota is best-effort: a key that can read its wallet may still be
    // refused the plan endpoint (or simply have no subscription).
    let planName = PLAN;
    let planExpiresAt = null;
    let alertPct = null;
    try {
      const q = await fetchJson(QUOTA_URL, apiKey, proxyOptions);
      if (q.response.ok && q.body && typeof q.body === "object") {
        Object.assign(quotas, planQuotas(q.body));
        if (q.body.plan?.name) planName = `${PLAN} (${q.body.plan.name})`;
        // Docs: the monthly window resets when the plan cycle ends, so its
        // resets_at is the plan expiry. Fall back to the latest window reset.
        const windows = q.body.plan?.windows;
        if (windows && typeof windows === "object") {
          planExpiresAt = parseResetTime(windows.month?.resets_at);
          if (!planExpiresAt) {
            const resets = Object.values(windows)
              .map((w) => parseResetTime(w?.resets_at))
              .filter(Boolean)
              .sort();
            planExpiresAt = resets.length ? resets[resets.length - 1] : null;
          }
        }
        if (typeof q.body.alert_pct === "number" && Number.isFinite(q.body.alert_pct)) {
          alertPct = q.body.alert_pct;
        }
      }
    } catch { /* keep balance rows */ }

    return {
      plan: planName,
      planName: planName === PLAN ? null : planName.slice(PLAN.length + 2, -1),
      planExpiresAt,
      alertPct,
      quotas,
    };
  } catch (error) {
    return { message: `Kenari error: ${error.message}` };
  }
}
