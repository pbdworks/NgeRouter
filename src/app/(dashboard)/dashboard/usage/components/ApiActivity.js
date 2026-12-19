"use client";

import { useState, useEffect, useCallback } from "react";
import Card from "@/shared/components/Card";
import Button from "@/shared/components/Button";
import Badge from "@/shared/components/Badge";
import Drawer from "@/shared/components/Drawer";
import Pagination from "@/shared/components/Pagination";
import { cn } from "@/shared/utils/cn";
import { AI_PROVIDERS, getProviderByAlias } from "@/shared/constants/providers";
import { getInputTokens, getOutputTokens, getCachedTokens, getCacheCreationTokens } from "./tokenDisplay";
import { fmtTokensCompact } from "./CostChartCard";

let providerNameCache = null;
let providerNodesCache = null;

async function fetchProviderNames() {
  if (providerNameCache && providerNodesCache) return { providerNameCache, providerNodesCache };
  const nodesRes = await fetch("/api/provider-nodes");
  const nodesData = await nodesRes.json().catch(() => ({}));
  const nodes = nodesData.nodes || [];
  providerNodesCache = {};
  for (const node of nodes) providerNodesCache[node.id] = node.name;
  providerNameCache = { ...AI_PROVIDERS, ...providerNodesCache };
  return { providerNameCache, providerNodesCache };
}

function providerBadgeLabel(providerId, cache) {
  if (!providerId) return "—";
  const cfg = getProviderByAlias(providerId);
  if (cfg?.alias) return cfg.alias;
  const cached = cache?.[providerId];
  if (typeof cached === "string") return cached;
  if (cached?.name) return cached.name;
  return providerId;
}

function providerFullName(providerId, cache) {
  if (!providerId) return providerId;
  const cached = cache?.[providerId];
  if (typeof cached === "string") return cached;
  if (cached?.name) return cached.name;
  return getProviderByAlias(providerId)?.name || providerId;
}

function fmtTime(ts) {
  if (!ts) return "—";
  return new Date(ts).toLocaleString("id-ID", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function fmtLatency(latency) {
  if (!latency || (!latency.ttft && !latency.total)) return "—";
  return `TTFT ${latency.ttft || 0}ms · Total ${latency.total || 0}ms`;
}

function CollapsibleSection({ title, children, defaultOpen = false, icon = null }) {
  const [isOpen, setIsOpen] = useState(defaultOpen);
  return (
    <div className="overflow-hidden rounded-lg border border-black/5 dark:border-white/5">
      <button
        type="button"
        onClick={() => setIsOpen(!isOpen)}
        className="flex w-full items-center justify-between bg-black/[0.02] p-3 transition-colors hover:bg-black/[0.04] dark:bg-white/[0.02] dark:hover:bg-white/[0.04]"
      >
        <div className="flex items-center gap-2">
          {icon && <span className="material-symbols-outlined text-[18px] text-text-muted">{icon}</span>}
          <span className="text-sm font-semibold text-text-main">{title}</span>
        </div>
        <span className={cn("material-symbols-outlined text-[20px] text-text-muted transition-transform duration-200", isOpen ? "rotate-90" : "")}>
          chevron_right
        </span>
      </button>
      {isOpen && <div className="border-t border-black/5 p-4 dark:border-white/5">{children}</div>}
    </div>
  );
}

export default function ApiActivity() {
  const [details, setDetails] = useState([]);
  const [pagination, setPagination] = useState({ page: 1, pageSize: 20, totalItems: 0, totalPages: 0 });
  const [loading, setLoading] = useState(false);
  const [selectedDetail, setSelectedDetail] = useState(null);
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [providerNameCacheState, setProviderNameCache] = useState(null);

  useEffect(() => {
    fetchProviderNames().then(({ providerNameCache: c }) => setProviderNameCache(c)).catch(() => {});
  }, []);

  const fetchDetails = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ page: String(pagination.page), pageSize: String(pagination.pageSize) });
      const res = await fetch(`/api/usage/request-details?${params}`);
      const data = await res.json();
      setDetails(data.details || []);
      setPagination((prev) => ({ ...prev, ...data.pagination }));
    } catch (error) {
      console.error("Failed to fetch request details:", error);
    } finally {
      setLoading(false);
    }
  }, [pagination.page, pagination.pageSize]);

  useEffect(() => { fetchDetails(); }, [fetchDetails]);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2 px-1">
        <h2 className="text-base font-semibold text-text-main">Aktifitas API</h2>
        <span className="text-xs text-text-muted">Semua request · 20 per halaman</span>
      </div>

      <Card padding="none" className="overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[980px] text-sm">
            <thead>
              <tr className="border-b border-black/5 dark:border-white/5">
                <th className="p-4 text-left text-[11px] font-semibold uppercase tracking-wider text-text-muted">Waktu</th>
                <th className="p-4 text-left text-[11px] font-semibold uppercase tracking-wider text-text-muted">Provider</th>
                <th className="p-4 text-left text-[11px] font-semibold uppercase tracking-wider text-text-muted">Model</th>
                <th className="p-4 text-right text-[11px] font-semibold uppercase tracking-wider text-text-muted">Input</th>
                <th className="p-4 text-right text-[11px] font-semibold uppercase tracking-wider text-text-muted">Cache</th>
                <th className="p-4 text-right text-[11px] font-semibold uppercase tracking-wider text-text-muted">Cache Buat</th>
                <th className="p-4 text-right text-[11px] font-semibold uppercase tracking-wider text-text-muted">Output</th>
                <th className="p-4 text-left text-[11px] font-semibold uppercase tracking-wider text-text-muted">Latency</th>
                <th className="p-4 text-center text-[11px] font-semibold uppercase tracking-wider text-text-muted">Status</th>
                <th className="p-4 text-center text-[11px] font-semibold uppercase tracking-wider text-text-muted">Aksi</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan="10" className="p-8 text-center text-text-muted">
                    <div className="flex items-center justify-center gap-2">
                      <span className="material-symbols-outlined animate-spin text-[20px]">progress_activity</span> Memuat…
                    </div>
                  </td>
                </tr>
              ) : details.length === 0 ? (
                <tr>
                  <td colSpan="10" className="p-8 text-center text-text-muted">Belum ada request tercatat.</td>
                </tr>
              ) : (
                details.map((detail, index) => {
                  const ok = !detail.status || detail.status === "ok" || detail.status === "success";
                  return (
                    <tr key={`${detail.id}-${index}`} className="border-b border-black/5 last:border-b-0 hover:bg-black/[0.02] dark:border-white/5 dark:hover:bg-white/[0.02]">
                      <td className="whitespace-nowrap p-4 text-[13px] text-text-muted">{fmtTime(detail.timestamp)}</td>
                      <td className="p-4"><Badge variant="neutral" size="sm">{providerBadgeLabel(detail.provider, providerNameCacheState)}</Badge></td>
                      <td className="max-w-[220px] truncate p-4 font-mono text-[13px] text-text-main" title={detail.model}>{detail.model}</td>
                      <td className="p-4 text-right font-mono tabular-nums text-text-main" title={getInputTokens(detail.tokens).toLocaleString("id-ID")}>{fmtTokensCompact(getInputTokens(detail.tokens))}</td>
                      <td className="p-4 text-right font-mono tabular-nums text-text-main" title={getCachedTokens(detail.tokens) > 0 ? getCachedTokens(detail.tokens).toLocaleString("id-ID") : undefined}>{getCachedTokens(detail.tokens) > 0 ? fmtTokensCompact(getCachedTokens(detail.tokens)) : "—"}</td>
                      <td className="p-4 text-right font-mono tabular-nums text-text-muted" title={getCacheCreationTokens(detail.tokens) > 0 ? getCacheCreationTokens(detail.tokens).toLocaleString("id-ID") : undefined}>{getCacheCreationTokens(detail.tokens) > 0 ? fmtTokensCompact(getCacheCreationTokens(detail.tokens)) : "—"}</td>
                      <td className="p-4 text-right font-mono tabular-nums text-text-main" title={getOutputTokens(detail.tokens).toLocaleString("id-ID")}>{fmtTokensCompact(getOutputTokens(detail.tokens))}</td>
                      <td className="whitespace-nowrap p-4 text-xs text-text-muted">{fmtLatency(detail.latency)}</td>
                      <td className="p-4 text-center">
                        <Badge variant={ok ? "success" : "error"} size="sm">{ok ? "Sukses" : "Gagal"}</Badge>
                      </td>
                      <td className="p-4 text-center">
                        <Button variant="outline" size="sm" onClick={() => { setSelectedDetail(detail); setIsDrawerOpen(true); }}>Detail</Button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        <div className="border-t border-black/5 dark:border-white/5">
          <Pagination
            currentPage={pagination.page}
            pageSize={pagination.pageSize}
            totalItems={pagination.totalItems}
            onPageChange={(newPage) => setPagination((prev) => ({ ...prev, page: newPage }))}
            onPageSizeChange={(newPageSize) => setPagination((prev) => ({ ...prev, pageSize: newPageSize, page: 1 }))}
          />
        </div>
      </Card>

      <Drawer isOpen={isDrawerOpen} onClose={() => setIsDrawerOpen(false)} title="Detail Request" width="lg">
        {selectedDetail && (
          <div className="space-y-6">
            <div className="grid min-w-0 grid-cols-1 gap-4 text-sm sm:grid-cols-2">
              <div><span className="text-text-muted">ID:</span>{" "}<span className="break-all font-mono text-text-main">{selectedDetail.id}</span></div>
              <div><span className="text-text-muted">Waktu:</span>{" "}<span className="text-text-main">{fmtTime(selectedDetail.timestamp)}</span></div>
              <div><span className="text-text-muted">Provider:</span>{" "}<span className="font-medium text-text-main">{providerFullName(selectedDetail.provider, providerNameCacheState)}</span></div>
              <div><span className="text-text-muted">Model:</span>{" "}<span className="font-mono text-text-main">{selectedDetail.model}</span></div>
              <div>
                <span className="text-text-muted">Status:</span>{" "}
                <span className={cn("font-medium", selectedDetail.status === "success" || selectedDetail.status === "ok" ? "text-green-600" : "text-red-600")}>{selectedDetail.status || "ok"}</span>
              </div>
              <div><span className="text-text-muted">Latency:</span>{" "}<span className="font-mono text-text-main">{fmtLatency(selectedDetail.latency)}</span></div>
              <div><span className="text-text-muted">Input Tokens:</span>{" "}<span className="font-mono text-text-main">{getInputTokens(selectedDetail.tokens).toLocaleString("id-ID")}</span></div>
              {getCachedTokens(selectedDetail.tokens) > 0 && (
                <div><span className="text-text-muted">Cached Tokens:</span>{" "}<span className="font-mono text-text-main">{getCachedTokens(selectedDetail.tokens).toLocaleString("id-ID")}</span></div>
              )}
              {getCacheCreationTokens(selectedDetail.tokens) > 0 && (
                <div><span className="text-text-muted">Cache Creation:</span>{" "}<span className="font-mono text-text-main">{getCacheCreationTokens(selectedDetail.tokens).toLocaleString("id-ID")}</span></div>
              )}
              <div><span className="text-text-muted">Output Tokens:</span>{" "}<span className="font-mono text-text-main">{getOutputTokens(selectedDetail.tokens).toLocaleString("id-ID")}</span></div>
            </div>

            {selectedDetail.pxpipe && (
              <div className="rounded-lg border border-black/5 p-4 dark:border-white/5">
                <div className="mb-2 flex items-center gap-2">
                  <span className="material-symbols-outlined text-[18px] text-text-muted">image</span>
                  <span className="text-sm font-semibold text-text-main">PXPIPE</span>
                  <span className={cn("rounded px-2 py-0.5 text-xs", selectedDetail.pxpipe.applied ? "bg-green-500/15 text-green-600" : "bg-amber-500/15 text-amber-600")}>
                    {selectedDetail.pxpipe.applied ? "Activated" : "Skipped"}
                  </span>
                </div>
                {selectedDetail.pxpipe.applied ? (
                  <div className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
                    <div><span className="block text-xs text-text-muted">Original (est.)</span><span className="font-mono">{(selectedDetail.pxpipe.tokensBeforeEst || 0).toLocaleString("id-ID")} tokens</span></div>
                    <div><span className="block text-xs text-text-muted">Compressed (est.)</span><span className="font-mono">{(selectedDetail.pxpipe.tokensAfterEst || 0).toLocaleString("id-ID")} tokens</span></div>
                    <div><span className="block text-xs text-text-muted">Saved</span><span className="font-mono text-green-600">{selectedDetail.pxpipe.savedPct || 0}%</span></div>
                    <div><span className="block text-xs text-text-muted">Images</span><span className="font-mono">{selectedDetail.pxpipe.imageCount || 0} ({selectedDetail.pxpipe.durationMs || 0}ms)</span></div>
                  </div>
                ) : (
                  <p className="text-sm text-text-muted">Reason: <span className="font-mono">{selectedDetail.pxpipe.reason}</span>{selectedDetail.pxpipe.detail ? ` — ${selectedDetail.pxpipe.detail}` : ""}</p>
                )}
              </div>
            )}

            <div className="space-y-4">
              <CollapsibleSection title="1. Client Request (Input)" defaultOpen icon="input">
                <pre className="max-h-[300px] max-w-full overflow-auto rounded-lg border border-black/5 bg-black/5 p-3 font-mono text-xs text-text-main dark:border-white/5 dark:bg-white/5 sm:p-4">{JSON.stringify(selectedDetail.request, null, 2)}</pre>
              </CollapsibleSection>
              {selectedDetail.providerRequest && (
                <CollapsibleSection title="2. Provider Request (Translated)" icon="translate">
                  <pre className="max-h-[300px] max-w-full overflow-auto rounded-lg border border-black/5 bg-black/5 p-3 font-mono text-xs text-text-main dark:border-white/5 dark:bg-white/5 sm:p-4">{JSON.stringify(selectedDetail.providerRequest, null, 2)}</pre>
                </CollapsibleSection>
              )}
              {selectedDetail.providerResponse && (
                <CollapsibleSection title="3. Provider Response (Raw)" icon="data_object">
                  <pre className="max-h-[300px] max-w-full overflow-auto rounded-lg border border-black/5 bg-black/5 p-3 font-mono text-xs text-text-main dark:border-white/5 dark:bg-white/5 sm:p-4">{typeof selectedDetail.providerResponse === "object" ? JSON.stringify(selectedDetail.providerResponse, null, 2) : selectedDetail.providerResponse}</pre>
                </CollapsibleSection>
              )}
              <CollapsibleSection title="4. Client Response (Final)" defaultOpen icon="output">
                {selectedDetail.response?.thinking && (
                  <div className="mb-4">
                    <h4 className="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-text-main opacity-70">
                      <span className="material-symbols-outlined text-[16px]">psychology</span> Thinking Process
                    </h4>
                    <pre className="max-h-[200px] max-w-full overflow-auto rounded-lg border border-amber-200 bg-amber-50 p-3 font-mono text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-100 sm:p-4">{selectedDetail.response.thinking}</pre>
                  </div>
                )}
                <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-text-main opacity-70">Content</h4>
                <pre className="max-h-[300px] max-w-full overflow-auto rounded-lg border border-black/5 bg-black/5 p-3 font-mono text-xs text-text-main dark:border-white/5 dark:bg-white/5 sm:p-4">{selectedDetail.response?.content || "[No content]"}</pre>
              </CollapsibleSection>
            </div>
          </div>
        )}
      </Drawer>
    </div>
  );
}
