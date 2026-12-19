"use client";

import Card from "@/shared/components/Card";
import Badge from "@/shared/components/Badge";
import useSettingsStore from "@/store/settingsStore";
import { formatCost, normalizeDisplayCurrency } from "@/shared/utils/displayCurrency.js";
import { fmtTokensCompact } from "./CostChartCard";

const nf = (n) => new Intl.NumberFormat().format(n || 0);
const pct = (v) => (v == null || !Number.isFinite(v) ? "—" : `${v.toFixed(1).replace(".", ",")}%`);

export default function ModelBreakdown({ stats }) {
  const settings = useSettingsStore((state) => state.settings);
  const currency = normalizeDisplayCurrency(settings?.displayCurrency);
  const fmtCost = (n) => formatCost(n || 0, currency);

  const rows = Object.values(stats?.byModel || {}).sort((a, b) => (b.requests || 0) - (a.requests || 0));
  const totalRequests = stats?.totalRequests || 0;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2 px-1">
        <h2 className="text-base font-semibold text-text-main">Rincian per Model</h2>
        <span className="text-xs text-text-muted">Porsi permintaan · token · cache hit per model</span>
      </div>

      <Card padding="none" className="overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[860px] text-sm">
            <thead>
              <tr className="border-b border-black/5 dark:border-white/5">
                <th className="p-4 text-left text-[11px] font-semibold uppercase tracking-wider text-text-muted">Model</th>
                <th className="p-4 text-left text-[11px] font-semibold uppercase tracking-wider text-text-muted">Provider</th>
                <th className="p-4 text-right text-[11px] font-semibold uppercase tracking-wider text-text-muted">Permintaan</th>
                <th className="p-4 text-left text-[11px] font-semibold uppercase tracking-wider text-text-muted">Porsi</th>
                <th className="p-4 text-right text-[11px] font-semibold uppercase tracking-wider text-text-muted">Token In</th>
                <th className="p-4 text-right text-[11px] font-semibold uppercase tracking-wider text-text-muted">Token Out</th>
                <th className="p-4 text-right text-[11px] font-semibold uppercase tracking-wider text-text-muted">Token Cache</th>
                <th className="p-4 text-right text-[11px] font-semibold uppercase tracking-wider text-text-muted">Cache Hit</th>
                <th className="p-4 text-right text-[11px] font-semibold uppercase tracking-wider text-text-muted">Cost</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan="9" className="p-8 text-center text-text-muted">Belum ada penggunaan tercatat.</td>
                </tr>
              ) : (
                rows.map((m, i) => {
                  const share = totalRequests > 0 ? (m.requests / totalRequests) * 100 : 0;
                  const hit = m.promptTokens > 0 ? (m.cachedTokens / m.promptTokens) * 100 : null;
                  return (
                    <tr key={i} className="border-b border-black/5 last:border-b-0 hover:bg-black/[0.02] dark:border-white/5 dark:hover:bg-white/[0.02]">
                      <td className="max-w-[240px] truncate p-4 font-mono text-[13px] text-text-main" title={m.rawModel}>{m.rawModel}</td>
                      <td className="p-4"><Badge variant="neutral" size="sm">{m.provider || "—"}</Badge></td>
                      <td className="p-4 text-right tabular-nums text-text-main">{nf(m.requests)}</td>
                      <td className="p-4">
                        <div className="flex min-w-[130px] flex-col gap-1.5">
                          <div className="h-1.5 overflow-hidden rounded-full bg-black/[0.06] dark:bg-white/[0.08]">
                            <div className="h-full rounded-full bg-primary" style={{ width: `${Math.min(share, 100)}%` }} />
                          </div>
                          <span className="text-xs tabular-nums text-text-muted">{pct(share)} dari total</span>
                        </div>
                      </td>
                      <td className="p-4 text-right tabular-nums text-text-main" title={nf(m.promptTokens)}>{fmtTokensCompact(m.promptTokens)}</td>
                      <td className="p-4 text-right tabular-nums text-text-main" title={nf(m.completionTokens)}>{fmtTokensCompact(m.completionTokens)}</td>
                      <td className="p-4 text-right tabular-nums text-text-main" title={nf(m.cachedTokens)}>{fmtTokensCompact(m.cachedTokens)}</td>
                      <td className={`p-4 text-right tabular-nums font-semibold ${hit != null && hit >= 50 ? "text-emerald-500" : "text-text-muted"}`}>{pct(hit)}</td>
                      <td className="p-4 text-right tabular-nums text-text-main">{fmtCost(m.cost)}</td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
