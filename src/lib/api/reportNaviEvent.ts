/**
 * 네비게이션 클릭 이벤트 전송.
 * 페이지 이동 직전에는 sendBeacon을 우선 사용하고, 지원하지 않거나 실패하면
 * keepalive fetch로 보조 전송합니다. UI 컴포넌트가 직접 네트워크를 호출하지 않도록
 * 클라이언트 API 경계에 둡니다.
 */

import type { NaviApp } from "@/domain/deeplink";
import type { Tier } from "@/domain/types";

export interface NaviEvent {
  searchId: string;
  app: NaviApp;
  rank: number;
  tier: Tier;
  netSaving: number;
  detourDistanceM: number;
}

export function reportNaviEvent(event: NaviEvent): void {
  const body = new Blob([JSON.stringify(event)], { type: "application/json" });
  if (navigator.sendBeacon?.("/api/events/navi", body)) return;

  void fetch("/api/events/navi", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(event),
    keepalive: true,
  }).catch(() => {});
}
