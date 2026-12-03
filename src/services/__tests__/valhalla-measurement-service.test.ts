import { beforeEach, describe, expect, it, vi } from "vitest";
import { createRouteMeasurements } from "../valhalla-measurement-service";
import { fetchValhallaRouteSummary } from "@/infra/valhalla/client";
import { wgs84 } from "@/domain/types";
import { VALHALLA_CACHE_TTL_S } from "@/domain/params";
import type { RedisLike } from "../route-service";

vi.mock("@/infra/valhalla/client", () => ({ fetchValhallaRouteSummary: vi.fn() }));
const fetchRoute = vi.mocked(fetchValhallaRouteSummary);
const origin = wgs84(37, 127);
const destination = wgs84(37.5, 127.5);
const station = wgs84(37.1, 127.1);
const viaRoute = { distanceM: 42_000, durationS: 3_600, polyline: [origin, station, destination] };

function options() {
  const data = new Map<string, string>();
  const redis: RedisLike = {
    get: vi.fn(async (key: string) => data.get(key) ?? null),
    set: vi.fn(async (key: string, value: string) => { data.set(key, value); }),
    incrby: vi.fn(), expire: vi.fn(),
  };
  return {redis, prefix: "test", origin, destination, baseUrl: "http://valhalla.test", timeoutMs: 5000};
}

beforeEach(() => {
  vi.clearAllMocks();
  fetchRoute.mockResolvedValue(viaRoute);
});

describe("candidate route measurements", () => {
  it("동시 요청과 다음 단계의 같은 경유지를 한 번만 계산하고 거리·시간만 저장한다", async () => {
    const deps = options();
    const measurements = await createRouteMeasurements(deps);
    const [a, b] = await Promise.all([measurements.measure(station), measurements.measure(station)]);
    expect(a).toEqual(b);
    await measurements.measure(station);
    await measurements.flush();
    expect(fetchRoute).toHaveBeenCalledTimes(1);
    expect(deps.redis.get).toHaveBeenCalledTimes(1);
    expect(deps.redis.set).toHaveBeenCalledTimes(1);
    expect(vi.mocked(deps.redis.set).mock.calls[0][1]).not.toContain("polyline");
    const repeated = await createRouteMeasurements(deps);
    expect(await repeated.measure(station)).toMatchObject({distanceM: 42_000, durationS: 3_600});
    await repeated.flush();
    expect(fetchRoute).toHaveBeenCalledTimes(1);
    expect(deps.redis.set).toHaveBeenCalledTimes(1);
  });

  it("다른 후보를 추가 저장해도 기존 측정치의 1시간 유효기간을 연장하지 않는다", async () => {
    const clock = vi.spyOn(Date, "now");
    try {
      clock.mockReturnValue(1_000);
      const deps = options();
      const first = await createRouteMeasurements(deps);
      await first.measure(station);
      await first.flush();
      clock.mockReturnValue(VALHALLA_CACHE_TTL_S * 1000);
      const second = await createRouteMeasurements(deps);
      await second.measure(wgs84(37.2, 127.2));
      await second.flush();
      clock.mockReturnValue(VALHALLA_CACHE_TTL_S * 1000 + 1_001);
      const third = await createRouteMeasurements(deps);
      await third.measure(station);
      expect(fetchRoute).toHaveBeenCalledTimes(3);
    } finally { clock.mockRestore(); }
  });

  it("캐시 읽기·쓰기 실패가 성공한 경로 계산을 버리지 않는다", async () => {
    const deps = options();
    vi.mocked(deps.redis.get).mockRejectedValue(new Error("cache offline"));
    vi.mocked(deps.redis.set).mockRejectedValue(new Error("cache offline"));
    const measurements = await createRouteMeasurements(deps);
    expect(await measurements.measure(station)).toMatchObject({distanceM: 42_000});
    await expect(measurements.flush()).resolves.toBeUndefined();
  });

  it("후보 하나의 실패를 다른 후보와 분리하고 실패값은 저장하지 않는다", async () => {
    const deps = options();
    fetchRoute.mockRejectedValueOnce(new Error("route failed"));
    const measurements = await createRouteMeasurements(deps);
    expect(await measurements.measure(station)).toBeNull();
    expect(await measurements.measure(wgs84(37.2, 127.2))).toMatchObject({distanceM: 42_000});
    await measurements.flush();
    expect(Object.keys(JSON.parse(vi.mocked(deps.redis.set).mock.calls[0][1]))).toHaveLength(1);
  });

  it("검색 취소를 후보별 실패로 삼키지 않는다", async () => {
    const controller = new AbortController();
    const measurements = await createRouteMeasurements({...options(), signal: controller.signal});
    fetchRoute.mockImplementationOnce(async () => {
      controller.abort();
      throw new DOMException("Aborted", "AbortError");
    });
    await expect(measurements.measure(station)).rejects.toMatchObject({name: "AbortError"});
  });
});
