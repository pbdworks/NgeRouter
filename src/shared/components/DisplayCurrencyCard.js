"use client";

import { useState } from "react";
import Card from "@/shared/components/Card";
import { Button } from "@/shared/components";
import useSettingsStore from "@/store/settingsStore";
import {
  CURRENCY_CATALOG,
  DEFAULT_DISPLAY_CURRENCY,
  DEFAULT_RATES,
  describeRates,
  describeRefreshRates,
  normalizeDisplayCurrency,
} from "@/shared/utils/displayCurrency.js";

// Display-currency panel (ported from 9routerX Settings): pick the currency
// every cost surface renders in, edit the USD rate table, or pull today's
// rates from a public provider.
export default function DisplayCurrencyCard() {
  const patchSettings = useSettingsStore((state) => state.patchSettings);
  const settings = useSettingsStore((state) => state.settings);
  const currency = normalizeDisplayCurrency(settings?.displayCurrency) || DEFAULT_DISPLAY_CURRENCY;
  const [drafts, setDrafts] = useState(null);
  const [saving, setSaving] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [message, setMessage] = useState("");

  const rateDrafts =
    drafts ||
    Object.fromEntries(
      CURRENCY_CATALOG.map((option) => [
        option.code,
        String(currency.rates[option.code] ?? DEFAULT_RATES[option.code] ?? ""),
      ])
    );

  const parseDrafts = () => {
    const rates = {};
    for (const [code, raw] of Object.entries(rateDrafts)) {
      const value = Number(raw);
      if (raw !== "" && Number.isFinite(value) && value > 0) rates[code] = value;
    }
    return rates;
  };

  const save = async (code, showBoth) => {
    setSaving(true);
    setMessage("");
    try {
      const updated = await patchSettings({
        displayCurrency: { code, rates: parseDrafts(), showBoth },
      });
      if (!updated) throw new Error("Failed to save display currency");
      setDrafts(null);
      const saved = normalizeDisplayCurrency(updated.displayCurrency) || DEFAULT_DISPLAY_CURRENCY;
      setMessage(
        `Display currency saved: ${saved.code} · 1 USD = ${saved.rates[saved.code] ?? "—"} ${saved.code}`
      );
    } catch (error) {
      setMessage(error.message || "Failed to save display currency");
    } finally {
      setSaving(false);
    }
  };

  const refreshToday = async () => {
    setRefreshing(true);
    setMessage("");
    try {
      const response = await fetch("/api/settings/currency/refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          code: currency.code,
          showBoth: currency.showBoth,
          codes: CURRENCY_CATALOG.map((option) => option.code),
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
      await useSettingsStore.getState().fetchSettings({ force: true });
      setDrafts(null);
      setMessage(
        describeRefreshRates(data.ratesStored || 0, data.ratesMissing || [], data.source || "rate provider")
      );
    } catch (error) {
      setMessage(error.message || "Failed to fetch today's rates");
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <Card className="p-6">
      <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
        <div>
          <h2 className="text-xl font-semibold">Display Currency</h2>
          <p className="text-sm text-text-muted mt-1">
            Costs are stored in USD and shown in the selected currency. Change the
            currency here, edit the rates, or fetch today&apos;s exchange rates.
          </p>
          <p className="text-sm text-text-muted mt-1">{describeRates(currency)}</p>
        </div>
        <Button icon="refresh" onClick={refreshToday} loading={refreshing}>
          Fetch today&apos;s rates
        </Button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <label className="block">
          <span className="text-sm font-medium">Currency</span>
          <select
            value={currency.code}
            onChange={(event) => save(event.target.value, currency.showBoth)}
            disabled={saving}
            className="mt-1 w-full rounded-md border border-border-subtle bg-surface-2 px-3 py-2 text-sm"
          >
            {CURRENCY_CATALOG.map((option) => (
              <option key={option.code} value={option.code}>
                {option.code} — {option.label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2 pt-6">
          <input
            type="checkbox"
            checked={currency.showBoth}
            onChange={(event) => save(currency.code, event.target.checked)}
            disabled={saving}
          />
          <span className="text-sm">Also show USD next to the converted amount</span>
        </label>
      </div>

      <div className="mt-5">
        <h3 className="text-sm font-semibold mb-2">Exchange rates (1 USD =)</h3>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
          {CURRENCY_CATALOG.map((option) => (
            <label key={option.code} className="block">
              <span className="text-xs uppercase tracking-wide text-text-muted">{option.code}</span>
              <input
                type="number"
                min="0"
                step="any"
                inputMode="decimal"
                value={rateDrafts[option.code] ?? ""}
                onChange={(event) => setDrafts({ ...rateDrafts, [option.code]: event.target.value })}
                onBlur={() => save(currency.code, currency.showBoth)}
                disabled={saving}
                className="mt-1 w-full rounded-md border border-border-subtle bg-surface-2 px-2 py-1.5 text-sm tabular-nums"
              />
            </label>
          ))}
        </div>
      </div>

      {message && <p className="mt-4 text-sm text-text-muted">{message}</p>}
    </Card>
  );
}
