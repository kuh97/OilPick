/** Vercel Cron 공통 인증 — HTTP 라우트에서 환경변수를 직접 참조하지 않도록 합니다. */

import { env } from "@/infra/env";

export function isCronAuthorized(authorizationHeader: string | null): boolean {
  return authorizationHeader === `Bearer ${env.CRON_SECRET}`;
}
