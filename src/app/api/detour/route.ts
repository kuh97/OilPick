/**
 * 상세 진입 시 lazy 정밀 계산 — ARCHITECTURE.md §6.3·§10 Phase 8.
 * 기본 경로는 route-service 캐시(1시간 TTL)를 그대로 타므로 실질적으로 카카오
 * 경로 API는 경유 경로 1회만 나갑니다.
 */

import { NextResponse } from "next/server";
import { computeDetour } from "@/services/detour-service";
import { StationNotFoundError } from "@/services/station-service";
import { wgs84 } from "@/domain/types";
import { DetourRequestSchema } from "@/app/api/_lib/schema";
import { parseJsonBody } from "@/app/api/_lib/validate";
import { serializeBaseRoute } from "@/app/api/_lib/serialize";

export const maxDuration = 10;

export async function POST(request: Request) {
  const parsed = await parseJsonBody(request, DetourRequestSchema);
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;

  try {
    const result = await computeDetour({
      stationId: body.stationId,
      origin: wgs84(body.origin.lat, body.origin.lng),
      destination: wgs84(body.destination.lat, body.destination.lng),
      avoidHighway: body.avoidHighway,
      routePriority: body.routePriority,
      referencePriceWon: body.referencePrice,
      stationPriceWon: body.priceStation,
      efficiencyKmPerL: body.vehicle.efficiency,
      refuelAmountL: body.vehicle.refuelAmount,
    });

    // 지도에 "경유 경로(강조)"를 그리려면 폴리라인이 필요하다 — 이미 계산해둔
    // viaRoute에서 그대로 뽑아 쓴다(§5.4). 기본 경로 폴리라인은 이미 검색 결과에
    // 있으므로 여기서 중복으로 보내지 않는다.
    return NextResponse.json({
      distanceM: result.distanceM,
      durationS: result.durationS,
      precise: result.precise,
      netSaving: result.netSaving,
      tollWon: result.tollWon,
      polyline: serializeBaseRoute(result.viaRoute).polyline,
    });
  } catch (error) {
    if (error instanceof StationNotFoundError) {
      return NextResponse.json(
        { code: "NOT_FOUND", message: "주유소를 찾을 수 없습니다." },
        { status: 404 },
      );
    }
    return NextResponse.json(
      {
        code: "ROUTE_FETCH_FAILED",
        message: "경유 경로를 계산하지 못했습니다.",
      },
      { status: 502 },
    );
  }
}
