import { NextResponse } from "next/server";
import { getSettings, updateSettings } from "@/lib/localDb";
import { normalizeDisplayCurrency } from "@/shared/utils/displayCurrency.js";

export const dynamic = "force-dynamic";
export const revalidate = 0;

// Ported from 9routerX `HandleRefreshCurrencyRates`: read the live USD rates
// from a public, key-less provider and overlay them on the stored table. A
// code the provider does not publish keeps the rate the operator stored by
// hand, so a refresh is never a clear. Manual rates keep working when every
// provider is unreachable — a failure leaves the stored table untouched (502).
const RATE_SOURCES = [
  "https://open.er-api.com/v6/latest/USD",
  "https://api.frankfurter.app/latest?from=USD",
];
const RATE_TIMEOUT_MS = 8000;
const MAX_RATES = 24;
const CODE_PATTERN = /^[A-Z]{3}$/;

function normalizeCode(raw) {
  if (typeof raw !== "string") return "";
  const code = raw.trim().toUpperCase();
  return CODE_PATTERN.test(code) ? code : "";
}

function normalizeRequestedCodes(raw) {
  const codes = [];
  if (!Array.isArray(raw)) return codes;
  for (const candidate of raw) {
    const code = normalizeCode(candidate);
    if (!code || codes.includes(code)) continue;
    codes.push(code);
    if (codes.length >= MAX_RATES) break;
  }
  return codes;
}

function validRate(value) {
  if (typeof value !== "number") return null;
  if (!Number.isFinite(value) || value <= 0 || value > 1e9) return null;
  return value;
}

async function readRates(source, wanted) {
  const res = await fetch(source, {
    headers: { "User-Agent": "pbd.router" },
    signal: AbortSignal.timeout(RATE_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`unexpected status ${res.status}`);
  const payload = await res.json();
  const rates = {};
  for (const [key, value] of Object.entries(payload?.rates || {})) {
    const code = normalizeCode(key);
    if (!code || !wanted.has(code)) continue;
    const rate = validRate(value);
    if (rate !== null) rates[code] = rate;
  }
  return rates;
}

async function fetchRates(codes) {
  const wanted = new Set(codes);
  const attempts = [];
  for (const source of RATE_SOURCES) {
    try {
      const rates = await readRates(source, wanted);
      if (Object.keys(rates).length === 0) {
        attempts.push(`${source}: no requested currency in the response`);
        continue;
      }
      return { rates, source };
    } catch (error) {
      attempts.push(`${source}: ${error.message}`);
    }
  }
  throw new Error(`no rate provider answered (${attempts.join("; ")})`);
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "invalid JSON" }, { status: 400 });
    }
    const code = normalizeCode(body.code);
    if (!code) {
      return NextResponse.json(
        { error: "code must be a three-letter currency code" },
        { status: 400 }
      );
    }
    const codes = normalizeRequestedCodes(body.codes);
    if (codes.length === 0) {
      return NextResponse.json(
        { error: "codes must list at least one three-letter currency code" },
        { status: 400 }
      );
    }

    let fetched;
    try {
      fetched = await fetchRates(codes);
    } catch (error) {
      return NextResponse.json({ error: error.message }, { status: 502 });
    }
    const { rates, source } = fetched;

    const stored = normalizeDisplayCurrency((await getSettings()).displayCurrency);
    const showBoth =
      typeof body.showBoth === "boolean"
        ? body.showBoth
        : stored?.showBoth === true;

    // Overlay: stored manual rates survive for codes the provider did not
    // publish; fetched rates overwrite codes both tables carry. Stored codes
    // keep priority in the cap so a new code cannot evict a manual rate.
    const merged = { ...(stored?.rates || {}) };
    for (const rateCode of Object.keys(rates).sort()) {
      if (!(rateCode in merged) && Object.keys(merged).length >= MAX_RATES) continue;
      merged[rateCode] = rates[rateCode];
    }
    const normalizedMerged = normalizeDisplayCurrency({ code, rates: merged, showBoth });
    const payload = {
      code,
      rates: normalizedMerged?.rates || {},
      showBoth,
      updatedAt: new Date().toISOString(),
    };
    const settings = await updateSettings({ displayCurrency: payload });

    const ratesStored = Object.keys(rates).filter(
      (rateCode) => rateCode in payload.rates
    ).length;
    const ratesMissing = codes.filter((requested) => !(requested in rates));

    return NextResponse.json({
      source,
      ratesStored,
      ratesMissing,
      displayCurrency: settings.displayCurrency,
    });
  } catch (error) {
    console.log("Error refreshing currency rates:", error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
