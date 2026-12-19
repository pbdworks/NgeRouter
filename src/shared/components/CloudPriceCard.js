"use client";

import { useCallback, useEffect, useState } from "react";
import Card from "./Card";
import Button from "./Button";

export default function CloudPriceCard() {
  const [cloudPrice, setCloudPrice] = useState(null);
  const [cpRefreshing, setCpRefreshing] = useState(false);
  const [cpMsg, setCpMsg] = useState("");

  const loadCloudPrice = useCallback(async () => {
    try {
      const res = await fetch("/api/cloudprice", { cache: "no-store" });
      if (res.ok) setCloudPrice((await res.json()).snapshot);
    } catch { /* keep previous snapshot meta */ }
  }, []);

  const refreshCloudPrice = async () => {
    setCpRefreshing(true);
    setCpMsg("");
    try {
      const res = await fetch("/api/cloudprice", { method: "POST" });
      const body = await res.json().catch(() => ({}));
      if (res.ok && body.snapshot) {
        setCloudPrice(body.snapshot);
        setCpMsg("Refreshed.");
      } else {
        setCpMsg(body.error || "Refresh failed — keeping previous snapshot.");
      }
    } catch {
      setCpMsg("Refresh failed — keeping previous snapshot.");
    } finally {
      setCpRefreshing(false);
    }
  };

  useEffect(() => { loadCloudPrice(); }, [loadCloudPrice]);

  return (
    <Card>
      <div className="mb-4 flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-sky-500/10 text-sky-500">
            <span className="material-symbols-outlined text-[20px]">payments</span>
          </div>
          <h3 className="text-base font-semibold sm:text-lg">CloudPrice pricing snapshot</h3>
        </div>
        <Button variant="outline" size="sm" icon="refresh" onClick={refreshCloudPrice} loading={cpRefreshing}>
          Refresh now
        </Button>
      </div>
      <p className="mb-4 text-xs text-text-muted sm:text-sm">
        Fetched once at boot (no polling). Refresh pulls the latest rates now; cost figures reprice from the snapshot.
      </p>
      <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
        <span className="text-text-muted">
          Last fetched:{" "}
          <strong className="text-text-main">
            {cloudPrice?.fetchedAt
              ? new Date(cloudPrice.fetchedAt).toLocaleString()
              : "never (boot fetch pending or failed)"}
          </strong>
        </span>
        <span className="text-text-muted">
          Models/aliases: <strong className="tabular-nums text-text-main">{cloudPrice?.modelCount ?? 0}</strong>
        </span>
        <span className="text-text-muted">
          Priced: <strong className="tabular-nums text-text-main">{cloudPrice?.pricedCount ?? 0}</strong>
        </span>
        {cloudPrice?.source && (
          <span className="text-text-muted">
            Source: <strong className="text-text-main">{cloudPrice.source}</strong>
          </span>
        )}
      </div>
      {cpMsg && <div className="mt-2 text-xs text-text-muted">{cpMsg}</div>}
    </Card>
  );
}
