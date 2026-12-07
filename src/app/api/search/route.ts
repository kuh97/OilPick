/**
 * 검색 — ARCHITECTURE.md §6.2·§6.2.1·§10 Phase 8.
 * SSE(text/event-stream)와 JSON 폴백(application/json)이 recommendation-service.search()
 * 하나를 콜백 유무로만 다르게 호출합니다 — "같은 서비스, 다른 출구". 로직을 복제하지 않습니다.
 */

import { NextResponse } from "next/server";
import { search, type ProgressEvent } from "@/services/recommendation-service";
import { wgs84 } from "@/domain/types";
import type { SearchInput } from "@/domain/types";
import { SearchRequestSchema, type SearchRequest } from "@/app/api/_lib/schema";
import { parseJsonBody } from "@/app/api/_lib/validate";
import {
  serializeBaseRoute,
  serializeCandidates,
  serializePoint,
  serializeRouteVariants,
  serializeSearchResult,
} from "@/app/api/_lib/serialize";
import { createSseStream, sseEvent, SSE_HEADERS } from "@/app/api/_lib/sse";

// §5.4 검색 목표는 12초지만, 캐시 없는 대규모 후보 검색이 중간 종료되지 않도록
// 서버리스 함수 상한은 40초로 둔다. 폭주 방지용 상한(§10 Phase 8 완료 기준).
export const maxDuration = 40;

function toSearchInput(body: SearchRequest): SearchInput {
  return {
    origin: wgs84(body.origin.lat, body.origin.lng),
    destination: wgs84(body.destination.lat, body.destination.lng),
    vehicle: {
      fuel: body.fuel,
      efficiencyKmPerL: body.vehicle.efficiency,
      refuelAmountL: body.vehicle.refuelAmount,
      timeValuePerMin: body.vehicle.timeValue,
    },
    filters: body.filters,
    mode: body.mode,
    avoidHighway: body.avoidHighway,
    includeDetour: body.includeDetour,
    maxDetourDistanceKm: body.maxDetourDistanceKm,
  };
}

function progressFrame(event: ProgressEvent): string {
  switch (event.type) {
    case "progress":
      return sseEvent("progress", { step: event.step, radiusM: event.radiusM });
    case "base_route":
      return sseEvent("base_route", serializeBaseRoute(event.data));
    case "partial":
      return sseEvent("partial", {
        candidates: serializeCandidates(event.data.candidates),
        referencePrice: event.data.referencePrice,
        refPriceSource: event.data.refPriceSource,
        expansion: event.data.expansion,
        baseRoutes: serializeRouteVariants(event.data.baseRoutes),
        routingOrigin: event.data.routingOrigin
          ? serializePoint(event.data.routingOrigin)
          : undefined,
        routingDestination: event.data.routingDestination
          ? serializePoint(event.data.routingDestination)
          : undefined,
      });
    case "warning":
      return sseEvent("warning", event.data);
  }
}

function errorPayload(err: unknown): { code: string; message: string } {
  console.error("[POST /api/search] search() 실패:", err);
  return { code: "INTERNAL_ERROR", message: "검색 중 오류가 발생했습니다." };
}

export async function POST(request: Request) {
  const parsed = await parseJsonBody(request, SearchRequestSchema);
  if (!parsed.ok) return parsed.response;
  const input = toSearchInput(parsed.data);

  const wantsJson = (request.headers.get("accept") ?? "").includes("application/json");

  if (wantsJson) {
    try {
      const result = await search(input, undefined, {
        jsonFallback: true,
        signal: request.signal,
      });
      return NextResponse.json(serializeSearchResult(result));
    } catch (err) {
      if (request.signal.aborted) return new Response(null, { status: 499 });
      const { code, message } = errorPayload(err);
      return NextResponse.json({ code, message }, { status: 500 });
    }
  }

  const stream = createSseStream(async (controller) => {
    try {
      const result = await search(
        input,
        (event) => controller.enqueue(progressFrame(event)),
        { jsonFallback: false, signal: controller.signal },
      );
      if (!controller.signal.aborted) {
        controller.enqueue(sseEvent("result", serializeSearchResult(result)));
      }
    } catch (err) {
      if (controller.signal.aborted) return;
      controller.enqueue(sseEvent("error", errorPayload(err)));
    }
  }, request.signal);

  return new Response(stream, { headers: SSE_HEADERS });
}
