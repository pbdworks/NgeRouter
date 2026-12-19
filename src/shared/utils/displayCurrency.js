// Display currency for every cost surface — ported from 9routerX
// `web/src/lib/currency.ts` + `internal/handlers/dashboard/currency.go`.
// Costs are always measured and stored in USD (open-sse/providers/pricing.js);
// this module only decides how they are shown: the code, the rate table the
// operator keeps in Settings, and locale-aware formatting.

export const CURRENCY_CATALOG = [
  { code: "USD", label: "US Dollar", locale: "en-US", decimals: 2 },
  { code: "IDR", label: "Indonesian Rupiah", locale: "id-ID", decimals: 0 },
  { code: "EUR", label: "Euro", locale: "de-DE", decimals: 2 },
  { code: "SGD", label: "Singapore Dollar", locale: "en-SG", decimals: 2 },
  { code: "MYR", label: "Malaysian Ringgit", locale: "ms-MY", decimals: 2 },
  { code: "JPY", label: "Japanese Yen", locale: "ja-JP", decimals: 0 },
  { code: "CNY", label: "Chinese Yuan", locale: "zh-CN", decimals: 2 },
  { code: "INR", label: "Indian Rupee", locale: "en-IN", decimals: 2 },
  { code: "GBP", label: "Pound Sterling", locale: "en-GB", decimals: 2 },
  { code: "AUD", label: "Australian Dollar", locale: "en-AU", decimals: 2 },
  { code: "PHP", label: "Philippine Peso", locale: "en-PH", decimals: 2 },
  { code: "THB", label: "Thai Baht", locale: "th-TH", decimals: 2 },
  { code: "VND", label: "Vietnamese Dong", locale: "vi-VN", decimals: 0 },
];

// Seed rates, one USD in each catalog currency. They are a starting point the
// operator edits in Settings (or refreshes from a public provider), not a
// source of truth: a rate missing everywhere falls back to USD display.
export const DEFAULT_RATES = {
  USD: 1,
  IDR: 16400,
  EUR: 0.92,
  SGD: 1.34,
  MYR: 4.7,
  JPY: 151,
  CNY: 7.2,
  INR: 84,
  GBP: 0.79,
  AUD: 1.52,
  PHP: 58,
  THB: 36,
  VND: 25400,
};

export const DEFAULT_DISPLAY_CURRENCY = {
  code: "USD",
  rates: DEFAULT_RATES,
  showBoth: false,
};

const CODE_PATTERN = /^[A-Z]{3}$/;
const MAX_RATES = 24;

export function currencyOption(code) {
  const found = CURRENCY_CATALOG.find((option) => option.code === code);
  if (found) return found;
  return { code, label: code, locale: "en-US", decimals: 2 };
}

function normalizeCode(raw) {
  if (typeof raw !== "string") return "";
  const code = raw.trim().toUpperCase();
  return CODE_PATTERN.test(code) ? code : "";
}

function normalizeRate(candidate) {
  if (typeof candidate !== "number") return null;
  if (!Number.isFinite(candidate) || candidate <= 0 || candidate > 1e9) return null;
  return candidate;
}

/**
 * Coerces a stored value into a usable setting (server-side mirror of the Go
 * normalizer). Returns null when there is no usable code and no usable rate,
 * which callers treat as "clear the setting".
 */
export function normalizeDisplayCurrency(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const code = normalizeCode(value.code);

  const rates = {};
  if (value.rates && typeof value.rates === "object") {
    const valid = {};
    for (const [key, candidate] of Object.entries(value.rates)) {
      const rateCode = normalizeCode(key);
      if (!rateCode) continue;
      const rate = normalizeRate(candidate);
      if (rate === null) continue;
      if (!(rateCode in valid)) valid[rateCode] = rate;
    }
    // Cap after sorting, so which codes survive does not depend on key order.
    for (const rateCode of Object.keys(valid).sort().slice(0, MAX_RATES)) {
      rates[rateCode] = valid[rateCode];
    }
  }

  if (!code && Object.keys(rates).length === 0) return null;
  const out = {
    code: code || "USD",
    rates,
    showBoth: typeof value.showBoth === "boolean" ? value.showBoth : false,
  };
  if (typeof value.updatedAt === "string" && !Number.isNaN(Date.parse(value.updatedAt))) {
    out.updatedAt = value.updatedAt;
  }
  return out;
}

/** The rate for a code: stored first, then the seed, then nothing. */
export function rateFor(code, currency) {
  if (code === "USD") return 1;
  const stored = currency?.rates?.[code];
  if (typeof stored === "number" && Number.isFinite(stored) && stored > 0) return stored;
  const seeded = DEFAULT_RATES[code];
  if (typeof seeded === "number" && seeded > 0) return seeded;
  return null;
}

/** Converts a USD amount, or null when no rate is known for the code. */
export function convertFromUsd(usd, currency) {
  const rate = rateFor(currency?.code, currency);
  if (rate === null) return null;
  return usd * rate;
}

/** The USD form every existing surface used: `$` and a fixed number of digits. */
export function formatUsd(usd, decimals = 2) {
  return "$" + (Number.isFinite(usd) ? usd : 0).toFixed(decimals);
}

/** A converted amount, grouped and symbolised the way its locale writes it. */
export function formatAmount(amount, code) {
  const option = currencyOption(code);
  const value = Number.isFinite(amount) ? amount : 0;
  try {
    return new Intl.NumberFormat(option.locale, {
      style: "currency",
      currency: option.code,
      minimumFractionDigits: option.decimals,
      maximumFractionDigits: option.decimals,
    }).format(value);
  } catch {
    return `${formatUsd(value, option.decimals)} ${code}`;
  }
}

/**
 * The amount a cost surface renders. With USD selected this is byte-identical
 * to the previous `$0.00` output; with `showBoth` on, the converted amount
 * leads and the USD figure follows.
 */
export function formatCost(usd, currency, decimals = 2) {
  const amount = Number.isFinite(usd) ? usd : 0;
  if (!currency || currency.code === "USD") return formatUsd(amount, decimals);
  const converted = convertFromUsd(amount, currency);
  if (converted === null) return formatUsd(amount, decimals);
  const primary = formatAmount(converted, currency.code);
  return currency.showBoth ? `${primary} (${formatUsd(amount, decimals)})` : primary;
}

/** A one-line summary of where the rates stand, for the settings panel. */
export function describeRates(currency) {
  const codes = Object.keys(currency.rates || {}).length;
  const noun = `rate${codes === 1 ? "" : "s"}`;
  if (!currency.updatedAt) return `${codes} ${noun} set manually`;
  const when = new Date(currency.updatedAt);
  if (Number.isNaN(when.getTime())) return `${codes} ${noun}`;
  return `${codes} ${noun} refreshed ${when.toLocaleString()}`;
}

/** The line the panel shows after a refresh. */
export function describeRefreshRates(stored, missing, host) {
  const base = `Refreshed ${stored} rates from ${host}.`;
  if (!missing.length) return base;
  return `${base} ${missing.join(", ")} kept at your manual rate.`;
}
