/**
 * Valhalla route·trace_route 어댑터.
 * 이 파일 밖에서는 Valhalla 요청 필드와 응답 구조를 알지 못하게 합니다.
 */

import { env } from "@/infra/env";
import {
  distanceM,
  pointToPolylineDistanceM,
  wgs84ToProjected,
} from "@/domain/geo";
import {
  VALHALLA_CHUNK_JOIN_TOLERANCE_M,
  DETOUR_CAP_RATIO,
  DETOUR_TIME_CAP_RATIO,
  VALHALLA_REPAIR_ANCHOR_TOLERANCE_M,
  VALHALLA_REPAIR_WINDOW_POINTS,
  VALHALLA_TRACE_MAX_CHUNK_DISTANCE_M,
  VALHALLA_TRACE_MAX_SEARCH_RADIUS_M,
} from "@/domain/params";
import type { BaseRoute, WGS84Point } from "@/domain/types";
import { ValhallaResponseSchema, ValhallaSummaryResponseSchema } from "./schema";
import { decodePolyline6, mapValhallaResponse } from "./mapper";
import { postValhallaJson } from "./http";

export interface ValhallaRouteOptions {
  origin: WGS84Point;
  destination: WGS84Point;
  waypoint?: WGS84Point;
  /** waypoint와 달리 경유 정차가 아닌, 반드시 지나가야 하는 연결 문맥점들 */
  throughPoints?: ReadonlyArray<WGS84Point>;
  avoidHighway?: boolean;
  baseUrl?: string;
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface ValhallaTraceRouteOptions {
  polyline: ReadonlyArray<WGS84Point>;
  /** Kakao 폴리라인 형상은 유지하고 Valhalla 내부 endpoint만 교체한다. */
  routingOrigin?: WGS84Point;
  routingDestination?: WGS84Point;
  avoidHighway?: boolean;
  baseUrl?: string;
  timeoutMs: number;
  signal?: AbortSignal;
}

function endpoint(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/$/, "")}/${path}`;
}

function location(point: WGS84Point, type: "break" | "via" | "through") {
  return { lat: point.lat, lon: point.lng, type };
}

function throughLocation(point: WGS84Point) {
  return location(point, "through");
}

function routeLocations(options: ValhallaRouteOptions) {
  return [
    location(options.origin, "break"),
    ...(options.waypoint ? [location(options.waypoint, "break")] : []),
    ...(options.throughPoints ?? []).map(throughLocation),
    location(options.destination, "break"),
  ];
}

function autoCosting(avoidHighway?: boolean) {
  return {
    costing: "auto",
    ...(avoidHighway ? { costing_options: { auto: { use_highways: 0 } } } : {}),
  };
}

function parseResponse(raw: unknown) {
  const parsed = ValhallaResponseSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`Valhalla 응답 파싱 실패: ${parsed.error.message}`);
  }
  return parsed.data;
}

function isTraceDistanceLimitError(error: unknown): boolean {
  return error instanceof Error && /Path distance exceeds the max distance limit/i.test(error.message);
}

function routingPolyline(
  polyline: ReadonlyArray<WGS84Point>,
  origin: WGS84Point,
  destination: WGS84Point,
): WGS84Point[] {
  return polyline.map((point, index) =>
    index === 0
      ? origin
      : index === polyline.length - 1
        ? destination
        : point,
  );
}

function splitTracePolyline(polyline: ReadonlyArray<WGS84Point>): WGS84Point[][] {
  const chunks: WGS84Point[][] = [];
  let start = 0;
  let lengthM = 0;
  for (let index = 1; index < polyline.length; index++) {
    const segmentM = distanceM(
      wgs84ToProjected(polyline[index - 1]),
      wgs84ToProjected(polyline[index]),
    );
    if (index > start + 1 && lengthM + segmentM > VALHALLA_TRACE_MAX_CHUNK_DISTANCE_M) {
      chunks.push(polyline.slice(start, index));
      start = index - 1;
      lengthM = segmentM;
    } else {
      lengthM += segmentM;
    }
  }
  chunks.push(polyline.slice(start));
  return chunks;
}

async function mapMatchLongPolyline(
  options: ValhallaTraceRouteOptions,
  origin: WGS84Point,
  destination: WGS84Point,
  deadline: number,
): Promise<BaseRoute> {
  const chunks = splitTracePolyline(routingPolyline(options.polyline, origin, destination));
  if (chunks.length === 1) {
    const remainingMs = deadline - performance.now();
    if (remainingMs <= 0) {
      throw new Error("Valhalla map-match 결과가 시간 예산을 초과했습니다.");
    }
    // 점 두 개 사이의 단일 선분 자체가 180km를 넘으면 더 쪼갤
    // 도로 문맥점이 없으므로 무한 재귀 대신 연결된 O/D route를 사용한다.
    return fetchValhallaRoute({
      origin,
      destination,
      avoidHighway: options.avoidHighway,
      baseUrl: options.baseUrl,
      timeoutMs: remainingMs,
      signal: options.signal,
    });
  }
  const routes: BaseRoute[] = [];
  for (const [index, chunk] of chunks.entries()) {
    const remainingMs = deadline - performance.now();
    if (remainingMs <= 0) {
      throw new Error("Valhalla map-match 결과가 시간 예산을 초과했습니다.");
    }
    routes.push(await mapMatchValhallaRoute({
      polyline: chunk,
      ...(index === 0 ? { routingOrigin: origin } : {}),
      ...(index === chunks.length - 1 ? { routingDestination: destination } : {}),
      avoidHighway: options.avoidHighway,
      baseUrl: options.baseUrl,
      timeoutMs: remainingMs,
      signal: options.signal,
    }));
  }

  return {
    distanceM: routes.reduce((total, route) => total + route.distanceM, 0),
    durationS: routes.reduce((total, route) => total + route.durationS, 0),
    polyline: routes.reduce<WGS84Point[]>((points, route) => {
      const first = route.polyline[0];
      const overlap = points.length > 0 && first &&
        distanceM(wgs84ToProjected(points.at(-1)!), wgs84ToProjected(first)) <= VALHALLA_CHUNK_JOIN_TOLERANCE_M;
      return points.concat(overlap ? route.polyline.slice(1) : route.polyline);
    }, []),
  };
}

export async function fetchValhallaRoute(
  options: ValhallaRouteOptions,
): Promise<BaseRoute> {
  const baseUrl = options.baseUrl ?? env.VALHALLA_BASE_URL;
  const raw = await postValhallaJson(
    endpoint(baseUrl, "route"),
    { locations: routeLocations(options), ...autoCosting(options.avoidHighway), units: "kilometers" },
    options.timeoutMs,
    options.signal,
  );
  return mapValhallaResponse(parseResponse(raw));
}

/**
 * 원본 좌표를 Valhalla 도로망에 상관시켜 endpoint만 반환한다.
 * 반환된 전체 경로는 최종 경로로 사용하지 않는다.
 */
export async function resolveValhallaEndpoints(
  options: ValhallaRouteOptions,
): Promise<{ origin: WGS84Point; destination: WGS84Point }> {
  const route = await fetchValhallaRoute(options);
  const origin = route.polyline[0];
  const destination = route.polyline.at(-1);
  if (!origin || !destination) {
    throw new Error("Valhalla endpoint 보정 결과에 출발지·도착지가 없습니다.");
  }
  return { origin, destination };
}

/** 같은 route 탐색에서 거리·시간만 읽고 폴리라인 복호화와 길안내 생성을 생략한다. */
export async function fetchValhallaRouteSummary(
  options: ValhallaRouteOptions,
): Promise<Pick<BaseRoute, "distanceM" | "durationS">> {
  const raw = await postValhallaJson(
    endpoint(options.baseUrl ?? env.VALHALLA_BASE_URL, "route"),
    {
      locations: [
        ...routeLocations(options),
      ],
      ...autoCosting(options.avoidHighway), units: "kilometers", directions_type: "none",
    },
    options.timeoutMs,
    options.signal,
  );
  const parsed = ValhallaSummaryResponseSchema.safeParse(raw);
  if (!parsed.success) throw new Error(`Valhalla 거리·시간 응답 파싱 실패: ${parsed.error.message}`);
  return {
    distanceM: Math.round(parsed.data.trip.summary.length * 1000),
    durationS: Math.round(parsed.data.trip.summary.time),
  };
}

export async function mapMatchValhallaRoute(
  options: ValhallaTraceRouteOptions,
): Promise<BaseRoute> {
  if (options.polyline.length < 2) {
    throw new Error("Valhalla map-match에는 두 개 이상의 폴리라인 점이 필요합니다.");
  }

  const routingOrigin = options.routingOrigin ?? options.polyline[0];
  const routingDestination = options.routingDestination ?? options.polyline.at(-1);
  if (!routingOrigin || !routingDestination) {
    throw new Error("Valhalla map-match endpoint가 없습니다.");
  }
  const shape = options.polyline.map((point, index) =>
    location(
      index === 0
        ? routingOrigin
        : index === options.polyline.length - 1
          ? routingDestination
          : point,
      index === 0 || index === options.polyline.length - 1 ? "break" : "via",
    ),
  );
  const baseUrl = options.baseUrl ?? env.VALHALLA_BASE_URL;
  const maxSearchRadiusM = VALHALLA_TRACE_MAX_SEARCH_RADIUS_M;
  const origin = wgs84ToProjected(routingOrigin);
  const destination = wgs84ToProjected(routingDestination);
  const deadline = performance.now() + options.timeoutMs;
  let splitResponse: ReturnType<typeof parseResponse> | undefined;
  for (const searchRadiusM of [undefined, maxSearchRadiusM]) {
    const remainingMs = deadline - performance.now();
    if (remainingMs <= 0) break;
    let response: ReturnType<typeof parseResponse>;
    try {
      response = parseResponse(await postValhallaJson(
        endpoint(baseUrl, "trace_route"),
        {
          shape,
          ...autoCosting(options.avoidHighway),
          shape_match: "map_snap",
          directions_options: { units: "kilometers" },
          ...(searchRadiusM == null ? {} : { trace_options: { search_radius: searchRadiusM } }),
        },
        remainingMs,
        options.signal,
      ));
    } catch (error) {
      if (isTraceDistanceLimitError(error)) {
        return mapMatchLongPolyline(options, routingOrigin, routingDestination, deadline);
      }
      throw error;
    }
    const route = mapValhallaResponse(response);
    const start = wgs84ToProjected(route.polyline[0]);
    const end = wgs84ToProjected(route.polyline[route.polyline.length - 1]);
    // best_paths 기본값(1)에서 alternates는 끊긴 나머지 구간이다.
    if (!response.alternates?.length && route.polyline.length >= 2 &&
        distanceM(origin, start) <= maxSearchRadiusM &&
        distanceM(destination, end) <= maxSearchRadiusM) {
      return route;
    }
    splitResponse = response;
  }

  // trace_route가 끊긴 경우에도 Kakao의 거리·시간을 사용하지 않는다.
  // 먼저 O/D 직접 route를 기준 경로로 확보하고, 그보다 Kakao 형상을 더 잘
  // 보존하는 through-anchor 복구 후보가 있을 때만 후보를 선택한다.
  const remainingMs = deadline - performance.now();
  if (remainingMs <= 0) {
    throw new Error("Valhalla map-match 결과가 출발지와 목적지를 잇는 전체 경로가 아닙니다.");
  }

  let baseline: BaseRoute;
  try {
    baseline = await fetchValhallaRoute({
      origin: routingOrigin,
      destination: routingDestination,
      avoidHighway: options.avoidHighway,
      baseUrl: options.baseUrl,
      timeoutMs: remainingMs,
      signal: options.signal,
    });
  } catch {
    throw new Error("Valhalla map-match 결과가 출발지와 목적지를 잇는 전체 경로가 아닙니다.");
  }
  if (!isRouteEndpointValid(baseline, routingOrigin, routingDestination)) {
    throw new Error("Valhalla map-match 결과가 출발지와 목적지를 잇는 전체 경로가 아닙니다.");
  }

  if (!splitResponse?.alternates?.length || splitResponse.alternates.length !== 1) {
    return baseline;
  }

  const primaryPoints = decodeResponseShape(splitResponse);
  const alternatePoints = decodeAlternateShape(splitResponse.alternates[0]);
  const primaryEnd = primaryPoints.at(-1);
  const alternateStart = alternatePoints[0];
  if (!primaryEnd || !alternateStart) return baseline;

  const primaryIndex = responseOriginalIndex(splitResponse.trip.locations, primaryEnd, options.polyline);
  const alternateIndex = responseOriginalIndex(
    splitResponse.alternates[0].trip.locations,
    alternateStart,
    options.polyline,
  );
  if (primaryIndex >= alternateIndex) return baseline;

  const baselineQuality = routeQuality(baseline, options.polyline);
  const maxDistanceM = baseline.distanceM * (1 + DETOUR_CAP_RATIO);
  const maxDurationS = baseline.durationS * (1 + DETOUR_TIME_CAP_RATIO);
  const candidateWindows = VALHALLA_REPAIR_WINDOW_POINTS.filter(
    (window) => primaryIndex - window >= 0 && alternateIndex + window < options.polyline.length,
  );
  if (candidateWindows.length === 0) return baseline;

  const candidateTimeoutMs = Math.max(1, deadline - performance.now());
  const candidates = await Promise.allSettled(candidateWindows.map(async (window) => {
    const throughPoints = dedupeThroughPoints([
      options.polyline[primaryIndex - window],
      primaryEnd,
      alternateStart,
      options.polyline[alternateIndex + window],
    ], routingOrigin, routingDestination);
    const route = await fetchValhallaRoute({
      origin: routingOrigin,
      destination: routingDestination,
      throughPoints,
      avoidHighway: options.avoidHighway,
      baseUrl: options.baseUrl,
      timeoutMs: candidateTimeoutMs,
      signal: options.signal,
    });
    if (!isRepairCandidateValid(
      route,
      routingOrigin,
      routingDestination,
      primaryEnd,
      alternateStart,
      maxDistanceM,
      maxDurationS,
    )) {
      return null;
    }
    return { route, quality: routeQuality(route, options.polyline), window };
  }));

  let selected = baseline;
  let selectedQuality = baselineQuality;
  let selectedWindow = Number.POSITIVE_INFINITY;
  for (const result of candidates) {
    if (result.status !== "fulfilled" || result.value == null) continue;
    const candidate = result.value;
    if (isBetterRoute(candidate.quality, selectedQuality) ||
        (sameQuality(candidate.quality, selectedQuality) && candidate.window < selectedWindow)) {
      selected = candidate.route;
      selectedQuality = candidate.quality;
      selectedWindow = candidate.window;
    }
  }
  return selected;
}

function decodeResponseShape(response: ReturnType<typeof parseResponse>): WGS84Point[] {
  return response.trip.legs.flatMap((leg, index) => {
    const points = decodePolyline6(leg.shape);
    return index === 0 ? points : points.slice(1);
  });
}

function decodeAlternateShape(alternate: NonNullable<ReturnType<typeof parseResponse>["alternates"]>[number]): WGS84Point[] {
  return alternate.trip.legs.flatMap((leg, index) => {
    const points = decodePolyline6(leg.shape);
    return index === 0 ? points : points.slice(1);
  });
}

function responseOriginalIndex(
  locations: ReturnType<typeof parseResponse>["trip"]["locations"],
  endpoint: WGS84Point,
  reference: ReadonlyArray<WGS84Point>,
): number {
  const indexed = locations?.filter((location) => location.original_index != null) ?? [];
  const closest = indexed
    .map((location) => ({ location, distance: distanceM(wgs84ToProjected({ _brand: "WGS84", lat: location.lat, lng: location.lon }), wgs84ToProjected(endpoint)) }))
    .sort((a, b) => a.distance - b.distance)[0];
  if (closest?.location.original_index != null && closest.distance <= VALHALLA_REPAIR_ANCHOR_TOLERANCE_M) {
    return closest.location.original_index;
  }
  return nearestPointIndex(endpoint, reference);
}

function nearestPointIndex(point: WGS84Point, reference: ReadonlyArray<WGS84Point>): number {
  let index = 0;
  let best = Number.POSITIVE_INFINITY;
  const projected = wgs84ToProjected(point);
  for (let i = 0; i < reference.length; i++) {
    const next = distanceM(projected, wgs84ToProjected(reference[i]));
    if (next < best) { best = next; index = i; }
  }
  return index;
}

function dedupeThroughPoints(
  points: ReadonlyArray<WGS84Point>,
  origin: WGS84Point,
  destination: WGS84Point,
): WGS84Point[] {
  return points.filter((point, index, all) => {
    if (index > 0 && point.lat === all[index - 1].lat && point.lng === all[index - 1].lng) return false;
    if (point.lat === origin.lat && point.lng === origin.lng) return false;
    if (point.lat === destination.lat && point.lng === destination.lng) return false;
    return true;
  });
}

function routeQuality(route: BaseRoute, reference: ReadonlyArray<WGS84Point>): { shapeErrorM: number; distanceM: number; durationS: number } {
  const projectedRoute = route.polyline.map(wgs84ToProjected);
  const shapeErrorM = reference.reduce(
    (sum, point) => sum + pointToPolylineDistanceM(wgs84ToProjected(point), projectedRoute),
    0,
  ) / reference.length;
  return { shapeErrorM, distanceM: route.distanceM, durationS: route.durationS };
}

function isBetterRoute(
  candidate: { shapeErrorM: number; distanceM: number; durationS: number },
  current: { shapeErrorM: number; distanceM: number; durationS: number },
): boolean {
  if (candidate.shapeErrorM !== current.shapeErrorM) return candidate.shapeErrorM < current.shapeErrorM;
  if (candidate.distanceM !== current.distanceM) return candidate.distanceM < current.distanceM;
  return candidate.durationS < current.durationS;
}

function sameQuality(
  a: { shapeErrorM: number; distanceM: number; durationS: number },
  b: { shapeErrorM: number; distanceM: number; durationS: number },
): boolean {
  return a.shapeErrorM === b.shapeErrorM && a.distanceM === b.distanceM && a.durationS === b.durationS;
}

function isRepairCandidateValid(
  route: BaseRoute,
  origin: WGS84Point,
  destination: WGS84Point,
  firstAnchor: WGS84Point,
  secondAnchor: WGS84Point,
  maxDistanceM: number,
  maxDurationS: number,
): boolean {
  if (route.distanceM > maxDistanceM || route.durationS > maxDurationS) return false;
  if (!isRouteEndpointValid(route, origin, destination)) return false;
  const projected = route.polyline.map(wgs84ToProjected);
  const first = wgs84ToProjected(firstAnchor);
  const second = wgs84ToProjected(secondAnchor);
  let firstIndex = -1;
  let secondIndex = -1;
  let firstDistance = Number.POSITIVE_INFINITY;
  let secondDistance = Number.POSITIVE_INFINITY;
  for (let index = 0; index < projected.length; index++) {
    const firstCandidate = distanceM(projected[index], first);
    const secondCandidate = distanceM(projected[index], second);
    if (firstCandidate < firstDistance) { firstDistance = firstCandidate; firstIndex = index; }
    if (secondCandidate < secondDistance) { secondDistance = secondCandidate; secondIndex = index; }
  }
  return firstDistance <= VALHALLA_REPAIR_ANCHOR_TOLERANCE_M &&
    secondDistance <= VALHALLA_REPAIR_ANCHOR_TOLERANCE_M &&
    firstIndex < secondIndex;
}

function isRouteEndpointValid(
  route: BaseRoute,
  origin: WGS84Point,
  destination: WGS84Point,
): boolean {
  const start = route.polyline[0];
  const end = route.polyline.at(-1);
  if (!start || !end) return false;
  return distanceM(wgs84ToProjected(origin), wgs84ToProjected(start)) <= VALHALLA_TRACE_MAX_SEARCH_RADIUS_M &&
    distanceM(wgs84ToProjected(destination), wgs84ToProjected(end)) <= VALHALLA_TRACE_MAX_SEARCH_RADIUS_M;
}
