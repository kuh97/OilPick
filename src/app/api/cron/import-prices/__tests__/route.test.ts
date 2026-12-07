import { describe, expect, it, vi, beforeEach } from "vitest";

vi.mock("@/infra/env", () => ({ env: { CRON_SECRET: "test-secret" } }));

const runPriceImport = vi.fn();
vi.mock("@/services/price-import-service", () => ({
  runPriceImport: (...a: unknown[]) => runPriceImport(...a),
}));

import { GET } from "../route";

function req(auth?: string, date?: string): Request {
  const url = new URL("https://x/api/cron/import-prices");
  if (date) url.searchParams.set("date", date);
  return new Request(url, {
    headers: auth ? { authorization: auth } : {},
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("GET /api/cron/import-prices", () => {
  it("Authorization 헤더가 없거나 틀리면 401", async () => {
    expect((await GET(req())).status).toBe(401);
    expect((await GET(req("Bearer wrong"))).status).toBe(401);
    expect(runPriceImport).not.toHaveBeenCalled();
  });

  it("Blob에 CSV가 없으면 DOWNLOAD_FAILED를 200으로 응답하고 로그를 남긴다", async () => {
    runPriceImport.mockResolvedValue({ status: "DOWNLOAD_FAILED", detail: "opinet/latest/ 없음", pricedOn: null });

    const res = await GET(req("Bearer test-secret"));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "DOWNLOAD_FAILED" });
    expect(runPriceImport).toHaveBeenCalledWith(undefined);
  });

  it("정상: Blob CSV를 importPrices에 넘기고 결과를 200으로 반환", async () => {
    runPriceImport.mockResolvedValue({ status: "OK", pricedOn: "2026-09-05", oilRows: 100, lpgRows: 5, geocoded: 0, skippedNoCoord: 0 });

    const res = await GET(req("Bearer test-secret"));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "OK", pricedOn: "2026-09-05" });
    expect(runPriceImport).toHaveBeenCalledWith(undefined);
  });

  it("date가 있으면 latest가 아니라 지정 archive를 읽는다", async () => {
    runPriceImport.mockResolvedValue({ status: "OK", pricedOn: "2026-11-02", oilRows: 100, lpgRows: 5, geocoded: 0, skippedNoCoord: 0 });

    const res = await GET(req("Bearer test-secret", "20261102"));

    expect(res.status).toBe(200);
    expect(runPriceImport).toHaveBeenCalledWith("20261102");
  });

  it("date 형식이 잘못되면 400이고 Blob을 읽지 않는다", async () => {
    const res = await GET(req("Bearer test-secret", "2026-11-02"));

    expect(res.status).toBe(400);
    expect(runPriceImport).not.toHaveBeenCalled();
  });

  it("게이트 실패도 200으로 반환 (어제 데이터로 서비스 지속이 정상)", async () => {
    runPriceImport.mockResolvedValue({ status: "GATE_FAILED", gate: "G4", detail: "행 수 급감", pricedOn: "2026-09-05" });

    const res = await GET(req("Bearer test-secret"));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "GATE_FAILED", gate: "G4" });
  });
});
