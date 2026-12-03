# 오일픽 (OilPick)

**경로상의 최적의 주유소 길찾기**

출발지와 목적지를 입력하면 그 경로에서 주유하기 가장 좋은 주유소를 찾아줍니다.
경로 반경 안에 조건에 맞는 곳이 없으면 **"검색 결과 없음"으로 끝내지 않고**, 우회할 가치가 있는 주유소까지 찾아 경유 경로를 만들어 줍니다.

```
경로 확정 → 기본 경로 여러 개에서 경로상 후보를 먼저 확인
         → 경로상 후보가 없거나 사용자가 거리를 고르면 우회 후보를 넓혀 조회
         → 후보의 경유 경로를 검증해 거리·시간·예상 절약액을 계산
         → 결과 목록과 상세 화면에서 사용자가 비교할 수 있게 전달
```

---

## 왜 만드는가

티맵·네이버지도·카카오내비·오일나우 모두 "경로 주변 주유소 검색"을 제공하지만, 전부 **반경 하드 필터**를 씁니다. 반경 밖 주유소는 존재 자체가 사용자에게 전달되지 않습니다.

오일픽은 **반경으로 자르지 않고, 우회 비용과 이득을 비교해서 순위를 매깁니다.**

차이가 가장 크게 드러나는 사용자는 **LPG 차량 장거리 운전자**입니다. 자동차충전소는 주유소보다 훨씬 희소해서 "경로에 없음"이 자주 발생합니다.

---

## 주요 기능

| 기능                  | 설명                                                         |
| --------------------- | ------------------------------------------------------------ |
| 경로 기반 주유소 탐색 | 여러 기본 경로에서 경로상 후보를 먼저 찾고, 필요하면 우회 후보를 추가 탐색 |
| 우회 비용·이득 계산   | 순절감액 = 기준가 대비 절약분 − 우회 연료비                  |
| 경유 경로 정밀 계산   | 상위 후보는 실제 경유 경로를 호출해 우회 거리·시간을 실측    |
| 기준 모드 3종         | 추천(균형) / 최소비용 / 최단거리 — API 재호출 없이 즉시 전환 |
| 필터                  | 연료(필수) · 시설(세차·경정비·편의점) · 브랜드 · 품질인증 · 셀프 |
| 외부 내비 연결        | 카카오맵 / 네이버지도(경유지 포함) · 티맵(주유소를 목적지로) |
| 내 주변 주유소        | 현재 위치 기준 반경 3km                                      |

기능의 상세 정의는 [`docs/PRODUCT.md`](docs/PRODUCT.md)에 있습니다.

---

## 기술 스택

| 영역           | 선택                                                                                 |
| -------------- | ------------------------------------------------------------------------------------ |
| 프레임워크     | Next.js (App Router) · TypeScript                                                    |
| 플랫폼         | 모바일 웹 (반응형 SPA)                                                               |
| 패키지 매니저  | pnpm                                                                                 |
| 상태           | Zustand (+ `persist` → `localStorage`). 일반 사용자 로그인 없음 (`/admin` 운영자 인증은 별도) |
| 스타일 · UI    | Tailwind CSS + shadcn/ui (Button · Drawer · Tabs · Switch · Dialog · Badge · Alert · Sonner **여덟만**) |
| 검색 API       | SSE 스트리밍 + 인앱 브라우저용 JSON 폴백                                             |
| DB             | Neon (PostgreSQL) + **Drizzle ORM** — 전국 주유소 마스터(`refuel_point`), 임포트 이력, 익명 이벤트 로그 |
| 캐시           | Upstash Redis (REST) — 경로·장소 검색 응답, 시군구 코드 매핑                         |
| 경로·장소·지도 | 카카오모빌리티 길찾기 · 카카오 로컬 · 카카오맵 JS SDK                                |
| 주유소·가격    | 오피넷 "과거 판매가격" CSV(전국 전수, 일 1회) + 상세정보 API(시설 백필)              |
| 검증           | zod (서버 경계 전용)                                                                 |
| 테스트         | Vitest + MSW + Playwright                                                            |
| 린트 · 포맷    | ESLint + Prettier (레이어 경계 규칙 집행)                                            |
| 배포           | Vercel + Neon + Upstash (마켓플레이스 경유)                                          |

> **서비스 도착점은 소규모 실사용(지인·베타 수십 명)입니다.** 검색은 미리 만든 전국 유가 CSV를 DB에서 읽으므로 오피넷의 하루 300회 한도와 검색 횟수가 직접 연결되지 않습니다. 그 한도는 시설 정보 백필에 사용되며, 배치 사전수집·유료 API는 의도적으로 채택하지 않았습니다. 재검토 신호는 [`AGENTS.md`](AGENTS.md) §16.4에 있습니다.

> **AI/LLM을 사용하지 않습니다.** 금액·거리·시간은 전부 결정론적으로 계산하고, 추천 이유도 템플릿 규칙으로 생성합니다. 이유는 [`AGENTS.md`](AGENTS.md) §4를 보십시오.

---

## 프로젝트 구조

```
oilpick/
├── AGENTS.md          # AI Coding Agent 규칙 (필독)
├── README.md          # 이 파일
├── .env.example
├── docs/
│   ├── PRODUCT.md     # 무엇을 만드는가
│   ├── ARCHITECTURE.md# 어떻게 만드는가
│   ├── DESIGN.md      # 화면의 색·글꼴·간격 규칙
│   └── MIGRATION-DB.md# 유가 CSV·시설 정보 데이터 흐름
├── src/
│   ├── app/           # 화면 + Route Handlers (BFF)
│   ├── domain/        # 순수 계산 — 외부 의존 0
│   ├── services/      # 오케스트레이션
│   ├── infra/         # 외부 시스템 어댑터 (opinet · kakao · cache · db)
│   ├── components/
│   ├── store/         # Zustand 스토어
│   └── lib/api/       # 서버 호출 훅 (컴포넌트는 fetch를 직접 쓰지 않음)
├── scripts/           # 마스터 구축 · 배치 · 검증
└── tests/             # 통합 · E2E · MSW 픽스처
```

**전체 트리와 모듈별 책임은 [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) §2·§3에 있습니다.**
레이어 간 import 규칙은 [`AGENTS.md`](AGENTS.md) §7.1. **`src/domain/`은 순수 함수만 둡니다.**

---

## 로컬 실행

### 요구사항

- Node.js 24.15 이상 (CI는 Node 24 사용; 현재 `jsdom` 개발 의존성 요구사항)
- pnpm 11.24.0 (`packageManager` 필드로 고정)
- Neon PostgreSQL · Upstash Redis (Vercel 마켓플레이스로 프로비저닝 권장)
- 오피넷 인증키 · 카카오 개발자 앱 키

### 설치

```bash
git clone <repo-url> oilpick
cd oilpick
pnpm install
cp .env.example .env.local     # 아래 표를 참고해 값을 채웁니다
```

> Vercel 마켓플레이스로 Neon·Upstash를 붙였다면 `vercel env pull .env.local`로 접속 정보를 내려받을 수 있습니다.

### DB 준비

```bash
pnpm db:migrate               # drizzle-kit 마이그레이션 적용
pnpm data:import-csv          # 오피넷 유가 CSV → refuel_point 마스터 임포트 (최초 1회 + 이후 일 1회 cron)
```

> `refuel_point`(주유소 마스터)는 오피넷 유가 CSV(전국 전수, `UNI_ID` 포함)로 채웁니다 — 표준데이터는
> `UNI_ID`·시설 컬럼이 없어(`verify:standard-data` 실측) 쓰지 않습니다. 좌표가 없는 신규 주유소만
> 카카오 지오코딩으로 보강하고, 시설 정보(세차·정비·편의점)는 상세 API 백그라운드 백필로 채웁니다
> ([`docs/MIGRATION-DB.md`](docs/MIGRATION-DB.md) §4·§7 Phase E).

### 개발 서버

```bash
pnpm dev                      # http://localhost:3000
```

### 로컬 Valhalla

검색 단계의 후보 경로 검증은 로컬 Valhalla Docker를 사용합니다. 한국 OSM PBF와
생성된 타일은 Git에 커밋하지 않습니다. 기본 PBF 경로는
`./data/osm/south-korea-261103.osm.pbf`이며, 다른 경로를 쓰면 `VALHALLA_OSM_PBF_DIR`와
`VALHALLA_OSM_PBF_NAME`으로 바꿉니다.

첫 실행 때 PBF를 `data/valhalla/`에 한 번 복사해 Valhalla 입력과 생성 타일을
같은 영속 디렉터리에서 관리합니다. 이후 컨테이너 재시작 때는 기존 파일 해시와
타일을 사용합니다.

```bash
docker compose up -d       # 첫 실행은 PBF에서 타일을 생성하므로 오래 걸릴 수 있음
docker compose ps
docker compose logs -f valhalla
docker compose stop        # 컨테이너를 멈춤. 타일은 유지
docker compose start       # 기존 타일로 다시 시작
curl http://127.0.0.1:8002/status
```

타일을 다시 만들지 않고 컨테이너만 재시작하려면 `stop`과 `start`를 사용합니다.
`data/valhalla/`를 삭제하는 명령은 기본 사용법에 포함하지 않습니다.

현재 Vercel 서버는 개발자의 localhost Docker에 접근할 수 없습니다. 운영에서는
`VALHALLA_BASE_URL`에 설정한 HTTPS Valhalla 주소를 사용하며, Caddy reverse proxy가
`VALHALLA_API_KEY` 서버 전용 헤더를 확인한 요청만 내부 Valhalla로 전달합니다.

#### 한국 PBF 로컬 실측 (2026-11-05)

- 이미지: `ghcr.io/valhalla/valhalla-scripted:latest` (Valhalla `3.9.1-2085e78a5`)
- 입력 PBF: 약 `277MB`
- 초기 타일 생성: 약 `3분 20초` (서버 스레드 1개)
- 생성 타일: `595개`, `valhalla_tiles.tar` 약 `671MB`
- 생성 데이터 전체: 약 `1.7GB`
- 관측된 최대 메모리: 약 `2.1GiB` (Docker stats 표본 기준)
- 재시작: 약 `12초`, 기존 타일을 재사용하고 재생성하지 않음

검증한 요청은 Valhalla 기본 `route`, 출발지·주유소·목적지 `route`, 카카오
폴리라인을 `trace_route`의 `map_snap`으로 매핑하는 요청입니다. 단, OSM에 없는
중앙분리대·진입 제한은 map-match가 복구하지 못할 수 있으므로 검색 결과는
Valhalla 검색용 값이고 상세 최종 경로는 카카오 결과를 사용합니다.

### 검사

```bash
pnpm typecheck                # tsc --noEmit
pnpm lint                     # ESLint (레이어 경계 규칙 포함)
pnpm test                     # Vitest
pnpm test:e2e                 # Playwright
```

> **HTTPS 주의.** "현재 위치" 버튼은 브라우저 Geolocation API를 씁니다. `localhost`는 예외로 허용되지만, 로컬 IP(`192.168.x.x`)로 휴대폰에서 테스트하려면 HTTPS 터널(ngrok 등)이 필요합니다.

### 검증 스크립트

아래 스크립트는 초기 구축 때 아키텍처 결정을 검증하는 데 사용했고, 지금은 관련 외부 연동·데이터 형식·튜닝 파라미터를 바꿀 때 재검증합니다. 각 항목의 실패 시 영향은 [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) §12에 있습니다.

```bash
# Phase 0 — 초기 필수 검증(완료, 관련 변경 시 재실행)
pnpm verify:coord             # ③ KATEC↔WGS84 왕복 변환 오차 (50m 이내여야 함)
pnpm verify:standard-data     # ② 표준데이터의 좌표·시설 컬럼 + UNI_ID 조인 키
pnpm verify:price-time        # ⑪ 오피넷 응답에 가격 기준시각이 오는가
pnpm verify:upstash           # ⑬ Upstash 연결·원자성·무료 티어 월간 명령 수 점검

# Phase 5 — 파라미터 실측 (회랑 bbox 수집 기준으로 재작성됨, 2026-09-08)
pnpm verify:coverage          # ⑫ 회랑 bbox 수집이 전수 스캔 대비 후보를 누락하지 않는지
pnpm verify:t3-rate           # 노선 4개 × LPG 점검(기본값). 전체 유종은 -- --fuel=all
pnpm verify:uturn             # ④ 경로 API가 유턴·중앙분리대를 반영하는지 (실측 편차 확인)

# Phase 10 — 우회 실측
pnpm verify:detour "출발지" "목적지" [GASOLINE|DIESEL|LPG] [샘플수]
#   ⑭ 실제 ΔT·ΔD 분포 · ΔD=0 비율 · A6 시간 cap 판정
#   예: pnpm verify:detour "원익홀딩스 본사" "수내역 수인분당선" GASOLINE 40
```

검색 성능을 같은 조건으로 두 번 측정하려면 아래 명령을 실행합니다. 기존 캐시는 삭제하지
않으며 `PROBE_CACHE_NAMESPACE`를 매번 다른 값으로 주면 후보 측정 캐시가 없는 첫 검색을
재현합니다. 전체 시간·Redis 읽기/쓰기/전송량·Valhalla 호출 수·반복 결과 일치 여부를 출력합니다.

```bash
PROBE_CACHE_NAMESPACE=verify-search-20261203 pnpm exec tsx --env-file=.env.local scripts/verify/search-performance.mts 37.550728980328884 126.86557100595411 37.26826191449673 127.20289061822788
```

### 데이터 파이프라인

```bash
pnpm data:import-csv                    # 유가 CSV → refuel_point 마스터 (1회성 재구축)
pnpm data:download-csv [YYYYMMDD]       # 오피넷에서 CSV 다운로드 → Vercel Blob (GitHub Actions가 자동 실행)
pnpm data:backfill-details [--status|N] # 시설 정보 백필 실행 / 현황 확인 (Vercel Cron이 자동 실행)
```

> `data:backfill-details`는 오피넷 상세 API를 호출합니다(하루 한도 300회, prod 백필과 공유).
> 로컬에서는 `--status`(조회 전용)나 소량(`… 20`)으로만 돌리십시오.

---

## 환경변수

`.env.local`에 설정합니다. **서버 전용 키에 `NEXT_PUBLIC_` 접두사를 붙이지 마십시오.**

| 변수                        | 필수 | 설명                                                                                                                                                                                                          |
| --------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OPINET_CERT_KEY`           | ✅   | 오피넷 오픈 API 인증키. **서버 전용**                                                                                                                                                                         |
| `KAKAO_REST_API_KEY`        | ✅   | 카카오 REST 키 (모빌리티 길찾기 · 로컬 검색). **서버 전용**                                                                                                                                                   |
| `NEXT_PUBLIC_KAKAO_JS_KEY`  | ✅   | 카카오맵 JS SDK 키. 클라이언트 노출되므로 **개발자 콘솔에서 도메인 제한 필수** (`https://oilpick.kro.kr`, 로컬 개발 시 `http://localhost:3000`)                                                                 |
| `DATABASE_URL`              | ✅   | Neon 연결 문자열. 런타임은 HTTP 드라이버, 배치 스크립트는 TCP로 접속                                                                                                                                          |
| `UPSTASH_REDIS_REST_URL`    | ✅   | Upstash REST 엔드포인트                                                                                                                                                                                       |
| `UPSTASH_REDIS_REST_TOKEN`  | ✅   | Upstash REST 토큰. **서버 전용**                                                                                                                                                                              |
| `APP_BASE_URL`              | ✅   | 배포 URL. 딥링크 폴백·OG 태그에 사용                                                                                                                                                                          |
| `CRON_SECRET`               | ✅   | 크론 엔드포인트(`/api/cron/*`) 인증 토큰                                                                                                                                                                      |
| `BLOB_READ_WRITE_TOKEN`     | ✅   | Vercel Blob 토큰. 유가 CSV 보관·임포트에 사용                                                                                                                                                                 |
| `ADMIN_PASSWORD_HASH`       | —    | 관리자 공유 비밀번호의 scrypt 해시. 없으면 관리자 기능은 닫힘                                                                                                                                                   |
| `ADMIN_SESSION_SECRET`      | —    | 관리자 세션 토큰 해싱용 서버 비밀값                                                                                                                                                                              |
| `RESEND_API_KEY`            | —    | Resend 문의 알림 API 키. `FEEDBACK_NOTIFY_EMAIL`·`FEEDBACK_FROM_EMAIL`과 함께 설정할 때만 사용                                                                                                                     |
| `FEEDBACK_NOTIFY_EMAIL`     | —    | 문의 알림을 받을 관리자 이메일                                                                                                                                                                                   |
| `FEEDBACK_FROM_EMAIL`       | —    | Resend에서 인증한 발신자 주소. 예: `OilPick <noreply@example.com>`                                                                                                                                              |
| `REDIS_KEY_PREFIX`          | ✅   | Redis 키 접두사. `dev` / `prod` 로 환경 분리                                                                                                                                                                  |
| `VALHALLA_BASE_URL`         | —    | 운영 Valhalla HTTPS 주소. 기본값은 로컬 Docker `http://127.0.0.1:8002`                                                                                                                                          |
| `VALHALLA_API_KEY`          | ✅   | Caddy와 공유하는 Valhalla 서버 인증 키. **서버 전용**이며 `NEXT_PUBLIC_` 접두사를 붙이지 않음                                                                                                                    |
| `OPINET_CONCURRENCY`        | —    | 오피넷 동시 호출 수 (기본 `8`). CSV 임포트 지오코딩 / 시설 백필에서 사용                                                                                                                                       |
| `OPINET_BACKFILL_LIMIT`     | —    | 시설 백필 1회 처리량 (기본 `280`)                                                                                                                                                                             |
| `CACHE_BYPASS`              | —    | 디버깅용 캐시 우회. 기본 `false`. 운영에서 켜지 마십시오                                                                                                                                                      |

`OPINET_BASE_URL`·`KAKAO_MOBILITY_BASE_URL`·`KAKAO_LOCAL_BASE_URL`은 MSW를 쓰지 않는
경계 테스트나 로컬 프록시에서만 쓰는 선택적 엔드포인트 오버라이드입니다. 기본값은 각 공식 API
주소이며 운영에서 바꾸지 않습니다. `E2E_ADMIN_BYPASS_TOKEN`은 비운영 Playwright 전용이고,
프로덕션에서는 코드가 무시합니다. 로컬 Valhalla도 환경변수 검증과 요청 헤더 생성을 위해
비어 있지 않은 `VALHALLA_API_KEY`가 필요하지만, Docker 컨테이너 자체는 이 헤더를 검사하지 않습니다.

로컬 Valhalla Docker 설정은 다음 변수를 사용합니다.

| 변수                       | 기본값                                  | 설명                              |
| -------------------------- | --------------------------------------- | --------------------------------- |
| `VALHALLA_OSM_PBF_DIR`     | `./data/osm`                            | 호스트의 PBF 디렉터리             |
| `VALHALLA_OSM_PBF_NAME`    | `south-korea-261103.osm.pbf`            | 컨테이너가 읽을 PBF 파일명        |
| `VALHALLA_DATA_DIR`        | `./data/valhalla`                       | 타일·설정 영속 디렉터리           |
| `VALHALLA_PORT`            | `8002`                                  | localhost 바인딩 포트             |
| `VALHALLA_SERVER_THREADS`  | `4`                                     | Valhalla 서버 스레드 수           |
| `VALHALLA_IMAGE`           | `ghcr.io/valhalla/valhalla-scripted:latest` | Docker 이미지 오버라이드      |

### 키 발급

| 키     | 발급처                                                                         | 주의                                                                                                                                        |
| ------ | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| 오피넷 | [opinet.co.kr 오픈 API](https://www.opinet.co.kr/user/custapi/openApiIntro.do) | **일일 호출 한도 300회** — 검색은 오피넷을 쓰지 않고, 이 한도는 시설 정보 백필 크론이 소비. 상업적 이용은 사전 협의 필요 (052-216-2514) |
| 카카오 | [developers.kakao.com](https://developers.kakao.com)                           | 2026-07-21부터 무료 쿼터는 **계정에서 첫 번째로 활성화한 앱 하나**에만 제공. **앱을 새로 만들지 마십시오** — dev·prod가 같은 앱 키를 씁니다 |

---

## 개발 시작하기

1. [`AGENTS.md`](AGENTS.md)를 읽습니다. **먼저 읽으십시오.** 임의로 바꾸면 안 되는 것들이 정리되어 있습니다.
2. [`docs/PRODUCT.md`](docs/PRODUCT.md)에서 만들 기능의 정의와 계산식을 확인합니다.
3. [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)에서 어느 모듈에 코드를 둘지 확인합니다.
4. 변경 범위에 해당하는 테스트·검증 항목을 `ARCHITECTURE.md` §10·§12에서 확인합니다.

### 최초 구축 순서 (역사 기록)

아래 Phase는 현재 남은 TODO 목록이 아니라 저장소를 처음 구축한 의존성 순서입니다. 새 기능은
관련 계약과 테스트를 확인하되 Phase 0부터 다시 진행하지 않습니다. 각 Phase의 목적·선행 조건·
완료 기준은 [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) §10에 남겨 둡니다.

```
Phase 0   사전 검증 + 픽스처 저장          ← 코드보다 먼저
Phase 1   초기화 + 규칙 집행 장치(린트·CI)  ← 울타리를 먼저 친다
Phase 2   domain 순수 계산 + 단위 테스트   ★ 제품 신뢰도의 근간
Phase 3   infra — 오피넷 (KATEC·클라이언트)
Phase 4   infra — 카카오 (경로·장소)
Phase 5   실측 → 파라미터 확정            ★ 파이프라인보다 먼저
Phase 6   DB + 마스터 구축
Phase 7   services 파이프라인 (STEP 1~11)
Phase 8   API 계층 (SSE + JSON 폴백)
Phase 9   프론트 핵심 흐름
Phase 10  딥링크 + 실기기 매트릭스
Phase 11  내 주변 + 익명 이벤트 로깅
Phase 12  예외 전수 + 배포
```

**Phase 2를 건너뛰지 마십시오.** `d_perp`와 `NetSaving`이 틀리면 나머지가 전부 무의미합니다.

**모든 Phase의 공통 완료 기준: 코드 + 해당 테스트 + 문서 갱신.** 셋 중 하나라도 빠지면 그 단계는 끝난 게 아닙니다.

> 이후 **유가 CSV 데이터 전환**(Phase A~E)이 검색 데이터 경로를 오피넷 실시간 호출에서
> 일 1회 CSV 임포트 + DB 조회로 바꿨습니다. 상세는 [`docs/MIGRATION-DB.md`](docs/MIGRATION-DB.md).

---

## 문서

| 문서                                           | 언제 보는가                                                            |
| ---------------------------------------------- | ---------------------------------------------------------------------- |
| [`AGENTS.md`](AGENTS.md)                       | 코드를 쓰기 전에. 규칙·금지사항·불변식                                 |
| [`docs/PRODUCT.md`](docs/PRODUCT.md)           | 무엇을 만드는지 알아야 할 때. 기능·도메인 규칙·계산식·파라미터         |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | 어떻게 만드는지 알아야 할 때. 구조·모듈·API Contract·DB·외부 연동·배포 |
| [`docs/MIGRATION-DB.md`](docs/MIGRATION-DB.md) | 오피넷 실시간 검색에서 CSV·DB로 전환한 배경과 운영 점검 기록            |
| [`docs/DESIGN.md`](docs/DESIGN.md)             | 색·타이포·간격·컴포넌트 사이즈 토큰                                   |

같은 정보를 여러 문서에 중복해서 쓰지 않습니다. 찾는 정보가 없으면 [`AGENTS.md`](AGENTS.md) §11을 따르십시오.

---

## 알려진 제약

개발 판단에 직접 영향을 주는 것만 옮깁니다. **전체 목록과 근거는 [`docs/PRODUCT.md`](docs/PRODUCT.md) §5.2·§6.3과 [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) §5에 있습니다.**

- **가격은 실시간이 아닙니다** — 유가 CSV 하루 1회 스냅샷. 화면에 기준일자를 상시 표시합니다
- **24시간 영업 필터는 공개 데이터에 없습니다** — 셀프·시설·품질인증은 지원합니다
- **티맵은 딥링크로 경유지를 전달할 수 없습니다** — 주유소를 목적지로 넘기는 폴백
- **오피넷 상업적 이용은 한국석유공사 사전 협의가 필요합니다** — 광고를 붙이기 전에 문의
- **시설 정보는 상세 API 백필 대상입니다** — 현재 처리 현황은 `pnpm data:backfill-details --status`로 확인할 수 있습니다. 아직 확인되지 않은 시설은 시설 필터를 켰을 때 결과에서 제외됩니다

> Phase 0 필수 확인(②③⑪⑬)은 전부 완료됐습니다. 오피넷 일일 한도(①)·Vercel 함수 실행 시간(⑥)도
> 해결되었습니다. 전체 목록은 [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) §12.
