# RS-D1 세부 계획서 v1.0

- 상태: **승인** (2026-12-25 — §9 결정 항목 1~5 사용자 승인. S1~S5 실행 진행)
- 작성: OpenCode
- 상위 문서: PLAN.md v1.1 §9 (RS-D1), docs/ADR-001-SCOPE.md, docs/ADR-002-AUTH.md, docs/ADR-003-ENFORCEMENT.md
- 하위 문서: TASKS.md (D1-1~D1-7), PROGRESS.md
- 검토 방법: §9 "사용자 결정 항목"과 §10 "검토 체크리스트" 중점 확인

---

## 1. 목표 및 완료 조건

### 목표

RS-D0가 증명한 경로 A(커스텀 MCP Plugin → 봉봉) 위에, **권한 있는 실제 서비스의 토대**를
놓는다: 인증된 MCP 엔드포인트, 영속 데이터 모델, 고정 fixture, API 계약, 권한 차단.

### 완료 조건 (PLAN.md §9 + ADR 보강)

1. `docker compose -p rs-dots-poc up -d --build`로 api·postgres·keycloak 기동, 모두 healthy
2. `/mcp`가 **OAuth 필수** — 미인증 401, 유효 agent 토큰으로 도구 호출 성공
3. 권한 차단: agent 토큰 → owner 경로 403, owner 토큰 → MCP 도구 403, 위조·만료 토큰 401
4. PostgreSQL migration이 빈 DB에서 깨끗이 적용되고, 재시작 후 데이터 보존
5. fixture 2종(PUBLIC/RESTRICTED)이 서버 등록 메타데이터로 시드되고 digest 검증 통과
6. 자동 시험: 단위·통합 전부 green (시험 매트릭스 §6)
7. (사용자) ChatGPT 플러그인 재등록(OAuth) + 봉봉 read→write→read 재시험 결과 기록

### 명시적 비목표 (D1에서 하지 않음)

- 위임·정책 판정 로직(L0~L3), idempotency **집행** → D2 (스키마/제약만 준비)
- Witness, veto/철회, SMTP → D3
- Portal UI → D4
- 봉봉을 통한 실제 업무 시나리오 → D5

---

## 2. 기술 설계 결정 (요약)

| # | 결정 | 선택 | 근거 | 대안(거부) |
|---|---|---|---|---|
| D-1 | 저장소 구조 | npm workspaces monorepo | PLAN §8.1 레이아웃, 1인 개발 오버헤드 최소 | 단일 패키지(재작업 위험), 별도 저장소(과분함) |
| D-2 | DB | PostgreSQL 16-alpine + `node-pg-migrate`(SQL 파일) + `pg` 드라이버 | PLAN §8 "SQL migration", ORM 없이 SQL 감사 용이 | drizzle/prisma(코드 생성 계층 추가), raw+자체 러너(도구 재발명) |
| D-3 | IdP | Keycloak 26 (로컬 Docker, realm `rs-d0`) | ADR-002 — 외부 의존 0, PLAN §8 제안 | Auth0(외부 의존), 직접 구현(보안 부채) |
| D-4 | 토큰 검증 | SDK `OAuthTokenVerifier` 인터페이스 구현 + `jose`(JWKS/issuer/aud/exp/scope) + Fastify preHandler | SDK 미들웨어(requireBearerAuth)는 Express 전용 — 확인됨. transport는 `req.auth` 전달 지원 확인 | Express 전환(불가), jose 없이 수작업 파싱(위험) |
| D-5 | Keycloak 저장소 | 동일 postgres 인스턴스의 별도 DB `keycloakdb` + 별도 유저 | PoC 단순화. 프로젝트 분리 원칙(§3.2)은 "기존 PoC 대비"이므로 충족 | 별도 컨테이너 DB(리소스 낭비), H2(재시작시 소실) |
| D-6 | audience 정책 | 기본: `RS_API_AUDIENCE` env 값과 aud 비교(Keycloak audience mapper로 `rs-api` 부여). 커넥터 실측 후 조정 | RFC 8707 resource 지향, 검증 지점 단일화 | aud=clientId 허용(범위 넓음) — 폴백으로만 |
| D-7 | D0 probe 이관 | `rs_*` 도구 3종 유지, `test_records` → Postgres `probe_records` 테이블(운영 스키마와 분리) | ADR-001 — 연결 재시험 가치 | probe 폐기(재시험 수단 상실) |
| D-8 | canonical JSON | packages/core에 RFC 8785(JCS) 방식 직렬화 구현(지원 타입: string/number/boolean/null/array/object, number는 ES 규칙) + SHA-256 → action_hash | PLAN §5.1 "JCS 또는 명시된 일관된 정규화", 외부 의존 0 | JCS 라이브러리 추가(의존성 증가, 지원 타입은 우리가 통제) |
| D-9 | 서비스명 | compose 서비스 `mcp` → `api`로 개명, 이미지 `record-seal-dots-api:0.2.0` | D1에서 REST+MCP 통합 서버가 됨 | mcp 유지(이름 불일치) |

---

## 3. 변경 후 저장소 구조

```text
record-seal-dots/                  (루트 = npm workspaces)
  package.json                     # workspaces: apps/*, packages/*
  tsconfig.base.json               # 공유 컴파일 옵션
  compose.yaml  Dockerfile(루트 유지, apps/api 기준 빌드)
  .env / .env.example              # 비밀은 .env만 (사용자 관리)
  apps/
    api/                           # Fastify 서버 (구 src/ 이관)
      package.json  tsconfig.json
      src/
        server.ts                  # 부팅·라우트 와이어링
        routes/                    # /healthz, /mcp, /api/agent/*, /api/owner/*(stub)
        auth/                      # token-verifier.ts(jose), preHandler, principal 매핑
        db/                        # pg pool, repositories, migrations 러너 스크립트
        tools/                     # MCP 도구 (probe 3종)
        log.ts  config.ts  validation.ts
      tests/                       # api 단위 테스트
  packages/
    contracts/                     # zod 스키마 단일 원천 (PLAN §8)
      src/                         # mcp 도구 입출력, REST 계약, 에러 봉투, 상태 enum
    core/                          # 결정론적 순수 로직 (I/O 없음)
      src/                         # state-machine.ts, canonical.ts, digest.ts, transitions
  db/
    migrations/                    # node-pg-migrate SQL 파일 (001_init.sql ...)
    seed/                          # fixture 시드 (비민감 고정 데이터)
    keycloak/                      # realm JSON(비밀 없음) + bootstrap 스크립트(시크릿은 env)
  tests/
    unit/                          # 크로스컷 단위 (기존 D0 테스트 이관·확장)
    integration/                   # compose 대상 통합·권한 차단 시험
    smoke.mjs                      # 실행 중 서버 대상 (OAuth 토큰 주입 지원)
  tools/                           # call-log.mjs 등 (유지, DB 접근부 pg 전환)
  docs/                            # PLAN/ADR/계획서/시험 문서
```

의존 방향(단방향): `api → core`, `api → contracts`, `core → contracts`(타입만). `core`는 DB/HTTP 모른다.

---

## 4. 워크 패키지 설계 (D1-2 ~ D1-7)

### D1-2 구조 재편 (단계 S1)

- **변경**: 루트 package.json(workspaces), tsconfig.base.json, packages/contracts·core 스캐폴드,
  `src/*` → `apps/api/src/*` 이동, 기존 tests 이관, Dockerfile 경로 갱신.
  이 시점에는 **아직 sqlite 유지**(동작 보존) — DB 전환은 S2.
- **설계 세부**:
  - 패키지명: `@rs-dots/contracts`, `@rs-dots/core`, `@rs-dots/api` (private)
  - 빌드 순서: contracts → core → api (루트 스크립트 `npm run build`가 체인)
  - tsconfig: NodeNext 유지, package.json `exports` → `./dist/*.js`
- **수용 기준**: `npm run typecheck` 0 오류, 단위 테스트 green, 로컬 sqlite 서버 기동 + smoke 27/27
  (동작 불변 — 재편은 리팩터링 커밋만).
- **커밋**: `refactor: 모노레포 구조 재편 (D1-2)`
- **리스크**: 낮음. Windows에서 workspaces 심링크/빌드 경로 확인이 관건 — S1에서 즉시 검증.

### D1-3 PostgreSQL + migration (단계 S2)

- **변경**: compose에 `postgres:16-alpine`, `db/migrations/001_init.sql`, `apps/api/src/db/`(pg pool +
  repositories), probe 도구 store를 pg로 전환, sqlite 의존 제거, `db/seed/` fixture 시드.
- **스키마 초안 (PLAN §5.1 → DDL 요지)**:

```sql
-- principals: 인증 주체
--   id UUID PK / auth_subject TEXT UNIQUE / role TEXT CHECK IN ('owner','agent','service') / created_at
-- agent_connections: Agent 연결 (회원 간 격리 단위)
--   id UUID PK / principal_id FK / auth_subject TEXT / active BOOL / scope TEXT
--   / created_at / last_seen_at / UNIQUE(principal_id, auth_subject)
-- intents: 사용자 의도
--   id UUID PK / principal_id FK / description TEXT / version INT / created_at
-- delegations: 위임
--   id UUID PK / intent_id FK / connection_id FK / action_set TEXT[] / allowed_recipient TEXT
--   / policy_version TEXT / expires_at / action_limit INT / revoked_at / created_at
-- fixtures: 서버 등록 고정 fixture (Agent 수정 금지)
--   id TEXT PK / type TEXT / data_classification TEXT CHECK IN ('PUBLIC','RESTRICTED_FIXTURE')
--   / digest TEXT / seeded_content TEXT / created_at
-- requests: 행위 요청 (D2에서 집행, D1은 스키마만)
--   id UUID PK / principal_id FK / connection_id FK / delegation_id FK
--   / idempotency_key TEXT / action_type TEXT / target TEXT / fixture_id FK
--   / action_hash TEXT / policy_version TEXT / level TEXT / status TEXT
--   / created_at / expires_at / review_until
--   / UNIQUE(connection_id, idempotency_key)   ← 멱등성 제약은 D1에 반영, 집행은 D2
-- audit_events: 감사 체인
--   id BIGINT PK / event_id UUID UNIQUE / request_id FK / event_type TEXT / actor TEXT
--   / occurred_at / digest TEXT / prev_digest TEXT
-- probe_records: D0 probe 분리 테이블 (운영 스키마와 무관)
--   record_id TEXT PK / label TEXT / created_at / source TEXT
```

- **migration 도구**: node-pg-migrate — `npm run db:migrate`(up), `db:migrate:down`(마지막 되돌림),
  `db:seed`(fixture idempotent 시드, ON CONFLICT DO NOTHING).
- **환경 변수(.env)**: `POSTGRES_PASSWORD`(사용자 생성), `DATABASE_URL`(api용),
  `KC_DB_*`(keycloak용). `.env.example`에 placeholder만 갱신.
- **수용 기준**: 빈 DB에서 migrate+seed 성공, 재시작 후 probe record 보존, smoke 27/27(compose 대상),
  repository 단위 테스트, `docker compose exec postgres psql` 접근 확인.
- **커밋**: `feat: PostgreSQL 전환 및 스키마 migration (D1-3)`, `feat: fixture 시드 (D1-5와 동일 커밋 허용)`
- **리스크**: 낮음~중(스키마 검토). UNIQUE 제약·FK 방향은 ADR-003 불변식 4·7과 대조해서 작성.

### D1-4 Keycloak + OAuth (단계 S3) — ADR-002 실행

- **변경**: compose에 `keycloak` 서비스, `db/keycloak/rs-d0-realm.json`(비밀 없음) +
  `db/keycloak/bootstrap.mjs`(admin API로 클라이언트 시크릿 주입, idempotent),
  `apps/api/src/auth/token-verifier.ts`(jose) + preHandler + principal 매핑, 라우트 스터브.
- **Keycloak 구성 체크리스트**:
  - 이미지: `quay.io/keycloak/keycloak:26.x` (착수 시 고정 버전 기록)
  - env: `KC_BOOTSTRAP_ADMIN_USERNAME/PASSWORD`(.env — **로그 출력 금지**),
    `KC_DB=postgres` + `KC_DB_URL`/`KC_DB_USERNAME`/`KC_DB_PASSWORD`(keycloakdb),
    `KC_HTTP_ENABLED=true`, `KC_PROXY_HEADERS=xforwarded`, `KC_HOSTNAME=auth.sas-security.site`
  - 호스트 포트 미노출 — cloudflared가 compose 네트워크에서 `keycloak:8080`으로만 접근
  - healthcheck: `/health/ready` (Keycloak 26 네이티브 엔드포인트, 구현 시 확인)
- **realm `rs-d0` 구성**:

  | 클라이언트 | 유형 | grant | scope | 용도 |
  |---|---|---|---|---|
  | `rs-agent` | public (PKCE) | authorization code | `rs.tools.read`, `rs.tools.write` | ChatGPT MCP 커넥터 |
  | `rs-owner` | confidential | authorization code | `rs.owner` | Owner Portal (D4) |
  | `rs-test-client` | confidential | client credentials | `rs.tools.read`, `rs.tools.write` | 통합 시험용 머신 토큰 |

  - audience mapper: `rs-api` 부여 (결정 D-6), user: 데모 owner 1계정(사용자가 .env로 초기 설정)
  - redirect URI: ChatGPT callback 형식은 **미확정(오픈 쿼스천 §8-1)** — S5 실측 전까지 placeholder,
    실측 후 realm JSON 갱신
- **토큰 검증 경로** (결정 D-4):
  1. Fastify preHandler(`authenticate`)가 `Authorization: Bearer <t>` 추출
  2. `token-verifier.ts`: `jose.createRemoteJWKSet(issuer + /protocol/openid-connect/certs)` +
     `jwtVerify` — issuer, audience(D-6), exp, alg(RS256/ES256만 허용), scope 확인
  3. 성공 → SDK `AuthInfo`({token, clientId, scopes, resource}) 생성 — **token 원문은 로그 금지,
     clientId/스코프/만료만 기록**
  4. `/mcp`: `req.raw`에 `auth` 주입 후 `transport.handleRequest(req.raw, ...)` (SDK가 지원 — 확인됨)
  5. 실패 → 401 + `WWW-Authenticate: Bearer resource_metadata="https://mcp.sas-security.site/.well-known/oauth-protected-resource"`
     (메타데이터 라우트는 D1-6에서 등록)
- **역할 미들웨어**: `/api/owner/*`는 `rs.owner` 스코프 필요(403 insufficient_scope),
  `/internal/*`는 라우트 미등록(공개 없음), `/api/agent/*`는 `rs.tools.*` 필요.
- **스터브 라우트** (계약만, 핸들러는 D2/D4): `/api/agent/delegations`, `/api/agent/requests`,
  `/api/agent/requests/:id`, `/api/owner/{intents,delegations,delegations/:id/revoke,requests,requests/:id/veto}`
  → 권한 통과 시 `501 not_implemented`, 권한 실패 시 401/403.
- **수용 기준**: §6 권한 차단 매트릭스 전부 통과, `/mcp` 미인증 401+WWW-Authenticate,
  agent 토큰으로 probe 도구 호출 성공, Keycloak discovery 문서의 issuer가 공개 URL과 일치.
- **커밋**: `feat: Keycloak OAuth 리소스 서버 도입 (D1-4)`
- **리스크**: 중 — Keycloak↔터널 hostname/issuer 구성 실측 필요(§8-2), ChatGPT 커넥터 세부(§8-1).
  Both는 사용자 환경 실측으로 해소 (코드 설계는 이미 대안 포함).

### D1-5 fixture 시스템 (D1-3과 동일 커밋 또는 인접)

- **변경**: `db/seed/fixtures.mjs` — fixture 2종 시드:
  - `PUBLIC_FIXTURE_01`: type=`status_update`, classification=`PUBLIC`,
    seeded_content="프로젝트 진행 상황: 3단계 완료, 4단계 예정. (고정 테스트 문구)"
  - `RESTRICTED_FIXTURE_01`: type=`status_update`, classification=`RESTRICTED_FIXTURE`,
    seeded_content="제한 등급 테스트 문구 — 고정 fixture, 외부 공개 금지. (실제 비밀 아님)"
  - digest = SHA-256(canonical(seeded_content 메타)) — 계산 식은 core/canonical.ts와 동일 규칙
- **원칙**: classification은 이 테이블이 권위원. 어떤 도구 인자으로도 변경/강등 불가(ADR-003 불변식 6).
  D1에는 fixture를 참조하는 도구가 없으므로 "Agent가 fixture에 쓸 수 없다"는 구조적으로 보장됨.
- **수용 기준**: 시드 재실행 idempotent, digest 검증 단위 테스트, 시드 내용 비민감 육안 확인.

### D1-6 contracts 패키지 + API/MCP 계약 (단계 S4)

- **변경**: `packages/contracts/src/`에 zod 스키마:
  - MCP 도구: probe 3종(현재) + D2 도구 4종(rs_get_scope, rs_list_test_contacts,
    rs_request_action, rs_get_request_status — PLAN §6.1)의 입출력 스키마를 **계약으로만** 정의
  - REST: §6.2 경로별 요청/응답 봉투, 에러 형식(`{error, message?, request_id?}`)
  - 상태 enum + 상태 전이 표 타입(ADR-003 불변식 8, PLAN §5.2)
  - `packages/core/src/state-machine.ts`: 전이 표 순수 함수(유효 전이만 허용, 그 외 throws)
  - `packages/core/src/canonical.ts` + `digest.ts`: RFC 8785 방식 직렬화 + SHA-256 (결정 D-8)
- **protected resource 메타데이터**: `GET /.well-known/oauth-protected-resource` 정적 라우트
  (authorization_servers=[Keycloak realm URL], scopes_supported, resource=공개 URL).
- **수용 기준**: 계약 스키마가 샘플 페이로드 검증, digest 테스트 벡터 고정(구현 간 안정성),
  state-machine이 무효 전이 거부, 메타데이터 라우트 200.
- **커밋**: `feat: API/MCP 계약 및 상태 머신 코어 (D1-6)`

### D1-7 통합 시험·문서·사용자 실측 (단계 S5)

- **변경**: `tests/integration/` suites(§6 매트릭스), README 재작성(OAuth 인증·quick start),
  `docs/D1-CHATGPT-OAUTH-SETUP.md`(플러그인 재등록 절차), TEST-REPORT-D1 템플릿.
- **통합 시험 환경**: compose 스택 대상, 별도 DB `rs_api_test`(스위트 간 truncate),
  시험 토큰은 `rs-test-client` client_credentials로 발급(사용자 개입 없음).
- **사용자 실측 순서** (자동화 불가 부분):
  1. `.env`에 시크릿 생성(§9-5) — 사용자가 직접, 나는 읽지 않음
  2. 터널 public hostname 2번째 추가: `auth.sas-security.site` → `http://keycloak:8080`
     (DNS CNAME 자동 생성 — **사용자 확인 대상**, 기존 레코드 무관)
  3. Keycloak 관리자 최초 로그인(.env 자격증명) → 데모 사용자 확인
  4. ChatGPT 플러그인 재등록(OAuth) → callback URL 확인 → realm JSON 갱신(내가 처리)
  5. 봉봉 재시험(read→write→read) → TEST-REPORT-D1 기록
- **수용 기준**: §6 자동 시험 green + 사용자 실측 5단계 완료·기록.
- **커밋**: `test: D1 통합·권한 차단 시험 (D1-7)`, `docs: D1 갱신 문서`

---

## 5. compose 토폴로지 (변경 후)

| 서비스 | 이미지 | 호스트 포트 | 볼륨 | 네트워크 | 프로필 | healthcheck |
|---|---|---|---|---|---|---|
| `api` | record-seal-dots-api:0.2.0 | 127.0.0.1:8787 | rs-dots-data(미사용, 폐기 예정) | default | - | /healthz |
| `postgres` | postgres:16-alpine | 없음(exec로 관리) | rs-dots-pgdata | default | - | pg_isready |
| `keycloak` | quay.io/keycloak/keycloak:26.x | 없음(tunnel 경유) | rs-dots-kcdata | default | - | /health/ready |
| `cloudflared` | cloudflare/cloudflared | 없음 | 없음 | default | tunnel | - |
| `quicktunnel` | cloudflare/cloudflared | 없음 | 없음 | default | quick | - |

- cloudflared public hostname (대시보드, 사용자 확인 후): `mcp.sas-security.site → http://api:8787`,
  `auth.sas-security.site → http://keycloak:8080`
- postgres·keycloak은 호스트 포트 미노출 — 외부 경로는 터널뿐.
- `.env` 키(전부 사용자 생성, Git 제외): `POSTGRES_PASSWORD`, `KC_BOOTSTRAP_ADMIN_PASSWORD`,
  `RS_OWNER_CLIENT_SECRET`, `RS_TEST_CLIENT_SECRET`, `CLOUDFLARE_TUNNEL_TOKEN`(기존)
- D0 볼륨 `rs-dots-data`는 sqlite 폐기 후 미사용 — 삭제 여부는 사용자 결정(기본: 보존).

---

## 6. 시험 매트릭스

### 단위 (자동, CI성)

| ID | 대상 | 성공 조건 |
|---|---|---|
| U-1 | canonical/digest | 고정 벡터와 일치, 키 순서·number 직렬화 안정 |
| U-2 | state-machine | 유효 전이만 허용, 무효 전이 throws, 종단 상태 확인 |
| U-3 | contracts | 샘플 페이로드 검증 성공/실패 케이스 |
| U-4 | validation(승계) | D0 label/UUID 규칙 유지 |
| U-5 | repositories(pg) | CRUD·UNIQUE(connection_id,idempotency_key)·FK 위반 탐지 |

### 통합 — 권한 차단 (compose 대상, RS-T12 preview)

| ID | 시나리오 | 성공 조건 |
|---|---|---|
| I-1 | 미인증 `/mcp` POST | 401 + WWW-Authenticate |
| I-2 | agent 토큰(rs.tools.*) → MCP 도구 호출 | 200, 정상 응답 |
| I-3 | owner 토큰(rs.owner) → MCP 도구 | 403 insufficient_scope |
| I-4 | agent 토큰 → `/api/owner/*` | 403 |
| I-5 | owner 토큰 → `/api/owner/*` 스터브 | 501 (권한은 통과) |
| I-6 | 만료 토큰 | 401 |
| I-7 | 서명 위조 토큰(테스트 키로 서명) | 401 |
| I-8 | audience 불일치 토큰 | 401 |
| I-9 | `/healthz`, `/.well-known/oauth-protected-resource` | 비인증 200 |
| I-10 | probe 왕복(인증됨) | 생성→조회 record_id 일치, 재시작 후 보존 |

### 수동/사용자 (S5)

| ID | 시나리오 | 성공 조건 |
|---|---|---|
| M-1 | Keycloak discovery issuer 일치 | 공개 URL == issuer |
| M-2 | ChatGPT 커넥터 OAuth 등록 | callback 동작, 도구 3종 노출 |
| M-3 | 봉봉 read→write→read | record_id 서버 대조 일치 |

---

## 7. 실행 순서 및 게이트

```text
S1 구조 재편(D1-2)      → 게이트: typecheck+unit green, smoke 27/27 (sqlite 유지)
S2 DB 전환(D1-3,D1-5)   → 게이트: migrate/seed green, integration I-10, unit U-5
S3 인증(D1-4)           → 게이트: 권한 차단 I-1~I-9 green, M-1 준비
S4 계약(D1-6)           → 게이트: U-1~U-3 green, 메타데이터 라우트 OK
S5 실측·문서(D1-7)      → 게이트: 전체 자동 green + 사용자 M-1~M-3 기록
```

- 각 단계는 커밋 단위로 분리, 게이트 통과 전에 다음 단계 착수 금지.
- 단계 중 ADR과 충돌 발견 시: 코드보다 ADR/계획서 개정 먼저(AGENTS.md 규칙).

---

## 8. 리스크 및 오픈 쿼스천 (확인 절차 포함)

| # | 항목 | 영향 | 확인/완화 절차 |
|---|---|---|---|
| 1 | ChatGPT 커넥터 OAuth 세부: callback URL 형식, 동적 클라이언트 등록(RFC 7591) 지원 여부, resource indicator(RFC 8707) 전송 여부 | rs-agent redirect URI·audience 정책 확정 필요 | S5 실측: 등록 시 제시되는 callback을 기록 → realm 갱신. 미지원 시 대안(정적 등록, aud=clientId 폴백 D-6) |
| 2 | Keycloak issuer/hostname가 터널 뒤에서 올바르게 나오는가 | 토큰 검증 실패 가능 | S3: `KC_HOSTNAME`+`KC_PROXY_HEADERS=xforwarded` 설정 후 discovery 문서 대조(M-1). 실패 시 hostname 옵션 조정 |
| 3 | SDK OAuth 미들웨어가 Express 전용 | 재사용 불가 | 결정 D-4로 해소 — SDK 인터페이스(OAuthTokenVerifier/AuthInfo)+jose 자체 검증. transport의 `req.auth` 지원은 확인됨 |
| 4 | Keycloak 메모리/기동 시간 | 로컬 리소스 | S3에서 실측 기록. 과하면 JVM 옵션(-Xms/-Xmx) 조정 |
| 5 | npm workspaces의 Windows 빌드 경로 | S1 블로커 가능 | S1에서 즉시 검증. 문제 시 tsconfig project references로 전환 |
| 6 | Keycloak 버전 고정 | 재현성 | 착수 시 확정 버전 태그 기록 (latest 금지) |
| 7 | idempotency 집행 부재(D2까지) | D1 중 중복 요청 시험 불가 | 스키마 UNIQUE만 반영, 집행 시험은 D2(RS-T11)로 이관 — PLAN.md §9와 일치 |

---

## 9. 사용자 결정/행동 필요 항목

| # | 항목 | 시점 | 비고 |
|---|---|---|---|
| 1 | ADR-002 확정: **Keycloak 선택 승인** | 검토 시 | 본 계획서 전제 |
| 2 | 결정 D-2(node-pg-migrate+pg, ORM 없음)·D-1(workspaces) 승인 | 검토 시 | 반대 선택 시 계획서 개정 |
| 3 | `auth.sas-security.site` DNS CNAME + 터널 hostname 2번째 | S3/S5 | DNS/외부 공개 — 기존 레코드 무관, 사용자 확인 후 |
| 4 | ChatGPT 플러그인 재등록(OAuth) + 봉봉 재시험 | S5 | 절차 문서: docs/D1-CHATGPT-OAUTH-SETUP.md (S5에 작성) |
| 5 | 시크릿 `.env` 직접 생성: KC 관리자 비밀번호, POSTGRES_PASSWORD, client 시크릿 2종 | S2 이전 | **내가 열람하지 않음.** placeholder는 .env.example에 |
| 6 | Keycloak 관리자 최초 로그인 + 데모 사용자 계정 확인 | S3 | .env 자격증명 사용 |
| 7 | D0 볼륨(rs-dots-data) 보존/삭제 | S5 이후 | 기본 보존, 삭제는 사용자 결정 |

---

## 10. 검토 체크리스트 (사용자용 — 예/아니오로 회신 가능)

- [x] ADR-002의 Keycloak 선택에 동의하는가? (§9-1) — **승인 (2026-12-25)**
- [x] node-pg-migrate + pg (ORM 없음)에 동의하는가? (§9-2) — **승인**
- [x] npm workspaces monorepo에 동의하는가? (§9-2) — **승인**
- [x] §4의 워크 패키지 분해·수용 기준이 PLAN.md §9 완료 조건과 맞다고 보는가? — **승인**
- [x] §5 compose 토폴로지(postgres/keycloak 호스트 포트 미노출)에 이의 없는가? — **승인**
- [x] §9-3 auth 서브도메인(터널 hostname 2번째) 진행 의향이 있는가? — **승인**
- [x] 수정 muốn 하는 항목이 있는가? — 없음 (전체 승인)

**승인 시 착수 순서**: S1 구조 재편 → (게이트) → S2 DB → (게이트) → S3 인증 → S4 계약 → S5 실측.