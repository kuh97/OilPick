import { describe, expect, it } from "vitest";
import { parseRouteMeasurements } from "../valhalla-measurements";

describe("measurement cache boundary", () => {
  it.each([null, "not json", "[]", '{"key":{"distanceM":-1,"durationS":10,"expiresAtMs":100}}', '{"key":{"distanceM":1.2,"durationS":10,"expiresAtMs":100}}'])
    ("손상되거나 단위 계약에 맞지 않는 캐시는 미스로 처리한다: %s", raw => {
      expect(parseRouteMeasurements(raw)).toEqual({});
    });
  it("유효한 m·s 정수 측정치를 읽는다", () => {
    expect(parseRouteMeasurements('{"key":{"distanceM":123,"durationS":40,"expiresAtMs":100}}'))
      .toEqual({key:{distanceM:123,durationS:40,expiresAtMs:100}});
  });
});
