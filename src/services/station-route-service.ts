/** F10 주변 상세 지도에서 주유소까지의 실제 도로 경로 오케스트레이션. */

import type { BaseRoute, WGS84Point } from "@/domain/types";
import { getRoute } from "./route-service";
import { findStationById, StationNotFoundError } from "./station-service";

export interface GetStationRouteOptions {
  stationId: string;
  origin: WGS84Point;
}

export async function getStationRoute(opts: GetStationRouteOptions): Promise<BaseRoute> {
  const station = await findStationById(opts.stationId);
  if (!station) throw new StationNotFoundError(opts.stationId);

  return getRoute({ origin: opts.origin, destination: station.location });
}
