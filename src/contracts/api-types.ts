/**
 * 클라이언트·서버가 함께 사용하는 API Wire 계약 타입 — ARCHITECTURE.md §6.1.
 * domain/types.ts의 내부 표현과는 다른, HTTP 경계에서 주고받는 타입입니다.
 * 서버 변환은 src/app/api/_lib/serialize.ts가 맡습니다.
 */

import type {
  Fuel,
  Tier,
  Facility,
  Mode,
  RefPriceSource,
  WarningCode,
  SearchStage,
  RoutePriority,
} from "@/domain/types";

export type {
  Fuel,
  Tier,
  Facility,
  Mode,
  RefPriceSource,
  WarningCode,
  SearchStage,
  RoutePriority,
};

export interface WirePoint {
  lat: number;
  lng: number;
  name?: string;
}

export interface WireVehicle {
  efficiency: number; // km/L
  refuelAmount: number; // L
  timeValue: number; // 원/분
}

export interface WireFilters {
  facilities: Facility[];
  brands: string[];
  kpetroOnly: boolean;
  selfOnly: boolean;
}

export interface WireWarning {
  code: WarningCode;
  message: string;
}

export interface WireCandidate {
  id: string;
  name: string;
  brand: string;
  lat: number;
  lng: number;
  address: string;
  tel: string | null;
  price: number;
  priceUpdatedAt: string | null; // ISO8601
  facilities: { carWash: boolean; maintenance: boolean; cvs: boolean };
  kpetro: boolean;
  /** 셀프 여부를 모르면 undefined로 남을 수 있다. */
  isSelf?: boolean | null;
  tier: Tier;
  perpDistanceM: number;
  /** tollWon: 이 우회로 추가되는 통행료(원, 정보 표시 전용). 모르면 undefined. */
  detour: {
    /** 검색 결과에서는 false(Kakao 최종 확인 전), 상세 /api/detour 응답에서는 true. */
    precise: boolean;
    distanceM: number;
    durationS: number;
    tollWon?: number;
  };
  netSaving: number;
  estimatedCost: number;
  scores: { balanced: number; minCost: number; minDistance: number };
  reason: string;
  routePriority?: RoutePriority;
}

export interface WireBaseRoute {
  distanceM: number;
  durationS: number;
  /** 이 경로(추천 코스) 자체의 통행료(원). 어느 후보를 골라도 내는 값 — 후보별 detour.tollWon(추가분)과는 별개. */
  tollWon?: number;
  polyline: WirePoint[];
}

export interface WireRouteVariant {
  priority: RoutePriority;
  route: WireBaseRoute;
}

export interface WireExpansion {
  triggered: boolean;
  finalRadiusM: number;
}

export interface WireSearchResult {
  searchId: string;
  baseRoute: WireBaseRoute;
  baseRoutes?: WireRouteVariant[];
  /** 사용자 표시 좌표와 분리된 내부 Kakao/Valhalla 경로 계산용 endpoint. */
  routingOrigin?: WirePoint;
  routingDestination?: WirePoint;
  expansion: WireExpansion;
  referencePrice: number | null;
  refPriceSource: RefPriceSource | null;
  candidates: WireCandidate[];
  warnings: WireWarning[];
  /** 경로상만 조회했는지, 사용자 선택으로 우회 탐색까지 실행했는지 — PRODUCT.md §6.6 */
  stage: SearchStage;
  /** STAGE 2가 0건일 때 측정된 후보 중 가장 가까운 실제 우회거리(km). 없으면 null */
  distanceNeededForOneResultKm: number | null;
}

export interface WirePartial {
  candidates: WireCandidate[];
  referencePrice: number | null;
  refPriceSource: RefPriceSource | null;
  expansion: WireExpansion;
  routingOrigin?: WirePoint;
  routingDestination?: WirePoint;
  /** 이전 서버에서 온 partial도 처리할 수 있도록 optional로 둔다. */
  baseRoutes?: WireRouteVariant[];
}

/** GET /api/stations/nearby, GET /api/stations/:id — Candidate에서 경로 의존 필드를 뺀 형태 (§6.4) */
export interface WireStationSummary {
  id: string;
  name: string;
  brand: string;
  lat: number;
  lng: number;
  address: string;
  tel: string | null;
  price: number | null; // DB에 가격 스냅샷이 없을 수 있음 (§7.1 폴백 C)
  priceUpdatedAt: string | null;
  facilities: { carWash: boolean; maintenance: boolean; cvs: boolean };
  kpetro: boolean;
}

/**
 * GET /api/stations/nearby 전용 — 직선거리 추가.
 * `price`는 반경검색 스냅샷이라 항상 존재합니다(A3로 가격 없는 후보는 이미 제외됨) —
 * WireStationSummary와 달리 non-null로 좁힙니다.
 */
export interface WireNearbyStation extends Omit<WireStationSummary, "price"> {
  price: number;
  distanceM: number;
}

export interface WirePlace {
  name: string;
  address: string;
  lat: number;
  lng: number;
}
