"use client";

import { useState, useEffect } from "react";
import { Skeleton } from "./Loading";
import Card from "./Card";
import CostChartCard from "@/app/(dashboard)/dashboard/usage/components/CostChartCard";
import ModelBreakdown from "@/app/(dashboard)/dashboard/usage/components/ModelBreakdown";
import ApiActivity from "@/app/(dashboard)/dashboard/usage/components/ApiActivity";

function ChartBarsSkeleton({ height = "h-[180px]", bars = 8 }) {
  const heights = [45, 72, 55, 88, 62, 78, 50, 68];
  return (
    <div className={`flex w-full items-end gap-2 px-2 pb-3 ${height}`}>
      {Array.from({ length: bars }, (_, i) => (
        <Skeleton key={i} className="flex-1 rounded-[6px]" style={{ height: `${heights[i % heights.length]}%` }} />
      ))}
    </div>
  );
}

export function UsageStatsSkeleton() {
  return (
    <div className="flex min-w-0 flex-col gap-6">
      <Card className="flex min-w-0 flex-col gap-3 p-3 sm:p-4">
        <Skeleton className="h-4 w-32" />
        <ChartBarsSkeleton height="h-[210px]" bars={14} />
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
          {Array.from({ length: 5 }, (_, i) => (
            <Skeleton key={i} className="h-12 rounded-[10px]" />
          ))}
        </div>
      </Card>
      <Card className="overflow-hidden">
        <div className="px-4 py-3">
          {Array.from({ length: 4 }, (_, i) => (
            <div key={i} className="flex items-center gap-3 border-b border-border-subtle py-1.5 last:border-0">
              <Skeleton className="h-3 flex-1" />
              <Skeleton className="h-3 w-20" />
              <Skeleton className="h-3 w-14" />
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}

export function UsagePageSkeleton() {
  return (
    <div className="flex min-w-0 flex-col gap-6 px-1 sm:px-0">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <Skeleton className="h-9 w-56 rounded-full" />
        <Skeleton className="h-9 w-56 rounded-full" />
      </div>
      <UsageStatsSkeleton />
    </div>
  );
}

export default function UsageStats({ period: periodProp } = {}) {
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true);
  const period = periodProp ?? "all";

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    fetch(`/api/usage/stats?period=${period}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => { if (!cancelled && data) setStats(data); })
      .catch(() => {})
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [period]);

  if (loading && !stats) return <UsageStatsSkeleton />;
  if (!stats && !loading) return <div className="text-text-muted">Gagal memuat statistik usage.</div>;

  return (
    <div className="flex min-w-0 flex-col gap-8">
      <CostChartCard stats={stats} period={period} />
      <ModelBreakdown stats={stats} />
      <ApiActivity />
    </div>
  );
}
