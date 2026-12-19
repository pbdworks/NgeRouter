import { NextResponse } from "next/server";
import { getCloudPriceSnapshot } from "@/lib/db/repos/cloudPriceRepo.js";
import { refreshCloudPriceSnapshot } from "@/shared/services/cloudPriceBoot.js";

// GET /api/cloudprice — snapshot metadata (dashboard-guarded like /api/cache)
// POST /api/cloudprice — manual refresh now; no polling (boot fetch stays the
// only automatic pass). Burst-coalesced in cloudPriceBoot.js.
function meta(snap) {
  if (!snap) return null;
  return {
    fetchedAt: snap.fetchedAt || null,
    source: snap.source || null,
    modelCount: snap.modelCount ?? 0,
    pricedCount: snap.pricedCount ?? 0,
    listOk: snap.listOk ?? null,
    pricesOk: snap.pricesOk ?? null,
  };
}

export async function GET() {
  try {
    const snap = await getCloudPriceSnapshot();
    return NextResponse.json({ snapshot: meta(snap) });
  } catch (error) {
    console.error("Error fetching CloudPrice snapshot:", error);
    return NextResponse.json({ error: "Failed to fetch CloudPrice snapshot" }, { status: 500 });
  }
}

export async function POST() {
  try {
    const snap = await refreshCloudPriceSnapshot();
    if (!snap) {
      return NextResponse.json(
        { error: "CloudPrice refresh failed (network or rate limit) — previous snapshot kept" },
        { status: 502 }
      );
    }
    return NextResponse.json({ success: true, snapshot: meta(snap) });
  } catch (error) {
    console.error("Error refreshing CloudPrice snapshot:", error);
    return NextResponse.json({ error: "Failed to refresh CloudPrice snapshot" }, { status: 500 });
  }
}
