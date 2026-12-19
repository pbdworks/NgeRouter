"use client";

import { useEffect, useMemo, useState } from "react";
import PropTypes from "prop-types";
import Card from "@/shared/components/Card";
import { CardSkeleton } from "@/shared/components/Loading";
import Input from "@/shared/components/Input";
import { useCopyToClipboard } from "@/shared/hooks/useCopyToClipboard";
import useSettingsStore from "@/store/settingsStore";
import { formatCost, normalizeDisplayCurrency } from "@/shared/utils/displayCurrency.js";

const fmtPrice = (n, currency) => (n == null ? "—" : `${formatCost(n, currency)}/1M`);

function ProviderBadge({ alias }) {
  return (
    <span className="inline-flex items-center rounded-full border border-border bg-surface-2 px-2 py-0.5 font-mono text-[11px] text-text-muted">
      {alias}
    </span>
  );
}

ProviderBadge.propTypes = { alias: PropTypes.string.isRequired };

export default function ModelListClient() {
  const settings = useSettingsStore((state) => state.settings);
  const currency = normalizeDisplayCurrency(settings?.displayCurrency);
  const { copied, copy } = useCopyToClipboard(2000);

  const [models, setModels] = useState([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [providerFilter, setProviderFilter] = useState("");

  useEffect(() => {
    fetch("/api/models/catalog")
      .then((r) => (r.ok ? r.json() : { models: [] }))
      .then((d) => setModels(Array.isArray(d.models) ? d.models : []))
      .catch(() => setModels([]))
      .finally(() => setLoading(false));
  }, []);

  const providers = useMemo(() => [...new Set(models.flatMap((m) => m.providers))].sort(), [models]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return models.filter((m) => {
      if (providerFilter && !m.providers.includes(providerFilter)) return false;
      if (!q) return true;
      return m.model.toLowerCase().includes(q) || m.providers.some((p) => p.toLowerCase().includes(q));
    });
  }, [models, query, providerFilter]);

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Cari model atau provider…"
          aria-label="Cari model"
          className="flex-1"
        />
        <select
          value={providerFilter}
          onChange={(e) => setProviderFilter(e.target.value)}
          aria-label="Filter provider"
          className="lg-inset h-10 rounded-[10px] px-3 text-sm"
        >
          <option value="">Semua provider</option>
          {providers.map((p) => (
            <option key={p} value={p}>{p}</option>
          ))}
        </select>
      </div>

      {loading ? (
        <div className="flex flex-col gap-3"><CardSkeleton /><CardSkeleton /></div>
      ) : (
        <Card padding="none" className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-sm">
              <thead>
                <tr className="border-b border-border text-left text-[11px] uppercase tracking-[0.08em] text-text-muted">
                  <th className="px-4 py-3 font-semibold">Model</th>
                  <th className="px-4 py-3 font-semibold">Provider</th>
                  <th className="px-4 py-3 text-right font-semibold">Input /1M</th>
                  <th className="px-4 py-3 text-right font-semibold">Output /1M</th>
                  <th className="px-4 py-3 text-right font-semibold">Cached /1M</th>
                  <th className="px-4 py-3 font-semibold"><span className="sr-only">Salin</span></th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((m) => (
                  <tr key={m.model} className="border-b border-border-subtle last:border-b-0 hover:bg-white/35 dark:hover:bg-white/5">
                    <td className="px-4 py-3">
                      <span className="font-mono text-[13px] font-medium">{m.model}</span>
                      {m.name && m.name !== m.model ? <span className="block text-xs text-text-muted">{m.name}</span> : null}
                    </td>
                    <td className="px-4 py-3">
                      <span className="flex flex-wrap gap-1">
                        {m.providers.map((p) => <ProviderBadge key={p} alias={p} />)}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums">{fmtPrice(m.pricing?.input, currency)}</td>
                    <td className="px-4 py-3 text-right tabular-nums">{fmtPrice(m.pricing?.output, currency)}</td>
                    <td className="px-4 py-3 text-right tabular-nums">{fmtPrice(m.pricing?.cached, currency)}</td>
                    <td className="px-4 py-3 text-right">
                      <button
                        type="button"
                        aria-label={`Salin ${m.model}`}
                        onClick={() => copy(m.model, m.model)}
                        className="inline-flex size-7 items-center justify-center rounded-full text-text-muted hover:bg-black/5 hover:text-text-main dark:hover:bg-white/5"
                      >
                        <span className="material-symbols-outlined text-[16px]">{copied === m.model ? "check" : "content_copy"}</span>
                      </button>
                    </td>
                  </tr>
                ))}
                {filtered.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-10 text-center text-sm text-text-muted">
                      Tidak ada model yang cocok.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
          <p className="border-t border-border-subtle px-4 py-2.5 text-xs text-text-muted">
            {filtered.length} model · harga publik per 1M token (USD, atau mata uang tampilan aktif)
          </p>
        </Card>
      )}
    </div>
  );
}
