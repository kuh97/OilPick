/**
 * 카카오모빌리티 길찾기 (경유지 0~1개).
 * 타임아웃·재시도 — ARCHITECTURE.md §5.4
 *
 * 기본 경로(R₀ᵖ): timeout 5s, retry 1회 (기본값)
 * 경유 경로(R_sᵖ): timeout 5s, retry 0회 — 호출자가 retries: 0을 넘깁니다
 */

import { env } from "@/infra/env";
import {
  KakaoDirectionsResponseSchema,
  KakaoDirectionsErrorResponseSchema,
} from "./schema";
import { mapDirectionsRoute } from "./mapper";
import { fetchWithRetry } from "./http";
import type {
  BaseRoute,
  Fuel,
  RoutePriority,
  WGS84Point,
} from "@/domain/types";

const TIMEOUT_MS = 5_000;

export type KakaoEndpoint = "origin" | "destination" | "waypoint";

/** Kakao가 도로 endpoint를 찾지 못했음을 호출자가 구분할 수 있게 한다. */
export class KakaoDirectionsError extends Error {
  readonly resultCode: number;
  readonly endpoint?: KakaoEndpoint;

  constructor(resultCode: number, message: string) {
    super(`카카오 길찾기 실패 (result_code=${resultCode}): ${message}`);
    this.name = "KakaoDirectionsError";
    this.resultCode = resultCode;
    this.endpoint = resultCode === 102
      ? "origin"
      : resultCode === 103
        ? "destination"
        : resultCode === 101
          ? "waypoint"
          : undefined;
  }
}

export interface FetchDirectionsOptions {
  origin: WGS84Point;
  destination: WGS84Point;
  /** 경유지. 이 서비스는 최대 1개만 씁니다 — ARCHITECTURE.md §5.2 */
  waypoint?: WGS84Point;
  fuel?: Fuel;
  /** true면 avoid=motorway — 고속도로·자동차전용도로를 피해 경로를 재탐색한다. */
  avoidHighway?: boolean;
  restApiKey?: string;
  /** 기본 1. 경유 경로 호출 시 0을 넘기십시오 (§5.4) */
  retries?: number;
  priority?: RoutePriority;
  signal?: AbortSignal;
}

function toKakaoCoord(p: WGS84Point): string {
  return `${p.lng},${p.lat}`;
}

/**
 * 길찾기 호출. 한 요청의 응답에서는 `routes[0]`을 사용하며, 검색의
 * RECOMMEND·TIME·DISTANCE 비교는 recommendation-service가 별도 요청으로 수행합니다.
 */
export async function fetchDirections(
  opts: FetchDirectionsOptions,
): Promise<BaseRoute> {
  const restApiKey = opts.restApiKey ?? env.KAKAO_REST_API_KEY;
  const retries = opts.retries ?? 1;

  const params = new URLSearchParams({
    origin: toKakaoCoord(opts.origin),
    destination: toKakaoCoord(opts.destination),
    priority: opts.priority ?? "RECOMMEND",
  });
  if (opts.waypoint) params.set("waypoints", toKakaoCoord(opts.waypoint));
  if (opts.fuel) params.set("car_fuel", opts.fuel);
  if (opts.avoidHighway) params.set("avoid", "motorway");

  const url = `${env.KAKAO_MOBILITY_BASE_URL}/v1/directions?${params}`;
  const res = await fetchWithRetry(
    url,
    { Authorization: `KakaoAK ${restApiKey}` },
    TIMEOUT_MS,
    retries,
    opts.signal,
  );

  const json = await res.json();
  const parsed = KakaoDirectionsResponseSchema.safeParse(json);
  if (!parsed.success) {
    const errorResponse = KakaoDirectionsErrorResponseSchema.safeParse(json);
    if (errorResponse.success) {
      const route = errorResponse.data.routes[0];
      if (route) throw new KakaoDirectionsError(route.result_code, route.result_msg);
    }
    throw new Error(`카카오 길찾기 응답 파싱 실패: ${parsed.error.message}`);
  }

  const route = parsed.data.routes[0];
  if (!route) {
    throw new Error("카카오 길찾기 응답에 경로가 없습니다.");
  }
  if (route.result_code !== 0) {
    throw new KakaoDirectionsError(route.result_code, route.result_msg);
  }
  return mapDirectionsRoute(route);
}
