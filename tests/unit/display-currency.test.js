import { describe, it, expect } from "vitest";

// Pure-logic checks for the display-currency port (9routerX
// web/src/lib/currency.ts + internal/handlers/dashboard/currency.go).
// Costs stay stored in USD; only the rendered amount converts.

describe("displayCurrency normalize", () => {
  it("clears unusable payloads (no code, no rates)", async () => {
    const { normalizeDisplayCurrency } = await import("../../src/shared/utils/displayCurrency.js");
    expect(normalizeDisplayCurrency(null)).toBeNull();
    expect(normalizeDisplayCurrency("idr")).toBeNull();
    expect(normalizeDisplayCurrency({ code: "rupiah", rates: { IDR: -5 } })).toBeNull();
    expect(normalizeDisplayCurrency({ rates: { IDR: "16400" } })).toBeNull();
  });

  it("keeps a valid code and rates, drops bad rows like the Go normalizer", async () => {
    const { normalizeDisplayCurrency } = await import("../../src/shared/utils/displayCurrency.js");
    const out = normalizeDisplayCurrency({
      code: "idr",
      rates: { IDR: 16400, eur: 0.92, jpy: "x", USD: 2e9, US: 5 },
      showBoth: true,
      updatedAt: "not-a-date",
    });
    expect(out).toEqual({ code: "IDR", rates: { EUR: 0.92, IDR: 16400 }, showBoth: true });
  });

  it("defaults showBoth to false on a legacy row and keeps a valid updatedAt", async () => {
    const { normalizeDisplayCurrency } = await import("../../src/shared/utils/displayCurrency.js");
    const stamp = "2026-12-19T00:00:00.000Z";
    expect(normalizeDisplayCurrency({ code: "IDR", rates: { IDR: 16400 }, updatedAt: stamp }))
      .toEqual({ code: "IDR", rates: { IDR: 16400 }, showBoth: false, updatedAt: stamp });
  });
});

describe("displayCurrency format", () => {
  it("is byte-identical to the old $ output for USD", async () => {
    const { formatCost } = await import("../../src/shared/utils/displayCurrency.js");
    const usd = { code: "USD", rates: {}, showBoth: false };
    expect(formatCost(1.5, usd)).toBe("$1.50");
    expect(formatCost(0, usd)).toBe("$0.00");
    expect(formatCost(1.5, null)).toBe("$1.50");
  });

  it("converts to IDR with the stored rate, seed fallback, and USD fallback", async () => {
    const { formatCost, convertFromUsd } = await import("../../src/shared/utils/displayCurrency.js");
    const idr = { code: "IDR", rates: { IDR: 16000 }, showBoth: false };
    expect(convertFromUsd(2, idr)).toBe(32000);
    expect(formatCost(2, idr)).toContain("32.000");
    // No stored rate and no seed for XXX → falls back to the USD form.
    expect(formatCost(2, { code: "XXX", rates: {}, showBoth: false })).toBe("$2.00");
    // Seed rate applies when the stored table has no IDR row.
    expect(convertFromUsd(1, { code: "IDR", rates: {}, showBoth: false })).toBe(16400);
  });

  it("shows both currencies when showBoth is on", async () => {
    const { formatCost } = await import("../../src/shared/utils/displayCurrency.js");
    const both = { code: "IDR", rates: { IDR: 16000 }, showBoth: true };
    const out = formatCost(2, both);
    expect(out).toContain("32.000");
    expect(out).toContain("($2.00)");
  });
});
