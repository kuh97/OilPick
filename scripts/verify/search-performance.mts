/**
 * 검색 서비스 실측 (HTTP 실행 제한 제외).
 * pnpm exec tsx --env-file=.env.local scripts/verify/search-performance.mts <출발위도> <출발경도> <도착위도> <도착경도>
 * PROBE_CACHE_NAMESPACE를 지정하면 후보 캐시만 별도 공간에 저장하여 첫 계산을 재현한다.
 * 기존 캐시는 삭제하지 않는다. 두 번째 검색은 같은 진단 캐시를 재사용한다.
 */
import { search } from "@/services/recommendation-service";
import { getRedis } from "@/infra/cache/redis";
import { env } from "@/infra/env";
import { wgs84 } from "@/domain/types";
import type { SearchInput } from "@/domain/types";
import type { RedisLike } from "@/services/route-service";
import { DEFAULT_EFFICIENCY, DEFAULT_REFUEL_AMOUNT, V_TIME } from "@/domain/params";

const coordinates = process.argv.slice(2).map(Number);
if (coordinates.length !== 4 || coordinates.some(value => !Number.isFinite(value))) {
  throw new Error("출발 위도·경도, 도착 위도·경도 4개를 입력하세요.");
}
const input: SearchInput = {
  origin: wgs84(coordinates[0], coordinates[1]),
  destination: wgs84(coordinates[2], coordinates[3]),
  vehicle: {fuel: "GASOLINE", efficiencyKmPerL: DEFAULT_EFFICIENCY.GASOLINE,
    refuelAmountL: DEFAULT_REFUEL_AMOUNT, timeValuePerMin: V_TIME},
  filters: {facilities: [], brands: [], kpetroOnly: false, selfOnly: false},
  mode: "balanced", avoidHighway: false,
};
const redis = getRedis();
const originalFetch = globalThis.fetch;
const cacheKey = (key: string) => process.env.PROBE_CACHE_NAMESPACE && key.includes(":valhalla:measurements:")
  ? `${process.env.PROBE_CACHE_NAMESPACE}:${key}` : key;
let reference: string | undefined;
try {
  for (const run of ["first", "repeat"]) {
    let redisGets = 0, redisSets = 0, redisReadBytes = 0, routeCalls = 0, traceCalls = 0;
    const measuredRedis: RedisLike = {
      get: async key => {
        redisGets++;
        const value = await redis.get<string>(cacheKey(key));
        redisReadBytes += value ? Buffer.byteLength(value) : 0;
        return value;
      },
      set: async (key, value, options) => {
        redisSets++;
        return redis.set(cacheKey(key), value, options);
      },
      incrby: redis.incrby.bind(redis), expire: redis.expire.bind(redis),
    };
    globalThis.fetch = async (url, options) => {
      const path = new URL(typeof url === "string" ? url : url instanceof URL ? url : url.url).pathname;
      if (path === "/route") routeCalls++;
      if (path === "/trace_route") traceCalls++;
      return originalFetch(url, options);
    };
    const startedAt = performance.now();
    const result = await search(input, undefined, {redis: measuredRedis, valhallaBaseUrl: env.VALHALLA_BASE_URL});
    const comparable = JSON.stringify({...result, searchId: undefined});
    reference ??= comparable;
    console.log(JSON.stringify({run, elapsedMs: Math.round(performance.now() - startedAt),
      redisGets, redisSets, redisReadBytes, routeCalls, traceCalls,
      candidates: result.candidates.length, warnings: result.warnings,
      identicalResult: reference === comparable}));
  }
} finally {
  globalThis.fetch = originalFetch;
}
