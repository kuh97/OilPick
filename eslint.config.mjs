import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  globalIgnores([
    ".next/**",
    ".next-e2e/**",
    ".vercel/**",
    "out/**",
    "build/**",
    "coverage/**",
    "test-results/**",
    "next-env.d.ts",
    "scripts/**",
  ]),

  // ── 전역 any 금지 ────────────────────────────────────────────────────────
  {
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
    },
  },

  // ── domain/ 레이어 경계 (AGENTS.md §17.1) ────────────────────────────────
  // no-restricted-imports 는 개별 경로 패턴 배열 대신 paths/patterns 방식
  {
    files: ["src/domain/**/*.ts", "src/domain/**/*.tsx"],
    rules: {
      // domain/은 순수 계산만 담당하므로 상위 레이어·외부 시스템 어댑터를 참조하지 않음
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@/infra/**"],
              message: "domain/에서 infra를 import하지 마십시오 (AGENTS.md §7.1).",
            },
            {
              group: ["@/services/**"],
              message: "domain/에서 services를 import하지 마십시오 (AGENTS.md §7.1).",
            },
            {
              group: ["@/app/**"],
              message: "domain/에서 app을 import하지 마십시오 (AGENTS.md §7.1).",
            },
            {
              group: ["next/**"],
              message: "domain/에서 next/*를 import하지 마십시오 (AGENTS.md §7.1).",
            },
            {
              group: ["drizzle-orm/**", "drizzle-kit/**"],
              message: "domain/에서 Drizzle을 import하지 마십시오 (AGENTS.md §7.1).",
            },
            {
              group: ["@upstash/**"],
              message: "domain/에서 Upstash를 import하지 마십시오 (AGENTS.md §7.1).",
            },
            {
              group: ["zod"],
              message: "domain/에서 zod를 import하지 마십시오. 스키마 검증은 경계에서 수행합니다.",
            },
          ],
        },
      ],
      // Date.now() / new Date() 직접 호출 금지
      "no-restricted-syntax": [
        "error",
        {
          selector: "CallExpression[callee.object.name='Date'][callee.property.name='now']",
          message: "domain/ 에서 Date.now()를 쓰지 마십시오. 시각은 인자로 받으십시오 (AGENTS.md §7.1).",
        },
        {
          selector: "NewExpression[callee.name='Date']:not([arguments.length])",
          message: "domain/ 에서 new Date()를 쓰지 마십시오. 시각은 인자로 받으십시오 (AGENTS.md §7.1).",
        },
      ],
      // fetch / next 등 외부 의존 금지
      "no-restricted-globals": [
        "error",
        {
          name: "fetch",
          message: "domain/ 에서 fetch를 쓰지 마십시오 (AGENTS.md §7.1).",
        },
      ],
    },
  },

  // ── app/api/ — HTTP 경계는 services를 통해서만 infra에 접근 ───────────────
  {
    files: ["src/app/api/**/route.ts", "src/app/api/**/route.tsx"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@/infra/**"],
              message: "app/api에서 infra를 직접 import하지 마십시오. services를 경유하십시오 (AGENTS.md §17.1).",
            },
          ],
        },
      ],
    },
  },

  // ── infra/ — 외부 시스템 어댑터는 상위 레이어를 참조하지 않음 ────────────
  {
    files: ["src/infra/**/*.ts", "src/infra/**/*.tsx"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@/services/**", "@/app/**"],
              message: "infra/에서 services·app을 import하지 마십시오 (AGENTS.md §17.1).",
            },
          ],
        },
      ],
    },
  },

  // ── components/ — 직접 fetch 금지 ─────────────────────────────────────────
  {
    files: ["src/components/**/*.ts", "src/components/**/*.tsx"],
    rules: {
      "no-restricted-globals": [
        "error",
        {
          name: "fetch",
          message: "components/ 에서 fetch를 직접 호출하지 마십시오. lib/api/ 훅을 사용하십시오 (AGENTS.md §7.5).",
        },
      ],
    },
  },
]);

export default eslintConfig;
