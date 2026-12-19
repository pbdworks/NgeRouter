"use client";

import { useState, useEffect, useMemo } from "react";
import Card from "@/shared/components/Card";
import useSettingsStore from "@/store/settingsStore";
import { formatCost, normalizeDisplayCurrency } from "@/shared/utils/displayCurrency.js";
import { cn } from "@/shared/utils/cn";

const nf = (n) => new Intl.NumberFormat().format(n || 0);

const MONTHS_ID = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];

function dateKey(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function shiftDays(d, n) {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
}

// Heatmap rewritten from scratch (the previous ActivityHeatmap component was
// only ever imported by the old UsageStats and was deleted with it; no copy
// survives in git HEAD or the build-24 tarball). Contract matches the
// previous one: fetches /api/usage/chart?period=all internally, Mon–Sun
// week columns, Tokens/Cost toggle.
export default function ActivityHeatmap() {
  const [daily, setDaily] = useState([]);
  const [loading, setLoading] = useState(true);
  const [mode, setMode] = useState("tokens");
  const [hover, setHover] = useState(null);
  const settings = useSettingsStore((state) => state.settings);
  const currency = normalizeDisplayCurrency(settings?.displayCurrency);
  const fmtCost = (n) => formatCost(n || 0, currency);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/usage/chart?period=all")
      .then((r) => (r.ok ? r.json() : []))
      .then((d) => { if (!cancelled) setDaily(Array.isArray(d) ? d : []); })
      .catch(() => { if (!cancelled) setDaily([]); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, []);

  const { weeks, maxToken, maxCost } = useMemo(() => {
    const map = new Map();
    for (const d of daily) if (d?.date) map.set(d.date, d);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    // Monday of current week
    const dow = (today.getDay() + 6) % 7;
    const start = shiftDays(today, -dow - 7 * 15);
    const weeksArr = [];
    let mTok = 0, mCost = 0;
    for (const d of daily) {
      mTok = Math.max(mTok, d.tokens || 0);
      mCost = Math.max(mCost, d.cost || 0);
    }
    for (let w = 0; w < 16; w++) {
      const week = [];
      for (let i = 0; i < 7; i++) {
        const day = shiftDays(start, w * 7 + i);
        const key = dateKey(day);
        const entry = map.get(key);
        week.push({
          date: key,
          label: `${day.getDate()} ${MONTHS_ID[day.getMonth()]}`,
          tokens: entry?.tokens || 0,
          cost: entry?.cost || 0,
          requests: entry?.requests || 0,
          future: day > today,
        });
      }
      weeksArr.push(week);
    }
    return { weeks: weeksArr, maxToken: mTok, maxCost: mCost };
  }, [daily]);

  const cellClass = (cell) => {
    if (cell.future) return "bg-transparent";
    const v = mode === "tokens" ? cell.tokens : cell.cost;
    const max = mode === "tokens" ? maxToken : maxCost;
    if (!v || !max) return "bg-black/[0.06] dark:bg-white/[0.07]";
    const ratio = v / max;
    if (ratio <= 0.25) return "bg-primary/25 dark:bg-white/20";
    if (ratio <= 0.5) return "bg-primary/45 dark:bg-white/40";
    if (ratio <= 0.75) return "bg-primary/65 dark:bg-white/60";
    return "bg-primary dark:bg-white";
  };

  if (loading) {
    return (
      <Card padding="md" className="flex min-w-0 flex-col gap-3">
        <div className="text-sm font-semibold">Aktivitas</div>
        <div className="text-sm text-text-muted">Memuat heatmap…</div>
      </Card>
    );
  }

  const hoverText = hover
    ? `${hover.label}: ${mode === "tokens" ? `${nf(hover.tokens)} token · ${nf(hover.requests)} request` : `${fmtCost(hover.cost)} · ${nf(hover.requests)} request`}`
    : "Arahkan kursor ke sel untuk detail";

  return (
    <Card padding="md" className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-text-main">Aktivitas</h2>
        <div className="flex items-center gap-1 rounded-full lg-inset p-1" role="group" aria-label="Mode heatmap">
          {[
            { value: "tokens", label: "Token" },
            { value: "cost", label: "Cost" },
          ].map((m) => (
            <button
              key={m.value}
              type="button"
              aria-pressed={mode === m.value}
              onClick={() => setMode(m.value)}
              className={cn(
                "rounded-full px-3 py-1 text-xs font-medium transition-colors",
                mode === m.value ? "bg-white text-black shadow-sm dark:bg-white dark:text-black" : "text-text-muted hover:text-text-main"
              )}
            >
              {m.label}
            </button>
          ))}
        </div>
      </div>

      <div className="overflow-x-auto pb-1">
        <div className="flex min-w-[560px] gap-[3px]" role="img" aria-label={`Heatmap aktivitas harian (${mode === "tokens" ? "token" : "cost"}) 16 minggu terakhir`}>
          {weeks.map((week, wi) => (
            <div key={wi} className="flex flex-1 flex-col gap-[3px]">
              {week.map((cell) => (
                <button
                  key={cell.date}
                  type="button"
                  disabled={cell.future}
                  onMouseEnter={() => setHover(cell)}
                  onFocus={() => setHover(cell)}
                  onMouseLeave={() => setHover(null)}
                  onBlur={() => setHover(null)}
                  title={`${cell.label}: ${nf(cell.tokens)} token · ${fmtCost(cell.cost)}`}
                  aria-label={`${cell.label}: ${nf(cell.tokens)} token, ${fmtCost(cell.cost)}, ${nf(cell.requests)} request`}
                  className={cn("aspect-square w-full rounded-[3px] transition-opacity hover:opacity-80 focus:outline-none focus:ring-2 focus:ring-primary/50", cellClass(cell))}
                />
              ))}
            </div>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-text-muted">
        <span className="tabular-nums" aria-live="polite">{hoverText}</span>
        <span className="flex items-center gap-1.5">
          Lebih sedikit
          {[0, 1, 2, 3, 4].map((lvl) => (
            <span key={lvl} className={cn("size-2.5 rounded-[3px]", cellClass({ tokens: lvl === 0 ? 0 : (maxToken || 1) * (lvl / 4), cost: lvl === 0 ? 0 : (maxCost || 1) * (lvl / 4), future: false }))} />
          ))}
          Lebih banyak
        </span>
      </div>
    </Card>
  );
}
