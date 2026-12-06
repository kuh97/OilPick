import { fetchValhallaRouteSummary } from "@/infra/valhalla/client";
import { valhallaMeasurementKey, valhallaRouteKey } from "@/infra/cache/keys";
import { parseRouteMeasurements } from "@/infra/cache/valhalla-measurements";
import type { RouteMeasurements } from "@/infra/cache/valhalla-measurements";
import { VALHALLA_CACHE_TTL_S } from "@/domain/params";
import type { WGS84Point } from "@/domain/types";
import type { RedisLike } from "./route-service";

/** 같은 O/D의 후보 측정치를 한 번 읽고, 경로·단계 간 동일 요청을 공유한다. */
export async function createRouteMeasurements(options: {
  redis: RedisLike;
  prefix: string;
  origin: WGS84Point;
  destination: WGS84Point;
  baseUrl: string;
  avoidHighway?: boolean;
  timeoutMs: number;
  signal?: AbortSignal;
}) {
  const key = valhallaMeasurementKey(
    options.prefix, options.origin, options.destination, options.baseUrl,
    options.avoidHighway,
  );
  const cached = await options.redis.get(key).catch(() => null);
  const summaries = parseRouteMeasurements(cached);
  const pending = new Map<string, Promise<RouteMeasurements[string] | null>>();
  let dirty = false;

  return {
    measure(point: WGS84Point): Promise<RouteMeasurements[string] | null> {
      options.signal?.throwIfAborted();
      const routeKey = valhallaRouteKey(options.prefix, options.origin, options.destination, point);
      const summary = summaries[routeKey];
      if (summary && summary.expiresAtMs > Date.now()) return Promise.resolve(summary);
      const existing = pending.get(routeKey);
      if (existing) return existing;

      const request = (async () => {
        try {
          const route = await fetchValhallaRouteSummary({ ...options, waypoint: point });
          const measured = {
            distanceM: route.distanceM, durationS: route.durationS,
            expiresAtMs: Date.now() + VALHALLA_CACHE_TTL_S * 1000,
          };
          summaries[routeKey] = measured;
          dirty = true;
          return measured;
        } catch {
          options.signal?.throwIfAborted();
          return null;
        }
      })();
      pending.set(routeKey, request);
      return request;
    },
    async flush(): Promise<void> {
      if (!dirty) return;
      // 캐시 장애로 정상적으로 계산한 후보를 버리지 않는다.
      await options.redis.set(key, JSON.stringify(summaries), { ex: VALHALLA_CACHE_TTL_S })
        .catch(() => undefined);
      dirty = false;
    },
  };
}
