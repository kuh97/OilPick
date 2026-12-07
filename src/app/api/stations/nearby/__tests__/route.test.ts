import { describe, expect, it, vi } from "vitest";

const collectNearbyStationsMock = vi.fn();
vi.mock("@/services/station-service", () => ({
  collectNearbyStations: (...args: unknown[]) => collectNearbyStationsMock(...args),
}));

import { GET } from "../route";
import { wgs84 } from "@/domain/types";
import type { RefuelPoint } from "@/domain/types";

function station(overrides: Partial<RefuelPoint> = {}): RefuelPoint {
  return {
    id: "A0000001",
    name: "가까운주유소",
    brandCode: "SKE",
    energyType: "OIL",
    location: wgs84(37.5, 127.0),
    facilities: { carWash: false, maintenance: false, cvs: false },
    isKpetro: false,
    ...overrides,
  };
}

function request(query: string) {
  return new Request(`https://example.com/api/stations/nearby?${query}`);
}

describe("GET /api/stations/nearby — 요청 검증", () => {
  it("lat·lng·fuel이 없으면 400이다", async () => {
    const res = await GET(request(""));
    expect(res.status).toBe(400);
    expect(collectNearbyStationsMock).not.toHaveBeenCalled();
  });
});

describe("GET /api/stations/nearby — 정상 흐름", () => {
  it("경로 의존 필드(tier·detour 등) 없이 { stations } 형태로 반환한다", async () => {
    collectNearbyStationsMock.mockResolvedValue({
      stations: [{ station: station(), price: 1700, pricedOn: "2026-09-04", distanceM: 0 }],
    });

    const res = await GET(request("lat=37.5&lng=127.0&fuel=GASOLINE"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.stations).toHaveLength(1);
    expect(body.stations[0]).not.toHaveProperty("tier");
    expect(body.stations[0]).not.toHaveProperty("detour");
    expect(body.stations[0]).not.toHaveProperty("netSaving");
    expect(body.stations[0].distanceM).toBe(0); // 검색 지점과 동일 좌표
  });

  it("시설·브랜드·품질인증·셀프 필터를 station-service에 전달한다", async () => {
    collectNearbyStationsMock.mockResolvedValue({ stations: [] });

    await GET(request(
      "lat=37.5&lng=127.0&fuel=GASOLINE&facilities=CAR_WASH,CVS&brands=SKE,RTX&kpetroOnly=true&selfOnly=true",
    ));

    expect(collectNearbyStationsMock).toHaveBeenLastCalledWith(expect.objectContaining({
      origin: wgs84(37.5, 127.0),
      sort: "price",
      filters: {
        facilities: ["CAR_WASH", "CVS"],
        brands: ["SKE", "RTX"],
        kpetroOnly: true,
        selfOnly: true,
      },
    }));
  });

  it("서비스가 계산한 거리와 정렬 결과를 그대로 직렬화한다", async () => {
    collectNearbyStationsMock.mockResolvedValue({
      stations: [{ station: station(), price: 1700, pricedOn: "2026-09-04", distanceM: 1250 }],
    });

    const res = await GET(request("lat=37.5&lng=127.0&fuel=GASOLINE&sort=distance"));
    const body = await res.json();
    expect(body.stations.map((s: { id: string }) => s.id)).toEqual(["A0000001"]);
    expect(body.stations[0].distanceM).toBe(1250);
  });
});
