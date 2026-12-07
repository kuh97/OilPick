// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { reportNaviEvent, type NaviEvent } from "../reportNaviEvent";

const EVENT: NaviEvent = {
  searchId: "search-1",
  app: "KAKAO",
  rank: 1,
  tier: "DETOUR",
  netSaving: 3252,
  detourDistanceM: 1200,
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("reportNaviEvent", () => {
  it("sendBeacon이 성공하면 fetch를 호출하지 않는다", () => {
    const sendBeacon = vi.fn().mockReturnValue(true);
    const fetch = vi.fn();
    vi.stubGlobal("navigator", { sendBeacon });
    vi.stubGlobal("fetch", fetch);

    reportNaviEvent(EVENT);

    expect(sendBeacon).toHaveBeenCalledWith("/api/events/navi", expect.any(Blob));
    expect(fetch).not.toHaveBeenCalled();
  });

  it("sendBeacon을 사용할 수 없으면 keepalive fetch로 보낸다", () => {
    const sendBeacon = vi.fn().mockReturnValue(false);
    const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("navigator", { sendBeacon });
    vi.stubGlobal("fetch", fetch);

    reportNaviEvent(EVENT);

    expect(fetch).toHaveBeenCalledWith("/api/events/navi", expect.objectContaining({
      method: "POST",
      keepalive: true,
    }));
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual(EVENT);
  });
});
