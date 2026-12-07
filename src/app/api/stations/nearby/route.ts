/**
 * 내 주변 (F10) — ARCHITECTURE.md §6.4·§10 Phase 8, PRODUCT.md §5.6.
 * 경로가 없으므로 tier·detour·netSaving·scores·reason은 계산하지 않습니다.
 * station-service가 bbox 조회 후 SEARCH_RADIUS(3km) 원형 반경 보정과 정렬까지 담당합니다.
 */

import { NextResponse } from "next/server";
import { collectNearbyStations } from "@/services/station-service";
import { wgs84 } from "@/domain/types";
import { NearbyQuerySchema } from "@/app/api/_lib/schema";
import { parseSearchParams } from "@/app/api/_lib/validate";
import type { WireNearbyStation } from "@/contracts/api-types";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const parsed = parseSearchParams(url, NearbyQuerySchema);
  if (!parsed.ok) return parsed.response;
  const { lat, lng, fuel, sort, facilities, brands, kpetroOnly, selfOnly } = parsed.data;

  const { stations } = await collectNearbyStations({
    origin: wgs84(lat, lng),
    fuel,
    sort,
    filters: { facilities, brands, kpetroOnly, selfOnly },
  });

  const items: WireNearbyStation[] = stations
    .map(({ station, price, pricedOn, distanceM }) => ({
      id: station.id,
      name: station.name,
      brand: station.brandCode,
      lat: station.location.lat,
      lng: station.location.lng,
      address: station.addressRoad || station.addressJibun || "",
      tel: station.tel ?? null,
      price,
      priceUpdatedAt: pricedOn ? `${pricedOn}T00:00:00.000Z` : null,
      facilities: { ...station.facilities },
      kpetro: station.isKpetro,
      distanceM,
    }));

  return NextResponse.json({ stations: items });
}
