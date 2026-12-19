"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import PropTypes from "prop-types";
import Card from "@/shared/components/Card";
import Badge from "@/shared/components/Badge";
import ProviderIcon from "@/shared/components/ProviderIcon";
import { CardSkeleton } from "@/shared/components/Loading";
import useSettingsStore from "@/store/settingsStore";
import { formatCost, normalizeDisplayCurrency } from "@/shared/utils/displayCurrency.js";
import { parseQuotaData } from "../usage/components/ProviderLimits/utils";
import ActivityHeatmap from "./ActivityHeatmap";
import { AI_PROVIDERS } from "@/shared/constants/providers";

const fmtNum = (n) => new Intl.NumberFormat().format(n || 0);

function providerName(id) {
  return AI_PROVIDERS[id]?.name || id || "—";
}

function remainingPct(q) {
  if (q?.remainingPercentage !== undefined && q?.remainingPercentage !== null) {
    return Math.max(0, Math.min(100, Math.round(q.remainingPercentage)));
  }
  if (!q?.total) return null;
  return Math.max(0, Math.min(100, Math.round(((q.total - (q.used || 0)) / q.total) * 100)));
}

function planDate(value) {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

function resetLabel(value) {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  const diffMs = d.getTime() - Date.now();
  if (diffMs <= 0) return "segera reset";
  const mins = Math.round(diffMs / 60000);
  if (mins < 60) return `reset ${mins}m lagi`;
  const h = Math.floor(mins / 60);
  if (h < 24) return `reset ${h}j lagi`;
  return `reset ${Math.floor(h / 24)}h lagi`;
}

// Custom per-provider quota card for Ikhtisar. Data comes from the same
// /api/providers/client (active, usage-eligible connections) and
// /api/usage/[connectionId] + parseQuotaData endpoints the Quota Tracker
// page uses, but rendered here as compact cards — never the full
// ProviderLimits component (no filters/pagination/bulk actions).
function QuotaCard({ connection, quotaEntry, loading, error, onRefresh }) {
  const quotas = quotaEntry?.quotas || [];
  const planLabel = quotaEntry?.planName || quotaEntry?.plan || null;
  const planExpires = planDate(quotaEntry?.planExpiresAt);
  const accountLabel = connection.name?.trim() || connection.email?.trim() || connection.displayName?.trim() || null;

  const barColor = (pct) => (pct === null ? "bg-text-muted/40" : pct > 70 ? "bg-success" : pct >= 30 ? "bg-warning" : "bg-danger");

  return (
    <Card padding="md" className="flex min-w-0 flex-col gap-3">
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <ProviderIcon
            src={`/providers/${connection.provider}.png`}
            alt={providerName(connection.provider)}
            size={28}
            className="size-7 shrink-0 rounded-md object-contain"
            fallbackText={String(connection.provider || "?").slice(0, 2).toUpperCase()}
          />
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-text-main">{providerName(connection.provider)}</p>
            {accountLabel ? <p className="truncate text-xs text-text-muted">{accountLabel}</p> : null}
          </div>
        </div>
        <button
          type="button"
          onClick={() => onRefresh(connection)}
          disabled={loading}
          aria-label={`Muat ulang kuota ${providerName(connection.provider)}`}
          title="Muat ulang kuota"
          className="inline-flex size-7 shrink-0 items-center justify-center rounded-full text-text-muted transition-colors hover:bg-black/5 hover:text-text-main disabled:opacity-50 dark:hover:bg-white/5"
        >
          <span className={`material-symbols-outlined text-[16px] ${loading ? "animate-spin" : ""}`}>refresh</span>
        </button>
      </div>

      {planLabel || planExpires ? (
        <p className="text-[11px] text-text-muted">
          Plan {planLabel || "—"}{planExpires ? ` · berakhir ${planExpires}` : ""}
        </p>
      ) : null}

      {loading ? (
        <div className="space-y-2" aria-label="Memuat kuota">
          <div className="h-3 w-2/3 rounded bg-black/5 dark:bg-white/5 animate-pulse" />
          <div className="h-2 w-full rounded bg-black/5 dark:bg-white/5 animate-pulse" />
        </div>
      ) : error ? (
        <p className="text-xs text-danger">{error}</p>
      ) : quotas.length === 0 ? (
        <p className="text-xs text-text-muted">Tidak ada data kuota.</p>
      ) : (
        <div className="flex flex-col gap-2.5">
          {quotas.map((q, i) => {
            const pct = remainingPct(q);
            const unlimited = q?.unlimited === true || !q?.total;
            const reset = resetLabel(q?.resetAt);
            return (
              <div key={`${q?.name || "quota"}-${i}`} className="flex flex-col gap-1">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="min-w-0 truncate text-xs font-medium text-text-main">{q?.name || "Kuota"}</span>
                  <span className="shrink-0 text-xs font-semibold tabular-nums text-text-main">
                    {unlimited ? "Tak terbatas" : pct === null ? "—" : `${pct}% tersisa`}
                  </span>
                </div>
                {!unlimited ? (
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-black/5 dark:bg-white/10" role="img" aria-label={`${q?.name || "Kuota"} tersisa ${pct ?? "—"} persen`}>
                    <div className={`h-full rounded-full ${barColor(pct)}`} style={{ width: `${pct ?? 0}%` }} />
                  </div>
                ) : null}
                <p className="text-[11px] text-text-muted">
                  {unlimited ? "Tanpa batas" : `${fmtNum(q?.used)} / ${fmtNum(q?.total)}`}
                  {q?.isCreditBalance && q?.currency ? ` ${q.currency}` : ""}
                  {reset ? ` · ${reset}` : ""}
                </p>
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
}

QuotaCard.propTypes = {
  connection: PropTypes.shape({
    id: PropTypes.string.isRequired,
    provider: PropTypes.string.isRequired,
    name: PropTypes.string,
    email: PropTypes.string,
    displayName: PropTypes.string,
  }).isRequired,
  quotaEntry: PropTypes.object,
  loading: PropTypes.bool,
  error: PropTypes.string,
  onRefresh: PropTypes.func.isRequired,
};

function useOverviewQuota() {
  const [connections, setConnections] = useState([]);
  const [quotaData, setQuotaData] = useState({});
  const [loadingIds, setLoadingIds] = useState({});
  const [errorIds, setErrorIds] = useState({});
  const [loaded, setLoaded] = useState(false);

  const fetchQuota = useCallback(async (conn, { force = false } = {}) => {
    if (!conn?.id) return null;
    setLoadingIds((p) => ({ ...p, [conn.id]: true }));
    setErrorIds((p) => ({ ...p, [conn.id]: null }));
    try {
      const res = await fetch(`/api/usage/${conn.id}${force ? "?force=1" : ""}`, { cache: "no-store" });
      if (res.status === 404) return null;
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || res.statusText || "Gagal memuat kuota");
      }
      const data = await res.json();
      const entry = {
        quotas: parseQuotaData(conn.provider, data),
        plan: data.plan || null,
        planName: data.planName || null,
        planExpiresAt: data.planExpiresAt || null,
        message: data.message || null,
      };
      setQuotaData((p) => ({ ...p, [conn.id]: entry }));
      return entry;
    } catch (e) {
      setErrorIds((p) => ({ ...p, [conn.id]: e?.message || "Gagal memuat kuota" }));
      return null;
    } finally {
      setLoadingIds((p) => ({ ...p, [conn.id]: false }));
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/providers/client?page=1&pageSize=100&accountStatus=active&sort=priority", { cache: "no-store" });
        const data = res.ok ? await res.json() : { connections: [] };
        const list = Array.isArray(data.connections) ? data.connections.filter((c) => c?.isActive !== false) : [];
        if (cancelled) return;
        setConnections(list);
        setLoaded(true);
        await Promise.all(list.map((c) => fetchQuota(c)));
      } catch {
        if (!cancelled) { setConnections([]); setLoaded(true); }
      }
    })();
    return () => { cancelled = true; };
  }, [fetchQuota]);

  return { connections, quotaData, loadingIds, errorIds, loaded, fetchQuota };
}

function StatCard({ label, value, sub, tone = "text-text-main" }) {
  return (
    <Card className="flex min-w-0 flex-col gap-1 px-4 py-4">
      <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-text-muted">{label}</span>
      <span className={`truncate text-2xl font-semibold tabular-nums ${tone}`} title={value}>{value}</span>
      {sub ? <span className="text-xs text-text-muted">{sub}</span> : null}
    </Card>
  );
}

StatCard.propTypes = {
  label: PropTypes.string.isRequired,
  value: PropTypes.string.isRequired,
  sub: PropTypes.string,
  tone: PropTypes.string,
};

function LeaderboardCard({ title, rows, renderLabel, emptyText, currency }) {
  const fmtCost = (n) => formatCost(n || 0, currency);
  const max = rows.reduce((m, r) => Math.max(m, r.requests || 0), 0);
  return (
    <Card padding="none" className="flex min-w-0 flex-col overflow-hidden">
      <div className="flex items-center justify-between gap-2 px-4 py-3">
        <h2 className="text-sm font-semibold">{title}</h2>
      </div>
      {rows.length === 0 ? (
        <p className="px-4 pb-4 text-sm text-text-muted">{emptyText}</p>
      ) : (
        <ol className="flex flex-col pb-2">
          {rows.map((r, i) => {
            const share = max > 0 ? ((r.requests || 0) / max) * 100 : 0;
            return (
              <li key={i} className="flex items-center gap-3 px-4 py-2">
                <span className="w-5 shrink-0 text-center text-xs font-bold tabular-nums text-text-muted">{i + 1}</span>
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <div className="flex min-w-0 items-center gap-2">{renderLabel(r)}</div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-black/[0.06] dark:bg-white/[0.08]" aria-hidden="true">
                    <div className="h-full rounded-full bg-primary" style={{ width: `${share}%` }} />
                  </div>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-0.5">
                  <span className="text-sm font-semibold tabular-nums">{fmtNum(r.requests)}</span>
                  <span className="text-[11px] tabular-nums text-text-muted">{fmtCost(r.cost)}</span>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </Card>
  );
}

LeaderboardCard.propTypes = {
  title: PropTypes.string.isRequired,
  rows: PropTypes.arrayOf(PropTypes.object).isRequired,
  renderLabel: PropTypes.func.isRequired,
  emptyText: PropTypes.string.isRequired,
  currency: PropTypes.object,
};

export default function OverviewClient() {
  const settings = useSettingsStore((state) => state.settings);
  const currency = normalizeDisplayCurrency(settings?.displayCurrency);
  const fmtCost = (n) => formatCost(n || 0, currency);

  const [stats, setStats] = useState(null);
  const [cache, setCache] = useState(null);
  const [loading, setLoading] = useState(true);

  const { connections, quotaData, loadingIds, errorIds, loaded: quotaLoaded, fetchQuota } = useOverviewQuota();

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      fetch("/api/usage/stats?period=all").then((r) => (r.ok ? r.json() : null)).catch(() => null),
      fetch("/api/cache").then((r) => (r.ok ? r.json() : null)).catch(() => null),
    ]).then(([usage, cacheData]) => {
      if (cancelled) return;
      setStats(usage);
      setCache(cacheData);
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, []);

  const prompt = useMemo(() => stats?.totalPromptTokens || 0, [stats]);
  const cached = useMemo(() => stats?.totalCachedTokens || 0, [stats]);
  const completion = useMemo(() => stats?.totalCompletionTokens || 0, [stats]);
  const totalTokens = prompt + cached + completion;
  const costSaved = cache?.promptCache?.costSaved ?? 0;

  const modelLeaderboard = useMemo(
    () => Object.values(stats?.byModel || {}).sort((a, b) => (b.requests || 0) - (a.requests || 0)).slice(0, 5),
    [stats]
  );
  const providerLeaderboard = useMemo(
    () => Object.entries(stats?.byProvider || {}).map(([provider, v]) => ({ provider, ...v })).sort((a, b) => (b.requests || 0) - (a.requests || 0)).slice(0, 5),
    [stats]
  );

  if (loading) {
    return (
      <div className="flex flex-col gap-5">
        <CardSkeleton />
        <CardSkeleton />
      </div>
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2 sm:gap-4 lg:grid-cols-4">
        <StatCard
          label="Total Token"
          value={fmtNum(totalTokens)}
          sub={`Input ${fmtNum(prompt)} · Cache ${fmtNum(cached)} · Output ${fmtNum(completion)}`}
        />
        <StatCard label="Cost Terpakai" value={`~${fmtCost(stats?.totalCost || 0)}`} sub="Estimasi dari harga model" tone="text-warning" />
        <StatCard label="Cost Saved" value={fmtCost(costSaved)} sub="Dari upstream prompt cache" tone="text-success" />
        <StatCard label="Total Requests" value={fmtNum(stats?.totalRequests || 0)} sub="Sepanjang waktu" />
      </div>

      <section aria-label="Quota Tracker" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold tracking-tight">Quota Tracker</h2>
          <Link href="/dashboard/quota" className="text-xs font-medium text-text-muted hover:text-text-main">
            Halaman quota →
          </Link>
        </div>
        {!quotaLoaded ? (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <CardSkeleton />
            <CardSkeleton />
          </div>
        ) : connections.length === 0 ? (
          <Card padding="md" className="text-sm text-text-muted">
            Belum ada provider aktif yang bisa dilacak kuotanya. Hubungkan provider di halaman Provider.
          </Card>
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {connections.map((conn) => (
              <QuotaCard
                key={conn.id}
                connection={conn}
                quotaEntry={quotaData[conn.id]}
                loading={Boolean(loadingIds[conn.id])}
                error={errorIds[conn.id] || quotaData[conn.id]?.message || null}
                onRefresh={(c) => fetchQuota(c, { force: true })}
              />
            ))}
          </div>
        )}
      </section>

      <ActivityHeatmap />

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2 sm:gap-4">
        <LeaderboardCard
          title="Model Leaderboard"
          rows={modelLeaderboard}
          emptyText="Belum ada model yang dipakai."
          currency={currency}
          renderLabel={(r) => (
            <>
              <span className="min-w-0 truncate font-mono text-[13px]" title={r.rawModel}>{r.rawModel || "—"}</span>
              {r.provider ? <Badge variant="neutral" size="sm">{r.provider}</Badge> : null}
            </>
          )}
        />
        <LeaderboardCard
          title="Provider Leaderboard"
          rows={providerLeaderboard}
          emptyText="Belum ada provider yang dipakai."
          currency={currency}
          renderLabel={(r) => (
            <span className="min-w-0 truncate text-sm font-medium" title={providerName(r.provider)}>{providerName(r.provider)}</span>
          )}
        />
      </div>
    </div>
  );
}
