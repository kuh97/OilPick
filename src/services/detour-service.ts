/**
 * 상세 화면의 우회 경로 정밀 계산 오케스트레이션.
 * API 라우트는 요청 파싱과 응답 직렬화만 담당하고, 주유소 조회·경로 조회·금액 계산은
 * 이 서비스에서 수행합니다.
 */

import type { BaseRoute, RoutePriority, WGS84Point } from "@/domain/types";
import { netSaving } from "@/domain/pricing";
import { getRoute } from "./route-service";
import { findStationById, StationNotFoundError } from "./station-service";

export interface ComputeDetourOptions {
  stationId: string;
  origin: WGS84Point;
  destination: WGS84Point;
  avoidHighway?: boolean;
  routePriority?: RoutePriority;
  referencePriceWon: number;
  stationPriceWon: number;
  efficiencyKmPerL: number;
  refuelAmountL: number;
}

export interface DetourComputation {
  distanceM: number;
  durationS: number;
  precise: true;
  netSaving: number;
  tollWon?: number;
  viaRoute: BaseRoute;
}

export async function computeDetour(opts: ComputeDetourOptions): Promise<DetourComputation> {
  const station = await findStationById(opts.stationId);
  if (!station) throw new StationNotFoundError(opts.stationId);

  const [baseRoute, viaRoute] = await Promise.all([
    getRoute({
      origin: opts.origin,
      destination: opts.destination,
      avoidHighway: opts.avoidHighway,
      priority: opts.routePriority,
    }),
    getRoute({
      origin: opts.origin,
      destination: opts.destination,
      waypoint: station.location,
      avoidHighway: opts.avoidHighway,
      retries: 0,
      priority: opts.routePriority,
    }),
  ]);

  const distanceM = Math.max(0, viaRoute.distanceM - baseRoute.distanceM);
  const durationS = Math.max(0, viaRoute.durationS - baseRoute.durationS);
  const tollWon =
    viaRoute.tollWon != null && baseRoute.tollWon != null
      ? Math.max(0, viaRoute.tollWon - baseRoute.tollWon)
      : undefined;

  return {
    distanceM,
    durationS,
    precise: true,
    netSaving: netSaving({
      priceRefWon: opts.referencePriceWon,
      priceStationWon: opts.stationPriceWon,
      refuelAmountL: opts.refuelAmountL,
      detourDistanceM: distanceM,
      efficiencyKmPerL: opts.efficiencyKmPerL,
    }),
    tollWon,
    viaRoute,
  };
}

