import { describe, expect, it } from "vitest";
import {
  routeKey,
  placeKey,
  gridSnapWgs84,
  valhallaRouteKey,
  valhallaTraceRouteKey,
  valhallaMeasurementKey,
} from "../keys";
import { wgs84 } from "@/domain/types";

describe("routeKey", () => {
  const origin = wgs84(37.5, 127);
  const destination = wgs84(35.1, 129);
  const waypoint = wgs84(36.3, 128);

  it("기존 격자 키와 구분되는 v2 키에 좌표 해시를 넣는다", () => {
    const key = routeKey("dev", origin, destination);
    expect(key).toMatch(/^dev:route:v2:[a-f0-9]{24}:priority=RECOMMEND$/);
  });

  it("경유지 유무에 따라 다른 키", () => {
    const k1 = routeKey("dev", origin, destination);
    const k2 = routeKey("dev", origin, destination, waypoint);
    expect(k1).not.toBe(k2);
  });

  // avoidHighway를 켜고 끈 결과는 완전히 다른 경로다 — 키가 같으면 회피를 켠 사용자가
  // 끈 사용자의(또는 그 반대) 캐시된 경로를 그대로 받는다.
  it("avoidHighway 유무에 따라 다른 키 (기본 경로)", () => {
    const withAvoid = routeKey("dev", origin, destination, undefined, true);
    const withoutAvoid = routeKey("dev", origin, destination, undefined, false);
    expect(withAvoid).not.toBe(withoutAvoid);
  });

  it("avoidHighway 유무에 따라 다른 키 (경유 경로)", () => {
    const withAvoid = routeKey("dev", origin, destination, waypoint, true);
    const withoutAvoid = routeKey("dev", origin, destination, waypoint, false);
    expect(withAvoid).not.toBe(withoutAvoid);
  });

  it("avoidHighway를 생략하면 false와 같은 키다 (하위 호환)", () => {
    expect(routeKey("dev", origin, destination)).toBe(
      routeKey("dev", origin, destination, undefined, false),
    );
  });

  it("경로 우선순위가 다르면 서로 다른 키를 쓴다", () => {
    expect(routeKey("dev", origin, destination, undefined, false, "RECOMMEND"))
      .not.toBe(routeKey("dev", origin, destination, undefined, false, "TIME"));
  });
});

describe("gridSnapWgs84 — 익명 로그용 2km 격자 스냅", () => {
  it("\"x_y\" 형식 문자열을 반환한다", () => {
    const key = gridSnapWgs84(wgs84(37.5, 127.0));
    expect(key).toMatch(/^-?\d+_-?\d+$/);
  });

  it("아주 가까운 두 좌표는 같은 격자로 스냅된다", () => {
    const a = gridSnapWgs84(wgs84(37.5, 127.0));
    const b = gridSnapWgs84(wgs84(37.50001, 127.00001));
    expect(a).toBe(b);
  });

  it("충분히 떨어진 두 좌표는 다른 격자로 스냅된다", () => {
    const a = gridSnapWgs84(wgs84(37.5, 127.0));
    const b = gridSnapWgs84(wgs84(37.6, 127.1));
    expect(a).not.toBe(b);
  });
});

describe("placeKey", () => {
  it("{prefix}:place:{encoded} 형식", () => {
    const key = placeKey("dev", "강남역");
    expect(key.startsWith("dev:place:")).toBe(true);
  });

  it("쿼리가 다르면 다른 키", () => {
    expect(placeKey("dev", "강남역")).not.toBe(placeKey("dev", "서울역"));
  });
});

describe("Valhalla cache keys", () => {
  const origin = wgs84(37.42, 127.12);
  const destination = wgs84(37.88, 127.73);
  const waypoint = wgs84(37.6, 127.4);

  it("측정 캐시는 O/D·서버별로 격리하고 끝 슬래시는 정규화한다", () => {
    const key = valhallaMeasurementKey("dev", origin, destination, "http://local:8002");
    expect(key).toBe(valhallaMeasurementKey("dev", origin, destination, "http://local:8002/"));
    expect(key).not.toBe(valhallaMeasurementKey("dev", origin, destination, "https://prod"));
    expect(key).not.toBe(valhallaMeasurementKey("dev", destination, origin, "http://local:8002"));
  });

  it("경유지 포함 여부와 좌표가 경로 키에 반영된다", () => {
    expect(valhallaRouteKey("dev", origin, destination)).not.toBe(
      valhallaRouteKey("dev", origin, destination, waypoint),
    );
  });

  it("기본 폴리라인 점이 같으면 map-match 키를 재사용한다", () => {
    expect(valhallaTraceRouteKey("dev", [origin, destination])).toBe(
      valhallaTraceRouteKey("dev", [origin, destination]),
    );
  });

  it("같은 카카오 형상이어도 보정 endpoint가 다르면 map-match 키를 분리한다", () => {
    const correctedOrigin = wgs84(37.4201, 127.1201);
    expect(valhallaTraceRouteKey("dev", [origin, destination])).not.toBe(
      valhallaTraceRouteKey("dev", [origin, destination], false, correctedOrigin, destination),
    );
  });
});
