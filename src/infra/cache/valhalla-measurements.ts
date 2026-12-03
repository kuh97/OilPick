import { z } from "zod";

const MeasurementsSchema = z.record(z.object({
  distanceM: z.number().int().nonnegative(),
  durationS: z.number().int().nonnegative(),
  expiresAtMs: z.number().int().nonnegative(),
}));

/** 검색용 캐시는 경로 좌표 없이 총 거리·시간만 저장한다. */
export type RouteMeasurements = z.infer<typeof MeasurementsSchema>;

export function parseRouteMeasurements(raw: string | null): RouteMeasurements {
  if (!raw) return {};
  try {
    const parsed = MeasurementsSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : {};
  } catch {
    return {};
  }
}
