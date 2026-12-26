# RS-D4 세부 계획서 v1.0

- 상태: **작성 완료 — 사용자 승인 대기** (§9 결정 항목 1~5 승인 후 S1 착수)
- 작성: OpenCode (2026-12-26)
- 상위 문서: PLAN.md §2.2(경로 B)·§6.1~6.2(인터페이스)·§7(Portal)·§8(UI/시험)·§9(RS-D4)·§12(운영 원칙),
  docs/ADR-002-AUTH.md, docs/ADR-003-ENFORCEMENT.md
- 하위 문서: TASKS.md (D4 세부 작업), PROGRESS.md
- 검토 방법: §9 "사용자 결정 항목"과 §10 "검토 체크리스트" 중점 확인
- RS-D4 게이트 (PLAN §9): **"브라우저 E2E 및 도구 시험"**

---

## 1. 목표 및 완료 조건

### 목표

상용 Agent(ChatGPT/봉봉)와 **독립된 사용자 제어 지점**을 제공한다 (PLAN §7, H6):

1. **Owner Portal** 3 화면 — Delegations(등록/철회), Pending Actions(veto),
   Audit/SMTP Delivery(증거 열람·다운로드). D5의 veto 실증(PLAN §10.4)이
   이 Portal 위임.
2. **Agent Web Portal 최소 화면** (경로 B 대체 접점) — scope 조회, 요청 생성,
   상태 조회. 기존 `/api/agent/*` 재사용(백엔드 신규 0).
3. **Owner 읽기 API 보완** — 위임 목록/요청 상세/receipt 다운로드 (PLAN §6.2
   확장, §7 화면 3 "증거 다운로드" 충족).
4. **MCP 도구 완성 확인** — D2에서 7/7 등록 완료. D4는 완성도 점검
   (tools/list 계약, annotation, 도구 설명 문구 — PLAN §6.1 "Gmail SMTP
   테스트 발송…단일 허용 수신처·고정 fixture" 문구 정합) + 기존 시험 재실행.
5. **이원화 격리 보강** — D2 이관 메모("두 principal 간 격리는 rs-test-client
   단일 서비스 계정으로 재현 불가 → D4에서 보강") 이행: 제2 principal 통합시험.

### 완료 조건 (게이트 매핑)

1. **브라우저 E2E**: Owner Portal 로그인 → 위임 등록 → (Agent 요청 접수 후)
   Pending Actions에서 veto → Audit 상세에서 상태/감사 체인/delivery/receipt
   확인. Agent Portal 로그인 → scope → 요청 생성 → 상태 조회. 스크린샷과
   단계별 결과를 docs/TEST-REPORT-D4.md에 기록 (수동 E2E — 결정 4).
2. **도구 시험**: MCP tools/list 7/7 + annotation + 도구 설명 문구 점검
   (기존 smoke/mcp-tools 시험 재실행 green).
3. **권한 격리 재확인**: Agent 토큰 → Owner API 403 (I-3 유지), Owner 토큰 →
   /mcp·Agent API 403, 신규 엔드포인트 동일 규칙. 제2 principal 통합시험
   (결정 5 승인 시): A의 위임/요청/연결이 B에서 404.
4. 자동 시험 green: typecheck 0, 단위(신규 contracts), 통합(신규
   owner-portal.test.mjs + 이원화), smoke 재실행(정적 호스팅 회귀 포함).
5. docs/TEST-REPORT-D4.md 작성 (로컬 판정 — dots/실발송 시연은 D5).

### 명시적 비목표 (D5/D6 이후)

- 실제 Gmail SMTP 실발송·수신 메일함 대조(RS-T21) → D5 (PLAN §6.3 승인 절차)
- 봉봉을 통한 L2/L3 시연(T-B/T-C/T-D) → D5
- Playwright 자동화 E2E → 결정 4에서 수동 선택 시 D6+ 이관 (PLAN §8 제안
  대비 편차 기록)
- 블록체인, 다중 인스턴스 HA, Principal role의미화(D2 메모 — role 열은
  스코프 가드가 대체, Portal에서도 권한 판단에 미사용)

---

## 2. 기술 설계 결정 (요약)

| # | 결정 | 선택 | 근거 | 대안(거부) |
|---|---|---|---|---|
| D-1 | Portal 스택 | **React + Vite (PLAN §8 제안) — 단일 워크스페이스 `apps/portal`** (owner/agent 라우트 그룹, 공유 유틸). 빌드 산출물을 api가 same-origin 정적 호스팅 | PLAN §8 "React + Vite, 간단한 Portal" 준수. 단일 컨테이너·단일 hostname(CORS 0, 터널 hostname 추가 0) | 2개 앱(owner/agent 별도 — 툴링 중복), vanilla JS(PLAN 편차 기록 필요), 별도 nginx 컨테이너(인프라·CORS 추가) |
| D-2 | 정적 호스팅 | api에 `@fastify/static` — **`/portal` 접미사** + SPA fallback. Dockerfile에 portal 빌드 스테이지 추가, runtime 이미지에 dist 포함 | 기존 라우트(/api, /mcp, /.well-known, /healthz)와 경로 충돌 0. compose 무변경 | 루트 호스팅(기존 라우트 섀도 위험), 별도 컨테이너(D-1과 중복 인프라) |
| D-3 | Owner 로그인 | **rs-owner: confidential → public + PKCE S256 + webOrigins `+`** 전환 (bootstrap.mjs). ADR-002 보강 기록 | 브라우저 SPA는 client_secret 보관 불가(OAuth 2.1 public client). **실측 근거(2026-12-26)**: 현 confidential 구성에서 token endpoint CORS `Access-Control-Allow-Origin: null` — 브라우저 직접 교환 불가. Keycloak은 public client + Web Origins일 때만 token endpoint CORS 허용(공식 문서/포럼). 서버 측 rs.owner 스코프 강제는 불변(I-3) | BFF(token exchange api 프록시 — public client인데 secret 재도입, PoC 과잉), rs-agent 재사용(용도 혼재 — PLAN §7 "인증/라우트 분리") |
| D-4 | 인증 발견 | Portal은 공개 메타데이터 `/.well-known/oauth-protected-resource`의 `authorization_servers[0]`에서 issuer 발견 → OIDC discovery → authorize/token. **설정 0** (same-origin 상대 경로) | RS_PUBLIC_BASE_URL 단일 원천 유지, 로컬/공개 URL 자동 일치 | 하드코딩(환경별 분기 버그 위험) |
| D-5 | Owner 읽기 API | 신규 3종: `GET /api/owner/delegations`(철회 포함 + intent 설명·connection 조인), `GET /api/owner/requests/:id`(상세: action_hash/fixture/감사 체인/delivery/receipt 요약), `GET /api/owner/requests/:id/receipt`(원본 JSON — witness-verify CLI 대조용, D5 RS-T15/T21 지원). contracts 동기화 | PLAN §6.2 표에 없으나 §7 화면 1~3 필수 데이터. 기존 GET /api/owner/requests(요약)는 유지 | 화면에서 N+1 조회(복잡도), receipt 미포함(증거 다운로드 요건 미충족) |
| D-6 | Agent Portal | **최소 구현**: rs-agent-web(public+PKCE, `/portal/agent/callback`) 신규 클라이언트 + 콘솔 수동 테스트 사용자(S5 rs-owner-demo 패턴 — .env 신규 비밀 0). 화면: scope/요청 생성/상태 조회 — 기존 `/api/agent/*` 재사용 | PLAN §7 "Agent 전용 화면은 scope와 요청 생성/상태 조회만". 경로 B 폴백 + D4 게이트 "Owner 및 Agent Portal" 준수 | D5+ 이관(경로 A 검증 완료이나 PLAN §9 D4 범위에서 제외 — 결정 3) |
| D-7 | E2E 방식 | **수동 체크리스트 + 스크린샷** (TEST-REPORT-D4) — OpenCode는 HTTP/CLI 수준 검증, 브라우저 단계는 사용자 | PLAN §8 Playwright는 "제안". 브라우저 다운로드(~수백MB)·Windows 환경 변수 — 저장소 의존성 최소화 선례(node:sqlite·node:test·no-ORM)와 정합. 편차는 이 문서에 기록 | Playwright 자동화(의존성·유지보수 — 결정 4) |
| D-8 | 토큰 저장 | **메모리만** (새로고침 시 재로그인). localStorage/sessionStorage 미사용 | 토큰 지속 노출면 최소화(XSS 시 탈취 내성). PoC UX 손실은 감수 가능 | sessionStorage(편의 vs 노출면 — 거부) |
| D-9 | 세션/CSRF | Bearer 헤더 인증(쿠키 없음) → **CSRF 공격면 부재**를 문서화 (PLAN §6.2 "CSRF 보호" 충족 방식). Keycloak SSO 세션은 /portal/owner·/portal/agent 간 공유됨을 기록 — 통제는 IdP 세션 분리가 아닌 **서버 측 스코프 강제**(I-3) | 쿠키 기반 인증이 아니므로 CSRF 토큰 불필요. "봉봉이 Owner veto를 맡지 않는다"는 서버 승인 경계로 보장 | 세션 쿠키+CSRF 토큰(Bearer와 이중 구조 — 불필요) |

---

## 3. 범위 경계 (D4 ↔ D5/D6)

| 기능 | D4 | D5/D6 |
|---|---|---|
| Owner Portal 3 화면 + 로그인 | ✅ | — |
| Agent Portal 최소 화면 (경로 B) | ✅ | — |
| Owner 읽기 API 3종 + contracts | ✅ | — |
| receipt 다운로드 + witness-verify 대조 | ✅ (엔드포인트) | D5에서 실대조(RS-T15/T21) |
| MCP 도구 문구 정합 + 완성도 점검 | ✅ | — |
| 이원화 격리 통합시험 | ✅ (결정 5 승인 시) | — |
| 수동 브라우저 E2E (스크린샷) | ✅ | — |
| Gmail 실발송·메일함 대조 | — | ✅ D5 |
| dots 시연 (T-B/T-C/T-D) | — | ✅ D5 |
| Playwright 자동화 | — | 결정 4 수동 선택 시 D6+ 재검토 |
| principal role 의미화 | — | 후속 (스코프 가드로 대체 중) |

---

## 4. 상세 설계

### 4.1 contracts 확장 (packages/contracts)

```
OwnerDelegationSummarySchema — delegation_id, intent_id, intent_description,
  connection_id, actions[], allowed_recipients[], valid_until, max_actions,
  revoked, created_at
GET_OWNER_DELEGATIONS_RESPONSE — { delegations: [...] }
OwnerAuditEventSummarySchema — event_type, actor, at, details(nullable), prev_digest
OwnerDeliverySummarySchema — message_id, result, transport_mode,
  error_category(nullable), attempted_at, confirmed_at(nullable)
OwnerReceiptSummarySchema — witness_id, action_hash, signed_at (signature 미포함)
GET_OWNER_REQUEST_DETAIL_RESPONSE — request_id, action_type, target, fixture_id
  (+fixture classification), level, status, policy_version, action_hash,
  input_hash, created_at, expires_at, review_until, executed_at(nullable),
  audit_events[], delivery(nullable), receipt(nullable)
GET_OWNER_RECEIPT_RESPONSE — receipts 행 원본 (request_id, witness_id,
  action_hash, signed_at, signature) — witness-verify CLI 입력 호환
```

기존 RequestSummarySchema(목록용)는 유지 — 상세는 별도 스키마.

### 4.2 Owner 읽기 API (apps/api)

- `repositories.ts` 추가:
  - `DelegationRepo.listByPrincipal(principalId)` — intents 조인
    (설명·principal 스코핑), 철회/만료 포함, created_at 내림차순.
  - `RequestRepo.findDetailById(requestId, principalId)` — requests 행
    (principal 스코핑, 밖이면 null→404) + fixtures 조인(classification)
    + audit_events(listForRequest 재사용) + smtp_deliveries + receipts
    조인 (LEFT JOIN 3건 또는 별도 쿼리 3건 — 결정론적 단일 흐름, 성능 요건 낮음).
  - `RequestRepo.findReceipt(requestId, principalId)` — receipt 원본 행.
- `routes/owner.ts` 추가 3엔드포인트 (모두 `authOwner` preHandler — 기존
  규칙: Agent 토큰 403, 스코핑 실패 404 존재 비노출):
  - `GET /api/owner/delegations`
  - `GET /api/owner/requests/:id`
  - `GET /api/owner/requests/:id/receipt` — receipt 없으면 404 (not_found)
- MCP 도구 문구: `rs_request_action` description에 "Gmail SMTP 테스트
  발송" 명시 (PLAN §6.1 요건 문구 확인 결과 현행에 누락 — 보강).

### 4.3 Keycloak bootstrap 변경 (db/keycloak/bootstrap.mjs)

멱등 upsert 확장 (기존 패턴 재사용):

1. **rs-owner**: `publicClient: true` + `attributes: {"pkce.code.challenge.method": "S256", "post.logout.redirect.uris": "+"}` +
   `webOrigins: ["+"]` + `redirectUris: ["https://mcp.sas-security.site/portal/owner/callback", "http://127.0.0.1:8787/portal/owner/callback"]`.
   secret 미적용(public) — `.env`의 RS_OWNER_CLIENT_SECRET은 호환을 위해
   유지(미사용), D6 cleanup에서 제거 검토.
2. **rs-agent-web** (신규): public + PKCE S256, webOrigins `+`,
   redirectUris `/portal/agent/callback` 2종, default 스코프는 realm default
  (rs.tools.* — S5 fix가 전 클라이언트 적용)에 의존.
3. **rs-second-client** (신규, 결정 5 승인 시): service account
   (client_credentials), default 스코프 없음 + 허용 목록에 rs.tools.*/rs.owner
   (rs-test-client 패턴), `.env` 시크릿 `RS_SECOND_CLIENT_SECRET` 추가
   (사용자 직접 생성 — compose `:?` 가드 + kc-bootstrap env 배선).
4. 검증: 전환 후 rs-owner로 client_credentials 시도 → 거부 확인(public),
   webOrigins `+`의 token endpoint CORS ACAO 헤더 실측 (S2 게이트 — §7 R-1).

### 4.4 Portal 앱 (apps/portal — 신규 워크스페이스)

- 의존성 최소화: `react`, `react-dom`, `vite`, `typescript` (+ dev:
  @types/react, @types/react-dom, @vitejs/plugin-react). **라우터 라이브러리
  없음** — 경로 기반 뷰 선택(/portal/owner, /portal/agent, callback 처리).
- 인증 흐름 (D-3/D-4):
  1. `/.well-known/oauth-protected-resource` (same-origin) → issuer 발견
  2. `{issuer}/.well-known/openid-configuration` → authorize/token endpoint
  3. 로그인: authorize URL 생성 (client_id, redirect_uri, scope, state,
     **code_verifier — WebCrypto `crypto.subtle.digest('SHA-256')`로 S256**)
     → top-level redirect
  4. callback: `code`+`state` 검증 → token endpoint **POST (CORS — webOrigins
     `+`로 허용)** → access_token 메모리 저장 (D-8)
  5. 이후 API 호출: `Authorization: Bearer` (same-origin `/api/*`)
- 화면 구성 (PLAN §7):
  - **Owner**: ① Delegations — 목록(범위/유효기간/철회 버튼) + 등록 폼
    (intent 설명 → connection 선택 → actions/수신처/valid_until_minutes/
    max_actions — 기존 POST /api/owner/intents + /api/owner/delegations).
    ② Pending Actions — WAITING_ACK/REVIEW_WINDOW/READY 요청 카드
    (스냅샷: 행위/수신처/fixture/등급/review_until 카운트다운/ACK 여부) +
    **Veto 버튼**(reason 선택 입력 — POST /api/owner/requests/:id/veto,
    409 veto_too_late는 문구 그대로 표시). 빈 화면 처리.
    ③ Audit — 요청 목록(기존 GET /api/owner/requests) → 상세
    (GET /api/owner/requests/:id: 상태/등급/action_hash/감사 체인
    (event·actor·시각·prev_digest)/delivery(message_id·result·transport_mode)/
    receipt 요약) + **receipt 다운로드** (receipt 엔드포인트 JSON).
  - **Agent**: scope(위임 목록) + 요청 생성 폼(action_type/recipient/fixture/
    idempotency_key — fixtures 목록은 rs_list_test_contacts 동등 정보를
    위임 카드에서 표시) + 상태 조회(request_id 입력). **fixture만 표시**
    (PLAN §7 — 실제 사용자 데이터 없음).
- 보안: React 기본 이스캐프 (+ `dangerouslySetInnerHTML` 사용 금지), 토큰을
  URL/localStorage에 남기지 않음, 에러 화면에 내부 상세 미표시
  (에러 봉투 계약 준수). CSP 헤더는 PoC 범위에서 선택 사항(§7 R-4).
- 로컬 개발: `npm run dev -w @rs-dots/portal` (vite — /api·/portal 프록시는
  생략하고 **빌드 산출물을 api 정적 호스팅으로 시험** — 로그인 자체는
  tunnel 기동 필요(§7 R-5)).

### 4.5 api 정적 호스팅 + Dockerfile

- `apps/api`: `@fastify/static` 의존성 추가. `server.ts`에 등록 —
  root: portal dist 경로(env `PORTAL_DIST_DIR`, 기본 `./portal-dist`),
  prefix `/portal`, SPA fallback(`/portal/*` 비정적 경로 → index.html).
  기존 라우트 우선(정적 등록은 catch-all이 아님 — 회귀 smoke로 확인).
- `Dockerfile`: portal 빌드 스테이지 추가 (node:26-bookworm-slim,
  `npm ci` + `npm run build -w @rs-dots/portal`) → runtime stages에
  `apps/portal/dist` → `/app/portal-dist` 복사. api 이미지만 변경
  (witness 이미지는 무관).
- `compose.yaml`: **무변경** (env 미추가 — PORTAL_DIST_DIR는 기본값 사용).
- 루트 `package.json` build 오케스트레이션: portal은 Docker 빌드에서 처리
  (로컬 `npm run build`에는 포함 — 확인 후 결정, S2에서).

### 4.6 이원화 격리 통합시험 (결정 5 승인 시)

- `tests/integration/isolation.test.mjs` (신규): rs-second-client 토큰
  (principal B)로 principal A(기존 시험 데이터)의 리소스 접근 → 전부 404:
  - GET /api/owner/delegations — B의 빈 목록 (A 위임 미노출)
  - POST /api/owner/delegations — A의 connection_id → 404
  - GET /api/owner/requests/:id — A의 request → 404
  - POST /api/owner/requests/:id/veto — A의 request → 404
  - MCP rs_get_request_status — A의 request → not_found (기존 mcp-tools
    시험과 중복이면 생략)
- D2 한계 메모("SQL 스코핑+랜덤 UUID 404로 검증") 해소 — 실 second principal.

### 4.7 compose/env 변화

| 항목 | 변화 |
|---|---|
| compose.yaml | 없음 (결정 5 승인 시 rs-second-client 시크릿 env 1줄 + kc-bootstrap 배선) |
| .env | 결정 5 승인 시 `RS_SECOND_CLIENT_SECRET` 추가 (사용자 직접 생성) |
| .env.example | 위 시크릿 placeholder 추가 |

---

## 5. 단계 분할 (각 단계 끝: 게이트 통과 → 커밋)

| 단계 | 내용 | 게이트 |
|---|---|---|
| S1 | contracts 확장(4.1) + Owner 읽기 API 3종(4.2) + 도구 문구 보강 + 통합시험(owner-portal.test.mjs) | typecheck 0, 단위(신규), 통합 신규+기존 전체 green |
| S2 | Keycloak rs-owner 전환(4.3-1) + portal 워크스페이스(4.4 owner 화면) + 정적 호스팅(4.5) + Docker 빌드 | 컨테이너 healthy, /portal 200, 기존 라우트 회귀(smoke), **ACAO 헤더 실측**, 사용자 1차 로그인 확인 |
| S3 | rs-agent-web + agent 화면(4.4) + (결정 5 승인 시) rs-second-client + isolation.test.mjs(4.6) | 통합 green (이원화 포함), agent 토큰→owner API 403 재확인 |
| S4 | 전체 게이트 재실행 + 수동 E2E 체크리스트(사용자, §6) + TEST-REPORT-D4 + TASKS/PROGRESS 갱신 | typecheck 0, 단위/통합/smoke 전체 green, E2E 기록, **RS-D4 판정** |

---

## 6. 시험 계획 (게이트 매핑)

### 단위 (contracts)

- 신규 스키마 shape 검증 (OwnerDelegationSummary, RequestDetail, Delivery/
  Receipt 요약) — DENIED 행(level null) 호환, nullable 필드.

### 통합 (신규 owner-portal.test.mjs — rs-test-clientowner 토큰)

1. GET /api/owner/delegations — 위임 등록 후 목록(설명 조인), 철회 후
   revoked=true 포함, 스코핑(타인 위임 미노출)
2. GET /api/owner/requests/:id — L1 요청 상세: action_hash가 DB 값과 일치,
   fixture classification 조인, 감사 이벤트 순서(created_at/prev_digest)
3. L2 실행 후 상세 — delivery(message_id/result/transport_mode=TEST_DOUBLE)
4. L3 ACK 후 상세 — receipt 요약(witness_id/signed_at) + receipt 다운로드
   JSON 필수 필드 (witness-verify CLI 입력 호환)
5. 스코핑 404 매트릭스 — 랜덤 UUID, 타인 리소스(단일 계정으로 재현 불가분은
   SQL 주입 보조 — D2 하네스 패턴)
6. 권한 — agent 토큰(rs.tools.*) → 신규 3엔드포인트 403 (I-3 확장)
7. receipt 없음 → 404

### 이원화 (isolation.test.mjs — 결정 5 승인 시, §4.6)

### 수동 브라우저 E2E 체크리스트 (TEST-REPORT-D4 기록, 사용자 실행)

- [ ] Owner: 로그인(Keycloak rs-owner-demo) → Delegations 화면
- [ ] Owner: 위임 등록(intent→connection→범위) → 목록 반영
- [ ] Agent(dots/ChatGPT 또는 Agent Portal): rs_request_action L3 등록
- [ ] Owner: Pending Actions — review_until 카운트다운 + veto → VETOED
      (서버 로그 veto_committed 대조, 발송권 0건)
- [ ] Owner: Audit 상세 — 감사 체인, delivery, receipt 확인 + 다운로드 →
      `node tools/witness-verify.mjs` CLI 대조
- [ ] Agent Portal: 로그인 → scope → 요청 생성(L1) → 상태 조회
- [ ] 격리: Agent Portal 세션으로 Owner API 직접 호출 시나리오 → 403
      (또는 Owner 화면 미접근 — SSO 공유 문서화, 서버 403이 통제)
- [ ] 스크린샷 5장 이상 + 단계별 결과 표

### MCP 도구 시험 (게이트 "도구 시험")

- 기존 smoke(tools/list 7종+annotation) + mcp-tools.test.mjs 10건 재실행.
- rs_request_action description에 "Gmail SMTP" 문구 포함 확인 (신규 단위
  1건 또는 smoke check 추가).

---

## 7. 리스크 및 대응

| # | 리스크 | 대응 |
|---|---|---|
| R-1 | webOrigins `+`의 token endpoint CORS 실제 동작 미검증 (문서/포럼 근거만) | S2 게이트에 **ACAO 헤더 실측** 명시 — 실패 시 BFF 대안(api가 code exchange 프록시, public client라 secret 불필요)으로 즉시 전환 (계획서 내 폴백) |
| R-2 | rs-owner public 전환이 기존 시험에 영향 | I-3는 rs-test-client 기반 — 무영향. rs-owner secret을 쓰던 코드 없음(확인됨). 전환 후 client_credentials 거부 시험 추가 |
| R-3 | 정적 호스팅이 기존 라우트 섀도 | prefix `/portal` 격리 + smoke 회귀(기존 51 checks) + 신규 check(/portal 200, /api 404 unchanged) |
| R-4 | XSS/토큰 노출면 | D-8 메모리 저장, React 이스캐프, innerHTML 금지. CSP는 PoC 후속(D6 보안 정리) — 한계로 TEST-REPORT 기록 |
| R-5 | Portal 로그인은 tunnel 기동 필요 (browser가 auth.sas-security.site 도달) | E2E는 시험 시간대에만 터널 기동 (노출 최소화 원칙 — ADR-002). 로컬 http://127.0.0.1:8787 redirect URI도 등록(터널 없이 정적 호스팅만 확인할 때 유용) |
| R-6 | Keycloak SSO 세션 공유 — Agent 브라우저가 Owner 화면에 자동 로그인 가능 | 서버 측 스코프 강제가 통제(I-3/이원화 시험). PLAN §7 취지(봉봉이 veto를 맡지 않는다)는 승인 경로 분리로 보장 — 문서화 |
| R-7 | Docker ARM 빌드 시간 증가 (portal stage) | 빌드 레이어 캐싱(매니페스트 우선 복사 패턴 유지) — 수 분 증가 수용 |

---

## 8. PLAN.md 역참조

| PLAN | 반영 |
|---|---|
| §2.2 경로 B | Agent Web Portal 최소 화면 (D-6) — 봉봉 브라우저 폴백 접점 |
| §6.1 | 도구 설명 문구 보강("Gmail SMTP 테스트 발송") — 4.2 |
| §6.2 | Owner API는 Agent 토큰 거부(유지), "별도 사용자 로그인·role·CSRF" → Bearer 방식 CSRF 불필요 문서화 (D-9). 읽기 엔드포인트 3종은 §6.2 표 확장으로 기록 |
| §7 | 화면 3종 + Agent 전용 화면 + "fixture만 표시" + "증거 다운로드"(receipt) |
| §8 | React + Vite 준수(D-1). Playwright 제안 → 수동 E2E 편차 기록(D-7, 결정 4) |
| §9 | RS-D4 게이트 "브라우저 E2E 및 도구 시험" → §6 매핑 |
| §12 | 공개 경로는 Portal이 필요한 경로만 — 신규 hostname 0, 터널은 시험 시간대만 (R-5) |

---

## 9. 사용자 결정 항목 (승인 대기)

| # | 항목 | 선택지 | 권장 |
|---|---|---|---|
| 1 | Portal 스택/호스팅 | (a) React+Vite 단일 앱 `apps/portal` + api same-origin 정적 호스팅(`/portal`) (b) vanilla 최소 (c) 별도 컨테이너+hostname | **(a)** — PLAN §8 준수, CORS/인프라 0 |
| 2 | rs-owner 전환 | (a) public+PKCE S256+webOrigins `+` (b) BFF 프록시 유지 | **(a)** — 실측 근거 §2 D-3, R-1 폴백은 (b) |
| 3 | Agent Portal | (a) D4 최소 구현(rs-agent-web+콘솔 사용자) (b) D5+ 이관(경로 A 검증 완료) | **(a)** — PLAN §9 D4 범위, 백엔드 재사용이라 공백 적음 |
| 4 | E2E 방식 | (a) 수동 체크리스트+스크린샷 (b) Playwright 자동화 | **(a)** — 의존성 최소화 선례, PLAN §8 편차 기록 |
| 5 | 이원화 격리 | (a) rs-second-client(service account)+.env 시크릿 1종 추가 (b) D5 수동 2사용자로 이관 | **(a)** — D2 이관 메모 약속의 결정론적 이행 |

## 10. 검토 체크리스트

- [ ] §9 결정 5건 확인 — 수정 의견 있으면 반영 후 재승인
- [ ] §4.3 rs-owner public 전환 — ADR-002 보강 기록 수반 (S2에서 처리)
- [ ] §4.5 Dockerfile 변경 (portal 빌드 스테이지) — 이미지 크기 증가 수용
- [ ] §6 수동 E2E 체크리스트 — 사용자가 브라우저 시험 실행 (S4)
- [ ] 결정 5 선택 시 `.env`에 RS_SECOND_CLIENT_SECRET 추가 (사용자 직접 생성)
- [ ] 비목표(§1) — 실발송/dots 시연은 D5 범위임 재확인

## 부록 A. D3 이관 메모 처리

- D2 이관("두 principal 간 격리는 rs-test-client 단일 서비스 계정으로 재현
  불가 — 이원화는 D4(rs-owner 서비스 계정 활성화)에서 보강"): **결정 5
  (rs-second-client)로 이행**. 원안의 "rs-owner 서비스 계정 활성화"는 결정 2
  (rs-owner public 전환)와 상충 — Portal 로그인은 standard flow이므로
  rs-owner를 service account로 쓸 수 없다. 제2 서비스 계정(client_credentials)
  방식이 동일 목적(이원 principal)을 더 간결하게 충족 — 편차로 기록.
- D3 이관(실발송 D5, dots 시연 D5, witness-down 수동): 유지 — D4 범위 외.