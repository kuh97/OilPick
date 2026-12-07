/**
 * Valhalla route·trace_route 응답 경계 스키마.
 * Valhalla 고유 필드와 단위 변환은 infra/valhalla 안에 가둡니다.
 */

import { z } from "zod";

const ValhallaSummarySchema = z.object({
  length: z.number().nonnegative(), // kilometers — 요청 units=kilometers
  time: z.number().nonnegative(), // seconds
});

const ValhallaLegSchema = z.object({
  summary: ValhallaSummarySchema,
  shape: z.string().min(1), // encoded polyline, precision 6
});

const ValhallaLocationSchema = z.object({
  type: z.string().optional(),
  lat: z.number(),
  lon: z.number(),
  original_index: z.number().int().optional(),
});

const ValhallaTripSchema = z.object({
  status: z.number().int(),
  status_message: z.string().optional(),
  summary: ValhallaSummarySchema,
  legs: z.array(ValhallaLegSchema).min(1),
  locations: z.array(ValhallaLocationSchema).optional(),
});

/** trace_route의 alternates는 분리된 나머지 구간을 담으므로 trip만 검증한다. */
const ValhallaAlternateSchema = z.object({ trip: ValhallaTripSchema });

export const ValhallaResponseSchema = z.object({
  alternates: z.array(ValhallaAlternateSchema).optional(),
  trip: ValhallaTripSchema,
});

export type ValhallaResponse = z.infer<typeof ValhallaResponseSchema>;

export const ValhallaSummaryResponseSchema = z.object({
  trip: z.object({ status: z.literal(0), summary: ValhallaSummarySchema }),
});
