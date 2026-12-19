"use client";

import { useState, useEffect, useCallback } from "react";
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Cell,
} from "recharts";
import Card from "@/shared/components/Card";
import useSettingsStore from "@/store/settingsStore";
import { formatCost, normalizeDisplayCurrency } from "@/shared/utils/displayCurrency.js";
import { cn } from "@/shared/utils/cn";

const nf = (n) => new Intl.NumberFormat().format(n || 0);
const pct = (v) => (v == null || !Number.isFinite(v) ? "—" : `${v.toFixed(1).replace(".", ",")}%`);
const pct0 = (v) => (v == null || !Number.isFinite(v) ? "—" : `${Math.round(v)}%`);

function fmtResponseTime(ms) {
  if (ms == null || !Number.isFinite(ms)) return "—";
  if (ms >= 1000) return `${(ms / 1000).toFixed(1).replace(".", ",")}s`;
  return `${Math.round(ms)}ms`;
}

// Compact Indonesian token format: 121,1Jt / 4,7rb / 842.
export function fmtTokensCompact(n) {
  const num = Number(n) || 0;
  if (num >= 1e12) return `${(num / 1e12).toFixed(1).replace(".", ",")}T`;
  if (num >= 1e9) return `${(num / 1e9).toFixed(1).replace(".", ",")}M`;
  if (num >= 1e6) return `${(num / 1e6).toFixed(1).replace(".", ",")}Jt`;
  if (num >= 1e3) return `${(num / 1e3).toFixed(1).replace(".", ",")}rb`;
  return String(Math.round(num));
}

const MODES = [
  { value: "cost", label: "Cost", title: "Cost per Hari" },
  { value: "tokens", label: "Token", title: "Token per Hari" },
  { value: "requests", label: "Request", title: "Request per Hari" },
];

export default function CostChartCard({ stats, period = "all" }) {
  const [data, setData] = useState([]);
  const [loading, setLoading] = useState(true);
  const [mode, setMode] = useState("cost");
  const settings = useSettingsStore((state) => state.settings);
  const currency = normalizeDisplayCurrency(settings?.displayCurrency);
  const fmtCost = (n) => formatCost(n || 0, currency, (n || 0) < 1 ? 4 : 2);

  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/usage/chart?period=${period}`);
      if (res.ok) setData(await res.json());
    } catch (e) {
      console.error("Failed to fetch chart data:", e);
    } finally {
      setLoading(false);
    }
  }, [period]);

  useEffect(() => { fetchData(); }, [fetchData]);

  const totalTokens = (stats?.totalPromptTokens || 0) + (stats?.totalCompletionTokens || 0) + (stats?.totalCachedTokens || 0);
  const cacheHit = stats?.totalPromptTokens > 0 ? (stats.totalCachedTokens / stats.totalPromptTokens) * 100 : null;
  const failedPct = stats?.totalRequests > 0 ? ((stats.failedRequests || 0) / stats.totalRequests) * 100 : null;

  const fmtAxis = (v) => (mode === "cost" ? fmtCost(v) : mode === "tokens" ? fmtTokensCompact(v) : nf(v));
  const fmtTip = (v) => (mode === "cost" ? fmtCost(v) : mode === "tokens" ? `${nf(v)} token` : `${nf(v)} request`);
  const active = MODES.find((m) => m.value === mode);

  const cells = [
    { label: "Request", value: nf(stats?.totalRequests) },
    { label: "Failed", value: stats?.failedRequests > 0 ? pct(failedPct) : nf(stats?.failedRequests) },
    { label: "Response Time", value: fmtResponseTime(stats?.avgResponseTimeMs) },
    { label: "Token", value: fmtTokensCompact(totalTokens), title: nf(totalTokens) },
    { label: "Cache Hit", value: pct0(cacheHit), tone: "text-emerald-500" },
  ];

  return (
    <Card padding="none" className="overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 pb-3 pt-4">
        <h2 className="text-base font-semibold text-text-main">{active.title}</h2>
        <div className="flex items-center gap-1 rounded-lg lg-inset p-1" role="group" aria-label="Metrik chart">
          {MODES.map((m) => (
            <button
              key={m.value}
              type="button"
              aria-pressed={mode === m.value}
              onClick={() => setMode(m.value)}
              className={cn(
                "rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
                mode === m.value ? "bg-white text-black shadow-sm dark:bg-white dark:text-black" : "text-text-muted hover:text-text-main"
              )}
            >
              {m.label}
            </button>
          ))}
        </div>
      </div>

      <div className="px-2 pb-3 sm:px-3">
        {loading ? (
          <div className="flex h-72 items-center justify-center text-sm text-text-muted">Memuat…</div>
        ) : data.length === 0 ? (
          <div className="flex h-72 items-center justify-center text-sm text-text-muted">Tidak ada data pada periode ini</div>
        ) : (
          <ResponsiveContainer width="100%" height={300}>
            <BarChart data={data} margin={{ top: 12, right: 8, left: 0, bottom: 0 }} barCategoryGap="30%">
              <defs>
                <linearGradient id="barFade" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#fff" stopOpacity={1} />
                  <stop offset="100%" stopColor="#fff" stopOpacity={0.25} />
                </linearGradient>
              </defs>
              <CartesianGrid vertical={false} stroke="var(--color-border)" strokeDasharray="3 3" strokeOpacity={0.6} />
              <XAxis
                dataKey="label"
                tick={{ fontSize: 11, fill: "currentColor", fillOpacity: 0.55 }}
                tickLine={false}
                axisLine={false}
                interval="preserveStartEnd"
              />
              <YAxis
                tick={{ fontSize: 11, fill: "currentColor", fillOpacity: 0.55 }}
                tickLine={false}
                axisLine={false}
                tickFormatter={fmtAxis}
                width={64}
              />
              <Tooltip
                cursor={{ fill: "rgba(128,128,128,0.1)" }}
                contentStyle={{
                  backgroundColor: "var(--color-surface)",
                  border: "1px solid var(--color-border)",
                  borderRadius: "12px",
                  boxShadow: "var(--lg-shadow)",
                  fontSize: "12px",
                  color: "var(--color-text-main)",
                }}
                itemStyle={{ color: "var(--color-text-main)" }}
                labelStyle={{ color: "var(--color-text-main)", fontWeight: 600 }}
                formatter={(value) => [fmtTip(value), active.label]}
                labelFormatter={(label, payload) => payload?.[0]?.payload?.date || label}
              />
              <Bar dataKey={mode} radius={[4, 4, 0, 0]} maxBarSize={34}>
                {data.map((d, i) => (
                  <Cell key={i} fill={d[mode] > 0 ? "url(#barFade)" : "currentColor"} fillOpacity={d[mode] > 0 ? 1 : 0.12} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        )}
      </div>

      <div className="grid grid-cols-2 border-t border-black/5 dark:border-white/5 sm:grid-cols-5" aria-label="Statistik ringkasan">
        {cells.map((c, i) => (
          <div
            key={c.label}
            className={`px-5 py-4 ${i > 0 ? "border-l border-black/5 dark:border-white/5" : ""} ${i === 2 ? "max-sm:col-span-2 max-sm:border-l-0 max-sm:border-t max-sm:border-black/5 max-sm:dark:border-white/5" : ""}`}
          >
            <div className="text-xs font-medium text-text-muted">{c.label}</div>
            <div className={`mt-1 text-xl font-bold tabular-nums text-text-main ${c.tone || ""}`} title={c.title}>{c.value}</div>
          </div>
        ))}
      </div>
    </Card>
  );
}
