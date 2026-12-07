/**
 * 오케스트레이터 — 카카오의 내비추천·최소시간·거리우선 기본 경로를 비교한다.
 * 검색에서는 DB 공간 후보를 모은 뒤 Valhalla로 기본 경로를 map-match하고 후보별
 * 경유 경로를 계산한다. 최종 상세 경로는 기존처럼 Kakao가 담당한다.
 */

import { getRoute } from "./route-service";
import { collectStations } from "./station-service";
import { computeReferencePrice } from "./price-service";
import { logSearch } from "./event-service";
import { createRouteMeasurements } from "./valhalla-measurement-service";
import type { RouteMeasurements } from "@/infra/cache/valhalla-measurements";
import { getRedis } from "@/infra/cache/redis";
import { getDb } from "@/infra/db/client";
import { findNearestRoadLinkProbes } from "@/infra/db/repositories";
import { env } from "@/infra/env";
import { wgs84ToProjected, pointToPolylineDistanceM } from "@/domain/geo";
import {
  classifyRoadLinkDirections,
  routeHeadingAtPoint,
} from "@/domain/road-direction";
import {
  isOutOfRange,
  classifyByDetour,
  detourSearchRadiusM,
} from "@/domain/tier";
import { computeDetourFromRoutes } from "@/domain/detour";
import {
  netSaving,
  totalCost,
  computeScores,
  exceedsDetourCap,
  scoreByMode,
} from "@/domain/pricing";
import { buildReason } from "@/domain/reason";
import {
  T2_MAX,
  ON_ROUTE_PREFILTER_MAX_M,
  MAX_RESULTS,
  MIN_ROUTE_DISTANCE,
  DEFAULT_MAX_DETOUR_DISTANCE_KM,
  VALHALLA_ROUTE_CONCURRENCY,
  VALHALLA_TIMEOUT_MS,
  VALHALLA_CACHE_TTL_S,
  VALHALLA_MEASUREMENT_BATCH_SIZE,
} from "@/domain/params";
import { valhallaTraceRouteKey } from "@/infra/cache/keys";
import {
  mapMatchValhallaRoute,
  resolveValhallaEndpoints,
} from "@/infra/valhalla/client";
import { KakaoDirectionsError } from "@/infra/kakao/mobility";
import type {
  SearchInput,
  SearchResult,
  Candidate,
  BaseRoute,
  RefuelPoint,
  Tier,
  Mode,
  Vehicle,
  Warning,
  RefPriceSource,
  RoutePriority,
  RouteVariant,
  WGS84Point,
} from "@/domain/types";
import { wgs84 } from "@/domain/types";
import type { RedisLike } from "./route-service";
import type { Db } from "@/infra/db/client";

export type ProgressStep = "ROUTE" | "COLLECT" | "EXPAND" | "PRECISE";
export type ProgressEvent =
  | { type: "progress"; step: ProgressStep; radiusM?: number }
  | { type: "base_route"; data: BaseRoute }
  | {
      type: "partial";
      data: {
        candidates: Candidate[];
        referencePrice: number | null;
        refPriceSource: RefPriceSource | null;
        expansion: SearchResult["expansion"];
        baseRoutes: RouteVariant[];
        routingOrigin?: WGS84Point;
        routingDestination?: WGS84Point;
      };
    }
  | { type: "warning"; data: Warning };
export type OnProgress = (event: ProgressEvent) => void;

export interface SearchDeps {
  redis?: RedisLike;
  db?: Db;
  prefix?: string;
  now?: Date;
  jsonFallback?: boolean;
  signal?: AbortSignal;
  valhallaBaseUrl?: string;
  valhallaTimeoutMs?: number;
  valhallaConcurrency?: number;
}

interface InternalCandidate {
  station: RefuelPoint;
  price: number;
  pricedOn: string | null;
  route: RouteVariant;
  dPerp: number;
  tier: Tier;
  detourDistanceM: number;
  detourDurationS: number;
  tollWon?: number;
  precise: boolean;
  viaDistanceM?: number;
  viaDurationS?: number;
}

const BASE_PRIORITIES: readonly RoutePriority[] = [
  "RECOMMEND",
  "TIME",
  "DISTANCE",
];

// 검색 응답에 담을 공통 후보는 항상 기본 "추천" 기준으로 선정한다.
// input.mode는 API 호환성을 위해 받지만, 화면에서 받은 후보를 다시 정렬하는 용도다.
const SEARCH_SELECTION_MODE: Mode = "balanced";

function priorityRank(priority: RoutePriority): number {
  return BASE_PRIORITIES.indexOf(priority);
}

function pricedOnToDate(pricedOn: string | null): Date | undefined {
  return pricedOn ? new Date(`${pricedOn}T00:00:00Z`) : undefined;
}

/** Kakao가 같은 경로를 priority만 달리해 돌려줘도 회랑·정밀 계산을 반복하지 않는다. */
function routeFingerprint(route: BaseRoute): string {
  return route.polyline
    .map((point) => `${point.lat.toFixed(6)},${point.lng.toFixed(6)}`)
    .join(";");
}

function dedupeBaseRoutes(routes: RouteVariant[]): RouteVariant[] {
  const seen = new Set<string>();
  return routes.filter((variant) => {
    const key = routeFingerprint(variant.route);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function toInternalCandidates(
  stations: Array<{
    station: RefuelPoint;
    price: number;
    pricedOn: string | null;
  }>,
  route: RouteVariant,
  maxDistanceM: number,
): InternalCandidate[] {
  const projectedPolyline = route.route.polyline.map(wgs84ToProjected);
  const result: InternalCandidate[] = [];
  for (const { station, price, pricedOn } of stations) {
    const dPerp = pointToPolylineDistanceM(
      wgs84ToProjected(station.location),
      projectedPolyline,
    );
    if (dPerp > maxDistanceM || isOutOfRange(dPerp)) continue;
    result.push({
      station,
      price,
      pricedOn,
      route,
      dPerp,
      tier: "DETOUR",
      // Valhalla 실측 전에는 우회량을 확정하지 않는다.
      detourDistanceM: 0,
      detourDurationS: 0,
      precise: false,
    });
  }
  return result;
}

async function collectInternalCandidates(
  routes: readonly RouteVariant[],
  options: {
    marginM: number;
    maxDistanceM: number;
    fuel: SearchInput["vehicle"]["fuel"];
    filters: {
      facilities: SearchInput["filters"]["facilities"];
      brands: SearchInput["filters"]["brands"];
      kpetroOnly: boolean;
      selfOnly: boolean;
    };
    now: Date;
    db: Db;
  },
): Promise<InternalCandidate[]> {
  const collected = await Promise.all(
    routes.map(async (route) => ({
      route,
      collected: await collectStations({
        referencePoints: route.route.polyline.map(wgs84ToProjected),
        marginM: options.marginM,
        fuel: options.fuel,
        filters: options.filters,
        now: options.now,
        db: options.db,
      }),
    })),
  );
  return collected.flatMap(({ route, collected: found }) =>
    toInternalCandidates(found.stations, route, options.maxDistanceM),
  );
}

function candidateKey(item: InternalCandidate): string {
  return `${item.station.id}:${routeFingerprint(item.route.route)}`;
}

function dedupeByCandidateKey(
  pool: readonly InternalCandidate[],
): InternalCandidate[] {
  const seen = new Set<string>();
  return pool.filter((item) => {
    const key = candidateKey(item);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** 기준가 표본은 한 주유소가 여러 회랑에 놓여도 한 번만 넣는다. */
function dedupeForReference(pool: InternalCandidate[]): InternalCandidate[] {
  const byStation = new Map<string, InternalCandidate>();
  for (const item of pool) {
    const previous = byStation.get(item.station.id);
    if (
      !previous ||
      item.dPerp < previous.dPerp ||
      (item.dPerp === previous.dPerp &&
        priorityRank(item.route.priority) <
          priorityRank(previous.route.priority))
    ) {
      byStation.set(item.station.id, item);
    }
  }
  return [...byStation.values()];
}

/** 동일 주유소는 실제 총 경로 시간·거리, 실제 우회량, 기본 경로 우선순위 순으로 하나만 남긴다. */
function isBetterVariant(
  next: InternalCandidate,
  current: InternalCandidate,
): boolean {
  const comparisons: Array<[number, number]> = [
    [next.viaDurationS ?? next.detourDurationS, current.viaDurationS ?? current.detourDurationS],
    [next.viaDistanceM ?? next.detourDistanceM, current.viaDistanceM ?? current.detourDistanceM],
    [next.detourDurationS, current.detourDurationS],
    [next.detourDistanceM, current.detourDistanceM],
    [priorityRank(next.route.priority), priorityRank(current.route.priority)],
  ];
  for (const [a, b] of comparisons) {
    if (a !== b) return a < b;
  }
  return false;
}

function dedupeByStation(pool: InternalCandidate[]): InternalCandidate[] {
  const byStation = new Map<string, InternalCandidate>();
  for (const item of pool) {
    const previous = byStation.get(item.station.id);
    if (!previous || isBetterVariant(item, previous))
      byStation.set(item.station.id, item);
  }
  return [...byStation.values()];
}

/**
 * STAGE 1 후보가 Valhalla의 짧은 우회만으로 경로상으로 오표시되지 않게 한다.
 * 방향 데이터가 없거나 계산할 수 없으면 기존 실측 결과를 보존한다 — 표준
 * 링크에는 주유소 진입구가 없기 때문이다.
 */
async function applyRoadDirectionGate(
  candidates: readonly InternalCandidate[],
  db: Db,
): Promise<InternalCandidate[]> {
  if (candidates.length === 0) return [];

  const stationPoints = [
    ...new Map(
      candidates.map((candidate) => [
        candidate.station.id,
        {
          stationId: candidate.station.id,
          point: wgs84ToProjected(candidate.station.location),
        },
      ]),
    ).values(),
  ];

  let probes: Awaited<ReturnType<typeof findNearestRoadLinkProbes>>;
  try {
    probes = await findNearestRoadLinkProbes(stationPoints, db);
  } catch {
    // 방향 보조 데이터 장애가 검색 전체를 중단시키지 않도록 UNKNOWN으로 보존한다.
    return [...candidates];
  }

  const probeByStationId = new Map(probes.map((probe) => [probe.stationId, probe]));

  return candidates.map((candidate) => {
    if (candidate.tier !== "ON_ROUTE") return candidate;

    const probe = probeByStationId.get(candidate.station.id);
    if (!probe) return candidate;

    const routeHeading = routeHeadingAtPoint(
      wgs84ToProjected(candidate.station.location),
      candidate.route.route.polyline.map(wgs84ToProjected),
    );
    const direction = classifyRoadLinkDirections(routeHeading, [probe.headingRad]);
    if (direction !== "OPPOSITE_DIRECTION") return candidate;

    return { ...candidate, tier: "DETOUR" };
  });
}

function finalizeCandidates(
  internal: InternalCandidate[],
  priceRefWon: number | null,
  vehicle: Vehicle,
  mode: Mode,
  hasFacilityFilter: boolean,
): Candidate[] {
  const withScores = internal.map((ic) => {
    const totalCostWon = totalCost({
      priceStationWon: ic.price,
      refuelAmountL: vehicle.refuelAmountL,
      detourDistanceM: ic.detourDistanceM,
      efficiencyKmPerL: vehicle.efficiencyKmPerL,
    });
    const scores = computeScores({
      priceStationWon: ic.price,
      refuelAmountL: vehicle.refuelAmountL,
      detourDistanceM: ic.detourDistanceM,
      detourDurationS: ic.detourDurationS,
      efficiencyKmPerL: vehicle.efficiencyKmPerL,
      timeValuePerMin: vehicle.timeValuePerMin,
    });
    const netSavingWon =
      priceRefWon == null
        ? 0
        : netSaving({
            priceRefWon,
            priceStationWon: ic.price,
            refuelAmountL: vehicle.refuelAmountL,
            detourDistanceM: ic.detourDistanceM,
            efficiencyKmPerL: vehicle.efficiencyKmPerL,
          });
    return { ic, totalCostWon, scores, netSavingWon };
  });
  const priceRank = new Map(
    [...withScores]
      .sort((a, b) => a.ic.price - b.ic.price)
      .map((item, index) => [item.ic.station.id, index + 1]),
  );
  const sorted = [...withScores].sort((a, b) => {
    const byMode =
      priceRefWon == null
        ? a.ic.price - b.ic.price
        : scoreByMode(a.scores, mode) - scoreByMode(b.scores, mode);
    if (byMode !== 0) return byMode;
    const byPrecise = Number(b.ic.precise) - Number(a.ic.precise);
    if (byPrecise !== 0) return byPrecise;
    return a.ic.station.id.localeCompare(b.ic.station.id);
  });
  return sorted.map((item, index) => ({
    station: item.ic.station,
    price: item.ic.price,
    dPerp: item.ic.dPerp,
    tier: item.ic.tier,
    detour: {
      precise: item.ic.precise,
      distanceM: item.ic.detourDistanceM,
      durationS: item.ic.detourDurationS,
      tollWon: item.ic.tollWon,
    },
    netSaving: item.netSavingWon,
    totalCost: item.totalCostWon,
    scores: item.scores,
    reason: buildReason({
      rank: index + 1,
      tier: item.ic.tier,
      priceRefWon: priceRefWon ?? item.ic.price,
      priceStationWon: item.ic.price,
      priceRankAmongAll: priceRank.get(item.ic.station.id)!,
      totalCandidates: withScores.length,
      detourDistanceM: item.ic.detourDistanceM,
      detourDurationS: item.ic.detourDurationS,
      precise: item.ic.precise,
      hasFacilityMatch: hasFacilityFilter,
      mode,
      netSavingWon: priceRefWon == null ? null : item.netSavingWon,
    }),
    priceUpdatedAt: pricedOnToDate(item.ic.pricedOn),
    routePriority: item.ic.route.priority,
  }));
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const workerCount = Math.min(Math.max(1, concurrency), items.length);

  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (true) {
        const index = nextIndex++;
        if (index >= items.length) return;
        results[index] = await worker(items[index]);
      }
    }),
  );

  return results;
}

interface BaselineResult {
  key: string;
  route: BaseRoute | null;
}

interface BaseRouteFetchResult {
  routes: RouteVariant[];
  failures: unknown[];
  endpointErrors: Set<"origin" | "destination">;
  routeCalls: number;
  routingOrigin: WGS84Point;
  routingDestination: WGS84Point;
}

async function fetchBaseRoutes(
  input: SearchInput,
  options: {
    origin: WGS84Point;
    destination: WGS84Point;
    redis: RedisLike;
    prefix: string;
    valhallaBaseUrl?: string;
    valhallaTimeoutMs: number;
    signal?: AbortSignal;
  },
): Promise<BaseRouteFetchResult> {
  const request = async (
    origin: WGS84Point,
    destination: WGS84Point,
  ): Promise<{
    routes: RouteVariant[];
    failures: unknown[];
    endpointErrors: Set<"origin" | "destination">;
    routeCalls: number;
  }> => {
    const results = await Promise.allSettled(
      BASE_PRIORITIES.map(async (priority) => {
        const route = await getRoute({
          origin,
          destination,
          fuel: input.vehicle.fuel,
          avoidHighway: input.avoidHighway,
          priority,
          redis: options.redis,
          prefix: options.prefix,
          signal: options.signal,
        });
        if (route.polyline.length < 2) {
          throw new Error(`카카오 ${priority} 기본 경로의 폴리라인에 점이 부족합니다.`);
        }
        return { priority, route };
      }),
    );
    const endpointErrors = new Set<"origin" | "destination">();
    const failures = results.flatMap((result) => {
      if (result.status === "fulfilled") return [];
      const reason = result.reason;
      if (reason instanceof KakaoDirectionsError &&
          (reason.endpoint === "origin" || reason.endpoint === "destination")) {
        endpointErrors.add(reason.endpoint);
      }
      return [reason];
    });
    return {
      routes: results.flatMap((result) =>
        result.status === "fulfilled" ? [result.value] : [],
      ),
      failures,
      endpointErrors,
      routeCalls: BASE_PRIORITIES.length,
    };
  };

  const initial = await request(options.origin, options.destination);
  let routeCalls = initial.routeCalls;
  options.signal?.throwIfAborted();
  if (initial.endpointErrors.size === 0) {
    return {
      ...initial,
      routeCalls,
      routingOrigin: options.origin,
      routingDestination: options.destination,
    };
  }

  // 카카오가 endpoint 도로를 찾지 못한 경우에만 Valhalla를 1회 호출한다.
  // Valhalla의 전체 경로는 사용하지 않고, 도로에 붙은 endpoint만 재사용한다.
  let resolved: Awaited<ReturnType<typeof resolveValhallaEndpoints>>;
  try {
    resolved = await resolveValhallaEndpoints({
      origin: input.origin,
      destination: input.destination,
      baseUrl: options.valhallaBaseUrl,
      avoidHighway: input.avoidHighway,
      timeoutMs: options.valhallaTimeoutMs,
      signal: options.signal,
    });
  } catch {
    return {
      ...initial,
      routeCalls,
      routingOrigin: options.origin,
      routingDestination: options.destination,
    };
  }

  let routingOrigin = initial.endpointErrors.has("origin")
    ? resolved.origin
    : options.origin;
  let routingDestination = initial.endpointErrors.has("destination")
    ? resolved.destination
    : options.destination;
  let corrected = await request(routingOrigin, routingDestination);
  routeCalls += corrected.routeCalls;
  // Kakao는 두 endpoint가 모두 도로 밖이면 먼저 출발지(102)만 반환할 수 있다.
  // 첫 재시도에서 새로 드러난 반대쪽 endpoint도 같은 Valhalla 1회 결과로 보정한다.
  const secondaryEndpointErrors = corrected.endpointErrors;
  let secondRetryOrigin = routingOrigin;
  let secondRetryDestination = routingDestination;
  let needsSecondRetry = false;
  if (secondaryEndpointErrors.has("origin") && !initial.endpointErrors.has("origin")) {
    secondRetryOrigin = resolved.origin;
    needsSecondRetry = true;
  }
  if (secondaryEndpointErrors.has("destination") && !initial.endpointErrors.has("destination")) {
    secondRetryDestination = resolved.destination;
    needsSecondRetry = true;
  }
  if (needsSecondRetry) {
    corrected = await request(secondRetryOrigin, secondRetryDestination);
    routeCalls += corrected.routeCalls;
    routingOrigin = secondRetryOrigin;
    routingDestination = secondRetryDestination;
  }
  if (corrected.routes.length === 0) {
    return {
      ...initial,
      routeCalls,
      // 재시도 결과가 비어도 초기 성공 경로를 버리지 않는다.
      // endpoint 오류가 확인된 쪽은 Valhalla 보정 좌표를 계속 사용한다.
      routingOrigin,
      routingDestination,
    };
  }
  return { ...corrected, routeCalls, routingOrigin, routingDestination };
}

async function mapMatchBaseRoutes(
  routes: readonly RouteVariant[],
  options: {
    redis: RedisLike;
    prefix: string;
    baseUrl?: string;
    avoidHighway: boolean;
    timeoutMs: number;
    concurrency: number;
    routingOrigin: WGS84Point;
    routingDestination: WGS84Point;
    signal?: AbortSignal;
  },
): Promise<BaselineResult[]> {
  return mapWithConcurrency(routes, options.concurrency, async (variant) => {
    const key = valhallaTraceRouteKey(
      options.prefix,
      variant.route.polyline,
      options.avoidHighway,
      options.routingOrigin,
      options.routingDestination,
    );
    const cached = await getCachedValhallaRoute(options.redis, key);
    if (cached) return { key: routeFingerprint(variant.route), route: cached };

    try {
      const route = await mapMatchValhallaRoute({
        polyline: variant.route.polyline,
        routingOrigin: options.routingOrigin,
        routingDestination: options.routingDestination,
        baseUrl: options.baseUrl,
        avoidHighway: options.avoidHighway,
        timeoutMs: options.timeoutMs,
        signal: options.signal,
      });
      await cacheValhallaRoute(options.redis, key, route);
      return {
        key: routeFingerprint(variant.route),
        route,
      };
    } catch {
      options.signal?.throwIfAborted();
      return { key: routeFingerprint(variant.route), route: null };
    }
  });
}

interface MeasureResult {
  candidate: InternalCandidate | null;
}

interface CandidateMeasurementGroup {
  stationId: string;
  items: InternalCandidate[];
}

interface CandidateMeasurementResult {
  key: string;
  candidate: InternalCandidate | null;
}

type CandidateViaRoute = RouteMeasurements[string] | null;

function createMeasurementGroups(
  candidates: readonly InternalCandidate[],
  baselines: ReadonlyMap<string, BaseRoute>,
): {
  routeBaselines: ReadonlyMap<InternalCandidate["route"], BaseRoute | undefined>;
  groups: CandidateMeasurementGroup[];
} {
  const routeBaselines = new Map(
    [...new Set(candidates.map((item) => item.route))]
      .map((variant) => [variant, baselines.get(routeFingerprint(variant.route))]),
  );
  const grouped = new Map<string, InternalCandidate[]>();
  for (const item of candidates) {
    if (!routeBaselines.get(item.route)) continue;
    const items = grouped.get(item.station.id) ?? [];
    items.push(item);
    grouped.set(item.station.id, items);
  }
  return {
    routeBaselines,
    groups: [...grouped].map(([stationId, items]) => ({ stationId, items })),
  };
}

function measureCandidateItem(
  item: InternalCandidate,
  routeBaselines: ReadonlyMap<InternalCandidate["route"], BaseRoute | undefined>,
  viaRoutes: ReadonlyMap<string, CandidateViaRoute>,
): InternalCandidate | null {
  const baseline = routeBaselines.get(item.route);
  const viaRoute = viaRoutes.get(item.station.id);
  if (!baseline || !viaRoute) return null;
  const detour = computeDetourFromRoutes(baseline, viaRoute);
  return {
    ...item,
    tier: classifyByDetour(detour.durationS, detour.distanceM),
    detourDistanceM: detour.distanceM,
    detourDurationS: detour.durationS,
    precise: false,
    viaDistanceM: viaRoute.distanceM,
    viaDurationS: viaRoute.durationS,
  };
}

async function measureCandidates(
  candidates: readonly InternalCandidate[],
  baselines: ReadonlyMap<string, BaseRoute>,
  options: {
    measurements: Awaited<ReturnType<typeof createRouteMeasurements>>;
    concurrency: number;
    batchSize?: number;
    signal?: AbortSignal;
  },
): Promise<MeasureResult[]> {
  const measured = await measureCandidatesInBatches(candidates, baselines, {
    ...options,
    batchSize: VALHALLA_MEASUREMENT_BATCH_SIZE,
  });
  const byKey = new Map(measured.results.map((result) => [result.key, result.candidate]));
  return candidates.map((item) => ({ candidate: byKey.get(candidateKey(item)) ?? null }));
}

async function measureCandidatesInBatches(
  candidates: readonly InternalCandidate[],
  baselines: ReadonlyMap<string, BaseRoute>,
  options: {
    measurements: Awaited<ReturnType<typeof createRouteMeasurements>>;
    concurrency: number;
    batchSize?: number;
    signal?: AbortSignal;
  },
  onBatch?: (
    results: CandidateMeasurementResult[],
    nextGroup: CandidateMeasurementGroup | undefined,
  ) => Promise<boolean> | boolean,
): Promise<{
  results: CandidateMeasurementResult[];
  attemptedKeys: Set<string>;
}> {
  const { routeBaselines, groups } = createMeasurementGroups(candidates, baselines);
  const viaRoutes = new Map<string, CandidateViaRoute>();
  const results: CandidateMeasurementResult[] = [];
  const attemptedKeys = new Set<string>();
  const batchSize = Math.max(1, options.batchSize ?? options.concurrency);

  for (let offset = 0; offset < groups.length; offset += batchSize) {
    options.signal?.throwIfAborted();
    const groupBatch = groups.slice(offset, offset + batchSize);
    await mapWithConcurrency(groupBatch, options.concurrency, async (group) => {
      viaRoutes.set(
        group.stationId,
        await options.measurements.measure(group.items[0].station.location),
      );
    });
    await options.measurements.flush();

    const batchResults = groupBatch.flatMap((group) =>
      group.items.map((item) => {
        const key = candidateKey(item);
        attemptedKeys.add(key);
        return {
          key,
          candidate: measureCandidateItem(item, routeBaselines, viaRoutes),
        };
      }),
    );
    results.push(...batchResults);

    const shouldStop = await onBatch?.(batchResults, groups[offset + batchSize]);
    if (shouldStop) break;
  }

  return { results, attemptedKeys };
}

function commonRecommendationScore(
  item: InternalCandidate,
  priceRefWon: number | null,
  vehicle: Vehicle,
): number {
  if (priceRefWon == null) return item.price;
  return computeScores({
    priceStationWon: item.price,
    refuelAmountL: vehicle.refuelAmountL,
    detourDistanceM: item.detourDistanceM,
    detourDurationS: item.detourDurationS,
    efficiencyKmPerL: vehicle.efficiencyKmPerL,
    timeValuePerMin: vehicle.timeValuePerMin,
  }).balanced;
}

function compareByCommonRecommendation(
  next: InternalCandidate,
  current: InternalCandidate,
  priceRefWon: number | null,
  vehicle: Vehicle,
): number {
  const byScore =
    commonRecommendationScore(next, priceRefWon, vehicle) -
    commonRecommendationScore(current, priceRefWon, vehicle);
  if (byScore !== 0) return byScore;
  const byPrecise = Number(current.precise) - Number(next.precise);
  if (byPrecise !== 0) return byPrecise;
  return next.station.id.localeCompare(current.station.id);
}

function selectTopDetourCandidates(
  candidates: readonly InternalCandidate[],
  priceRefWon: number | null,
  vehicle: Vehicle,
): InternalCandidate[] {
  return dedupeByStation([...candidates])
    .sort((a, b) => compareByCommonRecommendation(a, b, priceRefWon, vehicle))
    .slice(0, MAX_RESULTS);
}

function minimumCommonRecommendationScore(
  item: InternalCandidate,
  priceRefWon: number | null,
  vehicle: Vehicle,
): number {
  if (priceRefWon == null) return item.price;
  // 우회 연료비와 시간 비용은 모두 0 이상이므로 주유비가 점수의 하한이다.
  return Math.round(item.price * vehicle.refuelAmountL);
}

function isEligibleDetourCandidate(
  item: InternalCandidate,
  onRouteStationIds: ReadonlySet<string>,
  maxDetourDistanceM: number,
): boolean {
  return (
    item.tier === "DETOUR" &&
    !onRouteStationIds.has(item.station.id) &&
    item.detourDistanceM <= maxDetourDistanceM &&
    !exceedsDetourCap({
      detourDistanceM: item.detourDistanceM,
      detourDurationS: item.detourDurationS,
      baseDistanceM: item.route.route.distanceM,
      baseDurationS: item.route.route.durationS,
    })
  );
}

function finalDetourRadiusM(
  items: ReadonlyArray<{ dPerp: number; tier: Tier }>,
): number {
  const detours = items.filter((item) => item.tier === "DETOUR");
  return detours.length
    ? Math.max(...detours.map((item) => item.dPerp))
    : 0;
}

/** 경로상 후보는 전부 보존하고, 우회 후보에만 화면 상한을 적용한다. */
function limitDetourCandidates(candidates: Candidate[]): Candidate[] {
  let detourCount = 0;
  return candidates.filter((candidate) => {
    if (candidate.tier === "ON_ROUTE") return true;
    detourCount += 1;
    return detourCount <= MAX_RESULTS;
  });
}

interface CachedBaseRoute {
  distanceM: number;
  durationS: number;
  polyline: Array<{ lat: number; lng: number }>;
}

function serializeValhallaRoute(route: BaseRoute): string {
  const cached: CachedBaseRoute = {
    distanceM: route.distanceM,
    durationS: route.durationS,
    polyline: route.polyline.map((point) => ({ lat: point.lat, lng: point.lng })),
  };
  return JSON.stringify(cached);
}

function deserializeValhallaRoute(raw: string): BaseRoute {
  const cached = JSON.parse(raw) as CachedBaseRoute;
  return {
    distanceM: cached.distanceM,
    durationS: cached.durationS,
    polyline: cached.polyline.map((point) => wgs84(point.lat, point.lng)),
  };
}

async function getCachedValhallaRoute(
  redis: RedisLike,
  key: string,
): Promise<BaseRoute | null> {
  const cached = await redis.get(key);
  if (!cached) return null;
  try {
    return deserializeValhallaRoute(cached);
  } catch {
    return null;
  }
}

async function cacheValhallaRoute(
  redis: RedisLike,
  key: string,
  route: BaseRoute,
): Promise<void> {
  await redis.set(key, serializeValhallaRoute(route), { ex: VALHALLA_CACHE_TTL_S });
}

/** 오케스트레이터 본체. */
export async function search(
  input: SearchInput,
  onProgress?: OnProgress,
  deps: SearchDeps = {},
): Promise<SearchResult> {
  deps.signal?.throwIfAborted();
  const redis = deps.redis ?? getRedis();
  const db = deps.db ?? getDb();
  const prefix = deps.prefix ?? env.REDIS_KEY_PREFIX;
  const now = deps.now ?? new Date();
  const startedAt = now.getTime();
  const warnings: Warning[] = [];
  const valhallaTimeoutMs = deps.valhallaTimeoutMs ?? VALHALLA_TIMEOUT_MS;

  onProgress?.({ type: "progress", step: "ROUTE" });
  const baseRouteFetch = await fetchBaseRoutes(input, {
    origin: input.origin,
    destination: input.destination,
    redis,
    prefix,
    valhallaBaseUrl: deps.valhallaBaseUrl,
    valhallaTimeoutMs,
    signal: deps.signal,
  });
  deps.signal?.throwIfAborted();
  const routeCalls = baseRouteFetch.routeCalls;
  const routes = baseRouteFetch.routes;
  if (routes.length === 0) {
    throw new AggregateError(
      baseRouteFetch.failures,
      "카카오 기본 경로를 조회하지 못했습니다.",
    );
  }
  const baseRoutes = dedupeBaseRoutes(routes);
  const baseRoute = baseRoutes[0].route;
  onProgress?.({ type: "base_route", data: baseRoute });
  if (baseRoute.distanceM < MIN_ROUTE_DISTANCE) {
    const warning: Warning = {
      code: "SHORT_ROUTE",
      message: "경로가 짧아 절감 효과가 크지 않을 수 있습니다.",
    };
    warnings.push(warning);
    onProgress?.({ type: "warning", data: warning });
  }

  const filters = {
    facilities: input.filters.facilities,
    brands: input.filters.brands,
    kpetroOnly: input.filters.kpetroOnly,
    selfOnly: input.filters.selfOnly,
  };
  onProgress?.({ type: "progress", step: "COLLECT" });
  const valhallaConcurrency =
    deps.valhallaConcurrency ?? VALHALLA_ROUTE_CONCURRENCY;
  // 서로 독립적인 DB 조회·기본 경로 보정·캐시 읽기는 병렬로 실행한다.
  const [stage1Internal, priceResult, measurements, baselineResults] = await Promise.all([
    collectInternalCandidates(baseRoutes, {
      marginM: ON_ROUTE_PREFILTER_MAX_M,
      maxDistanceM: ON_ROUTE_PREFILTER_MAX_M,
      fuel: input.vehicle.fuel, filters, now, db,
    }),
    collectInternalCandidates(baseRoutes, {
      marginM: T2_MAX, maxDistanceM: T2_MAX,
      fuel: input.vehicle.fuel, filters, now, db,
    }).then((pool) => {
      deps.signal?.throwIfAborted();
      // 기준가 표본은 후보 측정 범위와 독립적으로 유지한다.
      const referencePool = dedupeForReference(pool);
      return computeReferencePrice({
        t1t2Prices: referencePool.filter((item) => item.dPerp <= T2_MAX).map((item) => item.price),
        pool: referencePool.map((item) => ({sigunCd: item.station.sigunCd})),
        fuel: input.vehicle.fuel, db,
      });
    }),
    createRouteMeasurements({
      redis,
      prefix,
      origin: baseRouteFetch.routingOrigin,
      destination: baseRouteFetch.routingDestination,
      avoidHighway: input.avoidHighway,
      baseUrl: deps.valhallaBaseUrl ?? env.VALHALLA_BASE_URL,
      timeoutMs: valhallaTimeoutMs, signal: deps.signal,
    }),
    mapMatchBaseRoutes(baseRoutes, {
      redis, prefix, baseUrl: deps.valhallaBaseUrl,
      avoidHighway: input.avoidHighway,
      timeoutMs: valhallaTimeoutMs, concurrency: valhallaConcurrency, signal: deps.signal,
      routingOrigin: baseRouteFetch.routingOrigin,
      routingDestination: baseRouteFetch.routingDestination,
    }),
  ]);
  deps.signal?.throwIfAborted();
  const referencePrice = priceResult?.price ?? null;
  const refPriceSource = priceResult?.source ?? null;
  if (!priceResult) {
    const warning: Warning = {
      code: "NO_REFERENCE_PRICE",
      message: "기준가를 계산할 수 없어 절감액 대신 가격순으로 정렬합니다.",
    };
    warnings.push(warning);
    onProgress?.({ type: "warning", data: warning });
  }

  const baselines = new Map(
    baselineResults.flatMap((result) =>
      result.route ? [[result.key, result.route] as const] : [],
    ),
  );
  const stage1MeasuredResults = await measureCandidates(stage1Internal, baselines, {
    measurements,
    concurrency: valhallaConcurrency,
    signal: deps.signal,
  });
  const stage1Measured = stage1MeasuredResults.flatMap((result) =>
    result.candidate ? [result.candidate] : [],
  );
  let measured = await applyRoadDirectionGate(stage1Measured, db);
  const emitValhallaWarning = (
    failureCount: number,
    measuredCount: number,
  ): void => {
    if (
      failureCount <= 0 ||
      warnings.some(
        (warning) =>
          warning.code === "VALHALLA_PARTIAL" ||
          warning.code === "VALHALLA_UNAVAILABLE",
      )
    )
      return;
    const warning: Warning = {
      code: measuredCount > 0 ? "VALHALLA_PARTIAL" : "VALHALLA_UNAVAILABLE",
      message:
        measuredCount > 0
          ? "일부 후보의 실제 경로를 확인하지 못해 결과에서 제외했습니다."
          : "실제 경로를 확인하지 못해 후보를 표시할 수 없습니다.",
    };
    warnings.push(warning);
    onProgress?.({ type: "warning", data: warning });
  };

  // STAGE 1 경로상 후보는 우회 옵션과 무관하게 항상 보존한다.
  const onRoute = dedupeByStation(
    measured.filter((item) => item.tier === "ON_ROUTE"),
  );
  const buildOnRouteResult = (items: InternalCandidate[]): SearchResult => ({
    searchId: crypto.randomUUID(),
    baseRoute,
    baseRoutes,
    routingOrigin: baseRouteFetch.routingOrigin,
    routingDestination: baseRouteFetch.routingDestination,
    candidates: finalizeCandidates(
      dedupeByStation(items),
      referencePrice,
      input.vehicle,
      SEARCH_SELECTION_MODE,
      filters.facilities.length > 0,
    ),
    referencePrice,
    refPriceSource,
    expansion: { triggered: false, finalRadiusM: 0 },
    warnings,
    stage: "ON_ROUTE",
    distanceNeededForOneResultKm: null,
  });
  const selectedDetourDistanceKm =
    input.includeDetour === true ? input.maxDetourDistanceKm : undefined;
  if (onRoute.length > 0 && selectedDetourDistanceKm == null) {
    const stage1FailureCount =
      baselineResults.filter((result) => result.route == null).length +
      dedupeByCandidateKey(stage1Internal).length -
      new Set(stage1Measured.map(candidateKey)).size;
    emitValhallaWarning(stage1FailureCount, measured.length);
    onProgress?.({ type: "progress", step: "PRECISE" });
    const result = buildOnRouteResult(onRoute);
    void logSearch(result, {
      durationMs: Date.now() - startedAt,
      fuel: input.vehicle.fuel,
      filters: input.filters,
      origin: input.origin,
      destination: input.destination,
      routeCalls,
      jsonFallback: deps.jsonFallback,
    }).catch(() => {});
    return result;
  }

  const maxDetourDistanceKm =
    selectedDetourDistanceKm ?? DEFAULT_MAX_DETOUR_DISTANCE_KM;
  const maxDetourDistanceM = maxDetourDistanceKm * 1000;
  const detourSearchRadiusMValue = detourSearchRadiusM(maxDetourDistanceM);

  // 사용자가 우회 거리를 선택했거나 경로상 후보가 없으면 선택 거리 + 3km까지 넓힌다.
  // 경로상 후보가 없고 명시 선택도 없으면 기존 기본값 5km를 적용한다.
  // STAGE 1 측정값은 재사용하고, 새 후보만 Valhalla로 추가 측정한다.
  onProgress?.({ type: "progress", step: "EXPAND", radiusM: detourSearchRadiusMValue });

  const expandedInternal = await collectInternalCandidates(baseRoutes, {
    marginM: detourSearchRadiusMValue,
    maxDistanceM: detourSearchRadiusMValue,
    fuel: input.vehicle.fuel,
    filters,
    now,
    db,
  });
  const stage1AttemptedKeys = new Set(stage1Internal.map(candidateKey));
  const expansionInternal = expandedInternal
    .filter((item) => !stage1AttemptedKeys.has(candidateKey(item)))
    .sort((a, b) => a.price - b.price || a.station.id.localeCompare(b.station.id));
  const onRouteStationIds = new Set(onRoute.map((item) => item.station.id));
  const initialDetours = measured.filter((item) =>
    isEligibleDetourCandidate(item, onRouteStationIds, maxDetourDistanceM),
  );
  let selectedDetours = selectTopDetourCandidates(
    initialDetours,
    referencePrice,
    input.vehicle,
  );
  const expansionMeasurement = await measureCandidatesInBatches(
    expansionInternal,
    baselines,
    {
      measurements,
      concurrency: valhallaConcurrency,
      signal: deps.signal,
    },
    async (batchResults, nextGroup) => {
      const batchCandidates = batchResults.flatMap((result) =>
        result.candidate
          ? [{ ...result.candidate, tier: "DETOUR" as const }]
          : [],
      );
      selectedDetours = selectTopDetourCandidates(
        [
          ...selectedDetours,
          ...batchCandidates.filter((item) =>
            isEligibleDetourCandidate(item, onRouteStationIds, maxDetourDistanceM),
          ),
        ],
        referencePrice,
        input.vehicle,
      );
      if (!nextGroup || selectedDetours.length < MAX_RESULTS) return false;
      const worst = selectedDetours[selectedDetours.length - 1];
      const lowerBound = minimumCommonRecommendationScore(
        nextGroup.items[0],
        referencePrice,
        input.vehicle,
      );
      return (
        lowerBound >
        commonRecommendationScore(worst, referencePrice, input.vehicle)
      );
    },
  );
  // STAGE 2는 우회 탐색 결과다. Valhalla가 ΔT·ΔD를 작게 계산하더라도
  // STAGE 1의 300m 사전 범위를 벗어난 후보를 경로상으로 승격하지 않는다.
  const expansionMeasured = expansionMeasurement.results.flatMap((result) =>
    result.candidate
      ? [{ ...result.candidate, tier: "DETOUR" as const }]
      : [],
  );
  measured = [...measured, ...expansionMeasured];
  const attemptedKeys = new Set([
    ...stage1AttemptedKeys,
    ...expansionMeasurement.attemptedKeys,
  ]);
  const failureCount =
    baselineResults.filter((result) => result.route == null).length +
    attemptedKeys.size -
    new Set(measured.map(candidateKey)).size;
  emitValhallaWarning(failureCount, measured.length);
  onProgress?.({ type: "progress", step: "PRECISE" });

  const distanceDropped = measured.filter(
    (item) =>
      item.tier === "DETOUR" &&
      !onRouteStationIds.has(item.station.id) &&
      item.detourDistanceM > maxDetourDistanceM,
  );
  // 실제 허용 거리 안에 있고 안전 상한을 넘은 후보 중 공통 추천 기준 상위만 남긴다.
  // NetSaving은 카드의 이득/손해 표시 기준이지, 후보 삭제나 티어 우선 정렬 기준이 아니다.
  const finalDetours = selectedDetours;
  const partialCandidates = finalizeCandidates(
    dedupeByStation([...onRoute, ...finalDetours]),
    referencePrice,
    input.vehicle,
    SEARCH_SELECTION_MODE,
    filters.facilities.length > 0,
  );
  const partialRadiusM = finalDetourRadiusM(partialCandidates);
  const hasPartialDetourCandidates = partialCandidates.some(
    (candidate) => candidate.tier === "DETOUR",
  );
  onProgress?.({
    type: "partial",
    data: {
      candidates: partialCandidates,
      referencePrice,
      refPriceSource,
      expansion: {
        triggered: hasPartialDetourCandidates,
        finalRadiusM: partialRadiusM,
      },
      routingOrigin: baseRouteFetch.routingOrigin,
      routingDestination: baseRouteFetch.routingDestination,
      baseRoutes,
    },
  });
  const candidates = limitDetourCandidates(partialCandidates);
  const radius = finalDetourRadiusM(candidates);
  const hasDetourCandidates = candidates.some(
    (candidate) => candidate.tier === "DETOUR",
  );
  const result: SearchResult = {
    searchId: crypto.randomUUID(),
    baseRoute,
    baseRoutes,
    routingOrigin: baseRouteFetch.routingOrigin,
    routingDestination: baseRouteFetch.routingDestination,
    candidates,
    referencePrice,
    refPriceSource,
    expansion: { triggered: hasDetourCandidates, finalRadiusM: radius },
    warnings,
    stage: "DETOUR",
    distanceNeededForOneResultKm:
      candidates.length === 0 && distanceDropped.length > 0
        ? Math.ceil(
            Math.min(...distanceDropped.map((item) => item.detourDistanceM)) /
              1000,
          )
        : null,
  };
  void logSearch(result, {
    durationMs: now.getTime() - startedAt,
    fuel: input.vehicle.fuel,
    filters: input.filters,
    origin: input.origin,
    destination: input.destination,
    routeCalls,
    jsonFallback: deps.jsonFallback,
  }).catch(() => {});
  return result;
}
