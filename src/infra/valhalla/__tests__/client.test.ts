import { describe, expect, it, vi } from "vitest";
import { http, HttpResponse } from "msw";
import { server } from "../../../../tests/msw/server";
import valhallaFixture from "../../../../tests/fixtures/valhalla-route.json";
import { wgs84 } from "@/domain/types";
import { fetchValhallaRoute, fetchValhallaRouteSummary, mapMatchValhallaRoute } from "../client";
import { decodePolyline6 } from "../mapper";

const VALHALLA_BASE_URL = "http://127.0.0.1:8002";
const ORIGIN = wgs84(37, 127);
const DESTINATION = wgs84(37.001, 127.0005);

vi.stubEnv("VALHALLA_API_KEY", "test-valhalla-key");

describe("Valhalla mapper", () => {
  it("6자리 encoded polyline을 WGS84로 디코딩한다", () => {
    const points = decodePolyline6(valhallaFixture.trip.legs[0].shape);
    expect(points).toEqual([
      wgs84(37, 127),
      wgs84(37.0001, 127.0001),
      wgs84(37.001, 127.0005),
    ]);
  });
});

describe("fetchValhallaRoute", () => {
  it("출발지·목적지·경유지를 route 요청으로 보내고 m·s로 변환한다", async () => {
    let body: Record<string, unknown> | undefined;
    let apiKey: string | null = null;
    server.use(
      http.post(`${VALHALLA_BASE_URL}/route`, async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        apiKey = request.headers.get("x-valhalla-api-key");
        return HttpResponse.json(valhallaFixture);
      }),
    );

    const route = await fetchValhallaRoute({
      origin: ORIGIN,
      waypoint: wgs84(37.0001, 127.0001),
      destination: DESTINATION,
      baseUrl: VALHALLA_BASE_URL,
      timeoutMs: 1_000,
    });

    expect(body).toMatchObject({ costing: "auto", units: "kilometers" });
    expect(apiKey).toBe("test-valhalla-key");
    expect((body?.locations as unknown[]).length).toBe(3);
    expect(route.distanceM).toBe(123);
    expect(route.durationS).toBe(43);
    expect(route.polyline).toHaveLength(3);
  });

  it("잘못된 응답은 파싱 실패로 처리한다", async () => {
    server.use(
      http.post(`${VALHALLA_BASE_URL}/route`, () => HttpResponse.json({ wrong: true })),
    );
    await expect(
      fetchValhallaRoute({
        origin: ORIGIN,
        destination: DESTINATION,
        baseUrl: VALHALLA_BASE_URL,
        timeoutMs: 1_000,
      }),
    ).rejects.toThrow(/Valhalla 응답 파싱 실패/);
  });

  it("복구 문맥점은 정차가 아닌 through로 route에 보낸다", async () => {
    let body: Record<string, unknown> | undefined;
    server.use(
      http.post(`${VALHALLA_BASE_URL}/route`, async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(valhallaFixture);
      }),
    );

    await fetchValhallaRoute({
      origin: ORIGIN,
      throughPoints: [wgs84(37.0001, 127.0001)],
      destination: DESTINATION,
      baseUrl: VALHALLA_BASE_URL,
      timeoutMs: 1_000,
    });

    expect(body?.locations).toEqual([
      { lat: 37, lon: 127, type: "break" },
      { lat: 37.0001, lon: 127.0001, type: "through" },
      { lat: 37.001, lon: 127.0005, type: "break" },
    ]);
  });
});

describe("fetchValhallaRouteSummary", () => {
  it.each([false, true])("회피=%s의 경유 경로 옵션을 보내고 m·s를 읽는다", async (avoidHighway) => {
    server.use(http.post(`${VALHALLA_BASE_URL}/route`, async ({ request }) => {
      expect(await request.json()).toEqual({
        costing: "auto", units: "kilometers", directions_type: "none",
        ...(avoidHighway ? { costing_options: { auto: { use_highways: 0 } } } : {}),
        locations: [
          {lat: 37, lon: 127, type: "break"},
          {lat: 37.0001, lon: 127.0001, type: "break"},
          {lat: 37.001, lon: 127.0005, type: "break"},
        ],
      });
      return HttpResponse.json({trip: {status: 0, summary: valhallaFixture.trip.summary}});
    }));
    expect(await fetchValhallaRouteSummary({origin: ORIGIN, destination: DESTINATION,
      waypoint: wgs84(37.0001, 127.0001), avoidHighway,
      baseUrl: VALHALLA_BASE_URL, timeoutMs: 1000}))
      .toEqual({distanceM: 123, durationS: 43});
  });

  it("경로 실패나 음수 거리 응답을 정상 측정치로 받지 않는다", async () => {
    for (const trip of [{status: 1, summary: {length: 1, time: 2}}, {status: 0, summary: {length: -1, time: 2}}]) {
      server.use(http.post(`${VALHALLA_BASE_URL}/route`, () => HttpResponse.json({trip})));
      await expect(fetchValhallaRouteSummary({origin: ORIGIN, destination: DESTINATION,
        baseUrl: VALHALLA_BASE_URL, timeoutMs: 1000})).rejects.toThrow(/응답 파싱 실패/);
    }
  });
});

describe("mapMatchValhallaRoute", () => {
  it("trace_route에 첫·마지막 break와 중간 via를 보낸다", async () => {
    let body: Record<string, unknown> | undefined;
    server.use(
      http.post(`${VALHALLA_BASE_URL}/trace_route`, async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(valhallaFixture);
      }),
    );

    await mapMatchValhallaRoute({
      polyline: [ORIGIN, wgs84(37.0001, 127.0001), DESTINATION],
      baseUrl: VALHALLA_BASE_URL,
      timeoutMs: 1_000,
    });

    expect(body).toMatchObject({ costing: "auto", shape_match: "map_snap" });
    expect(body).not.toHaveProperty("costing_options");
    expect(body?.shape).toEqual([
      { lat: 37, lon: 127, type: "break" },
      { lat: 37.0001, lon: 127.0001, type: "via" },
      { lat: 37.001, lon: 127.0005, type: "break" },
    ]);
  });

  it("폴리라인이 1점이면 요청하지 않는다", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    await expect(
      mapMatchValhallaRoute({
        polyline: [ORIGIN],
        baseUrl: VALHALLA_BASE_URL,
        timeoutMs: 1_000,
      }),
    ).rejects.toThrow(/두 개 이상의/);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("분리된 경로를 받으면 같은 폴리라인을 넓은 매칭 반경으로 다시 보낸다", async () => {
    const requests: Record<string, unknown>[] = [];
    const routeRequests: Record<string, unknown>[] = [];
    server.use(http.post(`${VALHALLA_BASE_URL}/trace_route`, async ({ request }) => {
      const body = await request.json() as Record<string, unknown>;
      requests.push(body);
      return HttpResponse.json(requests.length === 1
        ? { ...valhallaFixture, alternates: [valhallaFixture] }
        : valhallaFixture);
    }));
    server.use(http.post(`${VALHALLA_BASE_URL}/route`, async ({ request }) => {
      routeRequests.push(await request.json() as Record<string, unknown>);
      return HttpResponse.json(valhallaFixture);
    }));

    const route = await mapMatchValhallaRoute({
      polyline: [ORIGIN, DESTINATION],
      avoidHighway: true,
      baseUrl: VALHALLA_BASE_URL,
      timeoutMs: 1_000,
    });

    expect(route.polyline.at(-1)).toEqual(DESTINATION);
    expect(requests).toHaveLength(2);
    expect(requests[0]).toMatchObject({ costing_options: { auto: { use_highways: 0 } } });
    expect(requests[1]).toEqual({ ...requests[0], trace_options: { search_radius: 100 } });
  });

  it("재요청 후에도 목적지에 도달하지 않은 성공 응답은 거부한다", async () => {
    const respond = vi.fn(() => HttpResponse.json(valhallaFixture));
    server.use(http.post(`${VALHALLA_BASE_URL}/trace_route`, respond));
    server.use(http.post(`${VALHALLA_BASE_URL}/route`, () =>
      HttpResponse.json({ error: "route unavailable" }, { status: 503 }),
    ));

    await expect(mapMatchValhallaRoute({
      polyline: [ORIGIN, wgs84(37.01, 127.01)],
      baseUrl: VALHALLA_BASE_URL,
      timeoutMs: 1_000,
    })).rejects.toThrow(/전체 경로가 아닙니다/);
    expect(respond).toHaveBeenCalledTimes(2);
  });
});

describe("Valhalla timeout", () => {
  it("timeout을 명확한 오류로 구분한다", async () => {
    server.use(
      http.post(`${VALHALLA_BASE_URL}/route`, async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
        return HttpResponse.json(valhallaFixture);
      }),
    );

    await expect(
      fetchValhallaRoute({
        origin: ORIGIN,
        destination: DESTINATION,
        baseUrl: VALHALLA_BASE_URL,
        timeoutMs: 1,
      }),
    ).rejects.toMatchObject({ name: "ValhallaTimeoutError" });
  });
});
