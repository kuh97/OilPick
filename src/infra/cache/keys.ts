/**
 * Redis 키 생성 규칙.
 * 모든 키에 REDIS_KEY_PREFIX(dev/prod)를 접두사로 붙입니다.
 * ARCHITECTURE.md §8
 */

import { wgs84ToProjected } from "@/domain/geo";
import type { RoutePriority, WGS84Point } from "@/domain/types";
import { createHash } from "node:crypto";

/** 익명 검색 이벤트용 2km 격자 */
const EVENT_GRID_M = 2_000;

function snapToGrid(coord: number, gridSize: number): number {
  return Math.round(coord / gridSize) * gridSize;
}

/**
 * WGS84 좌표를 2km 격자로 스냅한 문자열로 변환.
 * 익명 검색 이벤트의 `origin_cell`/`dest_cell`에 사용합니다 (§8.2).
 *
 * @param point WGS84 좌표
 * @param gridM 격자 크기 (m). 기본 2,000
 */
export function gridSnapWgs84(
  point: WGS84Point,
  gridM: number = EVENT_GRID_M,
): string {
  const projected = wgs84ToProjected(point);
  const gx = snapToGrid(projected.x, gridM);
  const gy = snapToGrid(projected.y, gridM);
  return `${gx}_${gy}`;
}

/**
 * 경로 캐시 키 (1시간 TTL).
 * 카카오에 보내는 좌표를 반올림 없이 해시합니다. 같은 격자 안에서도 진입 도로가 달라질 수 있습니다.
 */
export function routeKey(
  prefix: string,
  origin: WGS84Point,
  destination: WGS84Point,
  waypoint?: WGS84Point,
  avoidHighway?: boolean,
  priority: RoutePriority = "RECOMMEND",
): string {
  const points = waypoint ? [origin, destination, waypoint] : [origin, destination];
  const coordinates = points.map(({ lng, lat }) => `${lng},${lat}`).join(";");
  const hash = createHash("sha256").update(coordinates).digest("hex").slice(0, 24);
  const avoid = avoidHighway ? ":avoid" : "";
  return `${prefix}:route:v2:${hash}${avoid}:priority=${priority}`;
}

function pointsHash(points: ReadonlyArray<WGS84Point>): string {
  return createHash("sha256")
    .update(points.map((point) => `${point.lat.toFixed(6)},${point.lng.toFixed(6)}`).join(";"))
    .digest("hex")
    .slice(0, 24);
}

/** Valhalla 기본 폴리라인 map-match 결과 캐시 키. */
export function valhallaTraceRouteKey(
  prefix: string,
  polyline: ReadonlyArray<WGS84Point>,
  avoidHighway?: boolean,
  routingOrigin?: WGS84Point,
  routingDestination?: WGS84Point,
): string {
  const avoid = avoidHighway ? ":avoid" : "";
  const endpoints = [
    routingOrigin ?? polyline[0],
    routingDestination ?? polyline.at(-1),
  ].filter((point): point is WGS84Point => point != null);
  // 분리 trace 실패·복구 결과와 endpoint 보정 결과를 기존 캐시와 섞지 않는다.
  // Kakao 형상은 같아도 내부 endpoint 보정 좌표가 다르면 결과가 달라진다.
  return `${prefix}:valhalla:trace:v4:${pointsHash([...endpoints, ...polyline])}${avoid}`;
}

/** Valhalla 출발지·경유지·목적지 경로 캐시 키. */
export function valhallaRouteKey(
  prefix: string,
  origin: WGS84Point,
  destination: WGS84Point,
  waypoint?: WGS84Point,
): string {
  return `${prefix}:valhalla:route:${pointsHash(
    waypoint ? [origin, waypoint, destination] : [origin, destination],
  )}`;
}

/** 후보의 거리·시간을 O/D별로 묶는다. 기존 전체 경로 캐시와 분리한다. */
export function valhallaMeasurementKey(
  prefix: string,
  origin: WGS84Point,
  destination: WGS84Point,
  baseUrl: string,
  avoidHighway?: boolean,
): string {
  const source = createHash("sha256").update(baseUrl.replace(/\/$/, "")).digest("hex").slice(0, 12);
  const avoid = avoidHighway ? ":avoid" : "";
  return `${prefix}:valhalla:measurements:v1:${source}:${pointsHash([origin, destination])}${avoid}`;
}

/**
 * 장소 검색 캐시 키 (24시간 TTL).
 * Phase 4 (카카오 infra)에서 사용.
 */
export function placeKey(prefix: string, query: string): string {
  return `${prefix}:place:${encodeURIComponent(query)}`;
}
