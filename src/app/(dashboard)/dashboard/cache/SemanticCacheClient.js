"use client";

import { useCallback, useEffect, useState } from "react";
import Card from "@/shared/components/Card";
import Button from "@/shared/components/Button";
import Badge from "@/shared/components/Badge";
import useSettingsStore from "@/store/settingsStore";
import { formatCost, normalizeDisplayCurrency } from "@/shared/utils/displayCurrency.js";

function pct(v) {
  if (v == null || Number.isNaN(v)) return "—";
  return `${(v * 100).toFixed(1)}%`;
}

const MISS_COMPONENT_LABELS = {
  identity: "Identity (owner/session)",
  model: "Model",
  system: "System prompt",
  tools: "Tools",
  history: "History",
  params: "Params (temp/top_p/dll.)",
};

const MISS_SUBREASON_LABELS = {
  toolCallIds: "Hanya beda id tool-call (tool_calls[].id / tool_call_id / call_id)",
  nullVsAbsent: "Hanya beda field null vs tidak dikirim",
  toolsOrder: "Tools sama, urutan saja berbeda",
  historyGrew: "Percakapan bertambah satu turn (history lama adalah prefix)",
  historyPrefixChanged: "History berubah di tengah (bukan sekadar bertambah)",
  lastUserDiffers: "Prefix sama, pesan terakhir berubah",
};

function MissDiffCard({ missDiff }) {
  const analyzed = missDiff?.analyzed ?? 0;
  const byComponent = missDiff?.byComponent || {};
  const bySubReason = missDiff?.bySubReason || {};
  const topComponents = Object.entries(byComponent)
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1]);
  const topSubReasons = Object.entries(bySubReason)
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1]);

  return (
    <Card padding="none" className="overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 px-5 pb-2 pt-4">
        <h2 className="text-base font-semibold text-text-main">Miss diagnostics</h2>
        <Badge variant="neutral" size="sm">
          {analyzed.toLocaleString()} miss teranalisis{missDiff?.noCandidate ? ` · ${missDiff.noCandidate.toLocaleString()} tanpa kandidat` : ""}
        </Badge>
      </div>
      <p className="px-5 pb-3 text-xs text-text-muted">
        Mengapa lookup text{`'`}s meleset: pada setiap miss, komponen request saat ini dibandingkan dengan entry tersimpan terdekat (owner + lane sama).
        Komponen = identity · model · system · tools · history · params, ditambah sub-alasan struktural.
      </p>
      {analyzed === 0 ? (
        <p className="px-5 pb-5 text-sm text-text-muted">
          Belum ada miss yang teranalisis. Kirim beberapa request berbeda — setiap miss dicatat di sini (tidak mengubah perilaku cache).
        </p>
      ) : (
        <div className="grid grid-cols-1 gap-4 px-5 pb-4 sm:grid-cols-2">
          <div>
            <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-text-muted">Komponen yang beda</div>
            {topComponents.length === 0 ? (
              <p className="text-sm text-text-muted">—</p>
            ) : (
              <div className="flex flex-col gap-1.5">
                {topComponents.map(([key, n]) => (
                  <div key={key} className="flex items-center gap-2 text-sm">
                    <span className="w-44 shrink-0 truncate text-text-main">{MISS_COMPONENT_LABELS[key] || key}</span>
                    <span className="h-2 flex-1 overflow-hidden rounded bg-border-subtle">
                      <span className="block h-full bg-amber-500" style={{ width: `${Math.min(100, (n / analyzed) * 100)}%` }} />
                    </span>
                    <span className="w-20 shrink-0 text-right tabular-nums text-text-muted">{n.toLocaleString()} ({pct(n / analyzed)})</span>
                  </div>
                ))}
              </div>
            )}
          </div>
          <div>
            <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-text-muted">Sub-alasan terstruktur</div>
            {topSubReasons.length === 0 ? (
              <p className="text-sm text-text-muted">—</p>
            ) : (
              <div className="flex flex-col gap-1.5">
                {topSubReasons.map(([key, n]) => (
                  <div key={key} className="flex items-center gap-2 text-sm">
                    <span className="min-w-0 flex-1 truncate text-text-main" title={MISS_SUBREASON_LABELS[key] || key}>{MISS_SUBREASON_LABELS[key] || key}</span>
                    <span className="shrink-0 tabular-nums text-text-muted">{n.toLocaleString()} ({pct(n / analyzed)})</span>
                  </div>
                ))}
              </div>
            )}
            <p className="mt-2 text-xs text-text-muted">
              Sub-alasan &ldquo;aman&rdquo; (toolCallIds, nullVsAbsent, toolsOrder) = miss yang bisa diubah jadi hit hanya dengan normalisasi key — tanpa risiko false positive.
            </p>
          </div>
        </div>
      )}
      {missDiff?.lastAnalyzedAt ? (
        <div className="border-t border-border-subtle px-5 py-2.5 text-xs text-text-muted">
          Terakhir dianalisis {new Date(missDiff.lastAnalyzedAt).toLocaleString()}
        </div>
      ) : null}
    </Card>
  );
}

function fmtBytes(n) {
  if (!n) return "0 B";
  const units = ["B", "KiB", "MiB", "GiB"];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(i ? 1 : 0)} ${units[i]}`;
}

export default function SemanticCacheClient() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [clearing, setClearing] = useState(false);
  const settings = useSettingsStore((state) => state.settings);
  const currency = normalizeDisplayCurrency(settings?.displayCurrency);
  const fmtCost = (v) => {
    if (v == null || Number.isNaN(v)) return "—";
    if (currency && currency.code !== "USD") return formatCost(v, currency, v < 0.01 ? 4 : 2);
    if (v === 0) return "$0";
    if (v < 0.01) return `$${v.toFixed(4)}`;
    return `$${v.toFixed(2)}`;
  };

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/cache?limit=50", { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setData(await res.json());
    } catch (e) {
      setError(e.message || "Failed to load cache stats");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const handleClear = async () => {
    if (!confirm("Clear all semantic cache entries?")) return;
    setClearing(true);
    try {
      await fetch("/api/cache", { method: "DELETE" });
      await load();
    } finally {
      setClearing(false);
    }
  };

  const handleDelete = async (keyHash) => {
    try {
      await fetch(`/api/cache?keyHash=${encodeURIComponent(keyHash)}`, { method: "DELETE" });
      await load();
    } catch { /* refresh shows truth */ }
  };

  if (loading && !data) return <div className="text-sm text-text-muted">Memuat cache…</div>;
  if (error) return <div className="text-sm text-red-500">{error}</div>;

  const stats = data?.stats || {};
  const entries = data?.entries || [];

  return (
    <div className="flex flex-col gap-6">
      <Card padding="none" className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 px-5 pb-2 pt-4">
          <h2 className="text-base font-semibold text-text-main">Local Semantic Cache (exact-match)</h2>
          <Badge variant={stats.enabled ? "success" : "neutral"} size="sm">{stats.enabled ? "enabled" : "disabled"}</Badge>
        </div>
        <p className="px-5 pb-4 text-xs text-text-muted">
          Local exact-match response cache: JSON and streamed (SSE) responses; a hit never bypasses API-key auth and entries are scoped per key{stats.ignoreSession ? " (session ignored)" : " and session"}. The whole request body (including conversation history) is part of the key, so repeating a prompt in a growing chat will not hit.
        </p>

        <div className="grid grid-cols-1 gap-4 px-5 pb-4 sm:grid-cols-2">
          <div className="rounded-xl border border-border-subtle p-4">
            <div className="mb-1 flex items-center justify-between">
              <span className="text-sm font-semibold text-text-main">Local Cache Read</span>
              <Badge variant="info" size="sm">disk → serve</Badge>
            </div>
            <div className="text-3xl font-semibold tabular-nums text-text-main">{stats.hits ?? 0}</div>
            <div className="text-xs text-text-muted">
              hits · {pct(stats.hitRate)} of {stats.lookups ?? 0} lookups · all-time
            </div>
          </div>
          <div className="rounded-xl border border-border-subtle p-4">
            <div className="mb-1 flex items-center justify-between">
              <span className="text-sm font-semibold text-text-main">Local Cache Write</span>
              <Badge variant="success" size="sm">serve → disk</Badge>
            </div>
            <div className="text-3xl font-semibold tabular-nums text-text-main">{stats.stores ?? 0}</div>
            <div className="text-xs text-text-muted">
              stores · {stats.evictions ?? 0} evictions · all-time
            </div>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-4 border-t border-border-subtle px-5 py-4 sm:grid-cols-3">
          <div>
            <div className="text-2xl font-semibold tabular-nums text-emerald-500">{fmtCost(stats.costSaved)}</div>
            <div className="text-xs text-text-muted">
              Cost saved (hits, all-time)
              {(stats.tokensSaved ?? 0) > 0 ? ` · ${(stats.tokensSaved ?? 0).toLocaleString()} tok` : ""}
            </div>
          </div>
          <div>
            <div className="text-2xl font-semibold tabular-nums text-text-main">{stats.entries ?? 0}</div>
            <div className="text-xs text-text-muted">Entries (max {stats.maxEntries ?? "—"})</div>
          </div>
          <div>
            <div className="text-2xl font-semibold tabular-nums text-text-main">{fmtBytes(stats.bytes)}</div>
            <div className="text-xs text-text-muted">Stored (max {fmtBytes(stats.maxBytes)})</div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 border-t border-border-subtle px-5 py-3 text-xs text-text-muted">
          <span>TTL {stats.ttlMinutes ?? "—"} min{stats.streamTtlMinutes && stats.streamTtlMinutes !== stats.ttlMinutes ? ` (stream ${stats.streamTtlMinutes} min)` : ""}</span>
          <span>·</span>
          <span>Max entry {fmtBytes(stats.maxEntryBytes)}</span>
          <span>·</span>
          <span>Session {stats.ignoreSession ? "ignored (key-scoped)" : "scoped"}</span>
          <span>·</span>
          <span>Volatile fields {stats.normalizeVolatile ? "stripped" : "kept"}</span>
          <span>·</span>
          <span>Shared lanes {stats.sharedLanes ? "on" : "off"}</span>
          <span>·</span>
          <span>Deep key norm {stats.keyDeepNormalize ? "on" : "off"}</span>
          <span>·</span>
          <span>Similarity {stats.similarityEnabled ? "on" : "off"}</span>
          <span>·</span>
          <span>Admission {stats.admission || "off"}{stats.skippedStores ? ` (${stats.skippedStores} skipped)` : ""}</span>
          <span className="ml-auto flex gap-2">
            <Button variant="outline" size="sm" onClick={handleClear} disabled={clearing || !stats.entries}>
              {clearing ? "Clearing…" : "Clear all"}
            </Button>
            <Button variant="outline" size="sm" icon="refresh" onClick={load}>Refresh</Button>
          </span>
        </div>

        <div className="grid grid-cols-2 gap-4 border-t border-border-subtle px-5 py-4 sm:grid-cols-4">
          <div>
            <div className="text-lg font-semibold tabular-nums text-text-main">{pct(stats.lanes?.json?.hitRate)}</div>
            <div className="text-xs text-text-muted">JSON lane · {stats.lanes?.json?.hits ?? 0}/{stats.lanes?.json?.lookups ?? 0}</div>
          </div>
          <div>
            <div className="text-lg font-semibold tabular-nums text-text-main">{pct(stats.lanes?.stream?.hitRate)}</div>
            <div className="text-xs text-text-muted">Stream lane · {stats.lanes?.stream?.hits ?? 0}/{stats.lanes?.stream?.lookups ?? 0}</div>
          </div>
          <div>
            <div className="text-lg font-semibold tabular-nums text-text-main">{pct(stats.lanes?.byClass?.stateless?.hitRate)}</div>
            <div className="text-xs text-text-muted">Stateless · {stats.lanes?.byClass?.stateless?.hits ?? 0}/{stats.lanes?.byClass?.stateless?.lookups ?? 0}</div>
          </div>
          <div>
            <div className="text-lg font-semibold tabular-nums text-text-main">{pct(stats.lanes?.byClass?.["agent-turn"]?.hitRate)}</div>
            <div className="text-xs text-text-muted">Agent turn · {stats.lanes?.byClass?.["agent-turn"]?.hits ?? 0}/{stats.lanes?.byClass?.["agent-turn"]?.lookups ?? 0}</div>
          </div>
        </div>
      </Card>

      <MissDiffCard missDiff={stats.missDiff} />

      <Card padding="none" className="overflow-hidden">
        <h2 className="px-5 pb-2 pt-4 text-base font-semibold text-text-main">Entries</h2>
        {entries.length === 0 ? (
          <p className="px-5 pb-5 text-sm text-text-muted">No cached entries yet. Enable the semantic cache and send the exact same request (streaming or non-streaming) twice.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-sm">
              <thead>
                <tr className="border-y border-border-subtle text-left text-[11px] uppercase tracking-wider text-text-muted">
                  <th className="px-5 py-2.5 font-semibold">Model</th>
                  <th className="px-5 py-2.5 font-semibold">Key</th>
                  <th className="px-5 py-2.5 font-semibold">Size</th>
                  <th className="px-5 py-2.5 font-semibold">Created</th>
                  <th className="px-5 py-2.5 font-semibold">Expires</th>
                  <th className="px-5 py-2.5 text-right font-semibold">Aksi</th>
                </tr>
              </thead>
              <tbody>
                {entries.map((e) => (
                  <tr key={e.keyHash} className="border-b border-border-subtle last:border-b-0 hover:bg-black/[0.02] dark:hover:bg-white/[0.02]">
                    <td className="max-w-[240px] truncate px-5 py-2.5 font-mono text-[13px] text-text-main" title={e.model || ""}>{e.model || "—"}</td>
                    <td className="px-5 py-2.5 font-mono text-xs text-text-muted">{e.keyHash?.slice(0, 12)}…</td>
                    <td className="px-5 py-2.5 tabular-nums text-text-main">{fmtBytes(e.byteSize)}</td>
                    <td className="whitespace-nowrap px-5 py-2.5 text-xs text-text-muted">{e.createdAt ? new Date(e.createdAt).toLocaleString() : "—"}</td>
                    <td className="whitespace-nowrap px-5 py-2.5 text-xs text-text-muted">{e.expiresAt ? new Date(e.expiresAt).toLocaleString() : "—"}</td>
                    <td className="px-5 py-2.5 text-right">
                      <button onClick={() => handleDelete(e.keyHash)} className="text-xs font-medium text-red-500 hover:text-red-400" aria-label={`Hapus entry ${e.keyHash?.slice(0, 8) || ""}`}>Delete</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
