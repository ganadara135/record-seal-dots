# RS-D3 세부 계획서 v1.0

- 상태: **작성 완료 — 사용자 승인 대기** (§9 결정 항목 1~5 승인 후 S1 착수)
- 작성: OpenCode (2026-12-26)
- 상위 문서: PLAN.md §4.3(L3 실행)·§4.4(거부/철회/오류)·§5(스키마/상태)·§6.2~6.3(인터페이스/집행 경계)·§9(RS-D3)·§12(운영 원칙),
  docs/ADR-002-AUTH.md, docs/ADR-003-ENFORCEMENT.md
- 하위 문서: TASKS.md (D3 세부 작업), PROGRESS.md
- 검토 방법: §9 "사용자 결정 항목"과 §10 "검토 체크리스트" 중점 확인
- RS-D3 게이트 (PLAN §9): **"로컬 가짜 SMTP 시험, 자격증명 설정 확인, 실행/차단/경쟁조건 통합시험"**

---

## 1. 목표 및 완료 조건

### 목표

D2가 접수(READY/WAITING_ACK)까지만 만든 요청을 **실행까지** 데려간다:
Witness 독립 서명 ACK → 검토시간(review window) → veto/철회 → 발송권 원자적
선점 → SMTP Executor(로컬 테스트 Double) → 발송 이력(smtp_deliveries) →
독립 증거 대조. 전 과정이 결정론적 서버 코드이며, AI 개입 통로는 없다.

### 완료 조건 (게이트 매핑)

1. **로컬 가짜 SMTP 시험**: TEST_DOUBLE transport로 L2/L3 요청이
   READY/REVIEW_WINDOW경과 → SENDING → EXECUTED까지 진행되고,
   smtp_deliveries에 Message-ID·접수 결과·transport_mode가 기록되며,
   거부(veto/철회/만료) 요청은 발송권·SMTP 호출이 0건이다 (RS-T04/T05/T06/T08)
2. **자격증명 설정 확인**: GMAIL_SMTP 모드에서 RS_SMTP_ENABLED=false(기본)
   또는 자격증명 없으면 발송이 차단되고 오류가 성공으로 표시되지 않는다.
   평문 fallback 금지 (RS-T18)
3. **실행/차단/경쟁조건 통합시험**: veto(검토시간 중)·철회(대기 중)·Witness
   장애(ACK 없음→EXPIRED)·stuck SENDING 회수(DELIVERY_UNKNOWN)·중복 worker
   선점 배타·멱등 (RS-T09/T13/T14/T19), 독립 증거 대조 CLI (RS-T15)
4. receipt 서명(Ed25519, 도메인 분리+instance ID)이 api에서 검증되고
   receipts에 보관되며, 위조/변조 서명은 실행을 차단한다
5. 자동 시험 green: typecheck 0, 단위(신규), 통합(신규, fast-forward 기법 포함),
   smoke(실행 경로 확장), L3 실측 60초 1회(RS_TEST_SLOW)
6. docs/TEST-REPORT-D3.md 작성 (로컬 판정 — 실발송은 D5)

### 명시적 비목표 (D4 이후)

- Owner/Agent Portal UI(브라우저 세션·CSRF) → D4
- 두 principal 간 Portal 격리 실증(rs-owner 서비스 계정) → D4
- 실제 Gmail SMTP 실발송·수신 메일함 대조(RS-T21) → D5 (승인 절차 별도, PLAN §6.3/§12)
- 봉봉을 통한 L2/L3 시연(T-B/T-C/T-D) → D5

---

## 2. 기술 설계 결정 (요약)

| # | 결정 | 선택 | 근거 | 대안(거부) |
|---|---|---|---|---|
| D-1 | Witness 배치 | **별도 컨테이너** `witness`(같은 compose, 독립 볼륨 `witness-data`, 포트 8090 내부 전용) | PLAN §12 "Witness 개인 키는 Core/Agent/OpenCode로 전달하지 않으며 별도 저장소" — 키는 컨테이너가 기동 시 Ed25519 쌍 자체 생성·볼륨 보관, 저장소·OpenCode는 공개키만 받음. §5.2 "별도 인증 키와 독립 기록 보관소" | api 내장 모듈(독립성 상실 — PLAN 위반), 외부 호스트(PoC 과잉) |
| D-2 | Witness 내부 인증 | 공유 bearer 시크릿 `WITNESS_INTERNAL_SECRET`(.env, 양쪽 컨테이너 env) + 내부 네트워크 전용(터널 미노출) | §6.2 "내부 네트워크 또는 별도 상호 인증", §12 "내부 Executor·관리 인터페이스 미공개" | mTLS(PoC 과잉), 미인증(위조 ACK 허용 — 거부) |
| D-3 | 서명 스키마 | Ed25519(node:crypto 내장 — 의존성 0). 서명 대상 = canonicalJson({domain:"rs-witness-ack-v1", witness_id, request_id, action_hash, signed_at}) | ADR-003 불변식 5 "서명에는 용도 구분 도메인과 instance ID 포함". JCS는 core 재사용 | RSA/ECDSA(의존성·복잡도), 도메인 미포함(불변식 위반) |
| D-4 | Worker 형태 | **api 프로세스 내 주기 루프**(기본 1s, env 조정) — ACK 펌프 → 검토만료 → 철회/만료 sweep → 선점+전송 → stuck 회수 순서. Executor는 HTTP 미노출 | §5.2 "DB 커밋 이후 Worker만 해당 발송권의 SMTP 전송을 한 번 시도". 단일 인스턴스 가정(D1 세션과 동일 원칙) | 별도 worker 컨테이너(리소스·복잡도 — 선점 배타로 안전성 충분, 필요 시 D6 이동) |
| D-5 | 검토시간 | `RS_REVIEW_WINDOW_SECONDS` env (기본 **60** — PLAN §4.3 시험값). review_until = min(ACK검증시각+window, 요청 expires_at) | PLAN "ACK가 검증된 시각에 review_until = 현재 서버 시각 + 60초", "요청 자체의 만료 시각을 넘기면 실행하지 않는다" | 하드코딩(시험성 변경 불가) |
| D-6 | SMTP transport | 기본 `TEST_DOUBLE`(신뢰 경계 안에서 메시지 구성+수신 시뮬, 캡처는 `/data/smtp-outbox/*.eml` + Message-ID 행 기록). `GMAIL_SMTP`는 nodemailer로 코드 완성되되 `RS_SMTP_ENABLED=true` + 자격증명 없으면 **거부**(READY→FAILED, error_category=config) | §6.3 "Mock Target은 Gmail SMTP Test Target", §9 D3 게이트 "로컬 가짜 SMTP 시험, 자격증명 설정 확인". 실발송 D5 | 실발송을 D3에 포함(PLAN §12 승인 절차 위반) |
| D-7 | 테스트 주입 | TEST_DOUBLE에 env 결함 주입 `RS_TEST_DOUBLE_MODE=accept`(기본)|reject|ambiguous|crash) — ambiguous→DELIVERY_UNKNOWN, crash→stuck SENDING(회수 대상) | 고정 accept만(RS-T19 실패 경로 미검증) |
| D-8 | 통합시험 DB 접근 | 시험 하네스는 `DATABASE_URL`(api env 상속)로 pg Pool 직접 사용 — **증거 단정(읽기)·stuck 주입·변조 시뮬레이션(쓰기) 한정**. 런타임 역할 분리 불변식(Agent Adapter가 smtp_deliveries/정책 상태 쓰기 금지)과 무관 — 하네스는 시험 코드 | RS-T13/T14/T15의 결정론적 재현(60초 대기·크래시 주입·위조 대조)을 위해 필요. D2 한계(단일 principal)와 동일 계열의 하네스 권한 문서화 | HTTP만 사용(T14 stuck·T15 변조 재현 불가) |
| D-9 | 멱등/중복 안전 | smtp_deliveries.request_id PRIMARY KEY(선점 배타) + READY→SENDING 조건부 UPDATE + claim 재검증(위임 유효·veto 아님·review 경과·digest·수신처) | ADR-003 불변식 7, PLAN §5.2 "단일 발송권을 같은 DB 트랜잭션에서 확정" | 앱 레벨 락(DB 권한·재시작 안전성 취약) |
| D-10 | stuck SENDING 회수 | claimed_at + `RS_SENDING_GRACE_MS`(기본 120s) 경과 SENDING → DELIVERY_UNKNOWNterminal 전이 + audit. 재선점·재전송 없음 | PLAN §4.4/§5.2 "Worker 중단은 DELIVERY_UNKNOWN, 자동 재시도 없음", RS-T14 | 무한 대기(요청 영구 정체) |

---

## 3. 범위 경계 (D3 ↔ D4/D5)

| 기능 | D3 | D4/D5 |
|---|---|---|
| receipts·smtp_deliveries 테이블(migration 004) | ✅ | — |
| Witness 서비스(서명 ACK·독립 기록·공개키·records 조회) | ✅ | — |
| ACK 검증 → REVIEW_WINDOW(review_until) | ✅ | — |
| 검토시간 종료 → READY, veto,철회/만료 sweep | ✅ | — |
| 발송권 선점(원자적) + TEST_DOUBLE 전송 + 결과 기록 | ✅ | — |
| GMAIL_SMTP 코드 경로 + 게이트(기본 비활성) | ✅ (코드+차단) | D5 실발송(사용자 승인) |
| stuck SENDING 회수(DELIVERY_UNKNOWN) | ✅ | — |
| 검증 CLI(receipt 서명·Witness 기록 대조) | ✅ | — |
| owner veto 엔드포인트(501 → 구현) | ✅ | — |
| Portal UI · 두 principal 격리 실증 | ✗ | D4 |
| 실발송·수신 메일함 대조(RS-T21) | ✗ | D5 |
| 봉봉 L2/L3 시연 | ✗ | D5 |

---

## 4. 상세 설계

### 4.1 migration 004 — receipts + smtp_deliveries (PLAN §5.1 그대로)

```sql
CREATE TABLE receipts (
  request_id  UUID PRIMARY KEY REFERENCES requests (id),
  witness_id  TEXT NOT NULL,          -- instance ID (서명 도메인에 포함)
  action_hash TEXT NOT NULL,          -- 요청 스냅샷 digest와 대조 검증
  signed_at   TIMESTAMPTZ NOT NULL,
  signature   TEXT NOT NULL           -- Ed25519 서명 base64
);

CREATE TABLE smtp_deliveries (
  request_id       UUID PRIMARY KEY REFERENCES requests (id),
  target           TEXT NOT NULL,
  fixture_digest   TEXT NOT NULL,
  message_id       TEXT NOT NULL UNIQUE,   -- 수신 대조 증거 (PLAN §5.2)
  claimed_at       TIMESTAMPTZ NOT NULL,
  attempted_at     TIMESTAMPTZ,
  accepted_at      TIMESTAMPTZ,
  result           TEXT CHECK (result IN ('accepted','rejected','unknown')),
  smtp_response_code TEXT,
  error_category   TEXT,                 -- config|auth|network|ambiguous|worker_crash|null
  transport_mode   TEXT NOT NULL CHECK (transport_mode IN ('TEST_DOUBLE','GMAIL_SMTP'))
);
```

### 4.2 Witness 서비스 (apps/witness — 신규, 의존성 0)

node:http 서버 (fastify 미사용 — 경량 유지). 볼륨 `/witness-data`:

- 기동 시: 키 파일 없으면 Ed25519 생성 → `witness-key.json`(비밀 — 볼륨에만,
  Git·로그·env 없음) + `witness_id`(uuid) 저장. ** 키는 컨테이너 밖으로 나가지
  않는다**(PLAN §12) — api/검증 CLI는 공개키만 사용.
- `POST /ack` (Authorization: Bearer 시크릿):
  body = 사전기록 프리.Record {request_id, action_type, target, fixture_id,
  fixture_digest, action_hash, policy_version, delegation_id}
  → 동등한 기존 기록 있으면 **같은 receipt 재반환(멱등)** → 없으면 append-only
  `records.jsonl`에 기록 + receipt 서명 반환
  {witness_id, request_id, action_hash, signed_at, signature}
  서명 대상 = canonicalJson({domain:"rs-witness-ack-v1", witness_id,
  request_id, action_hash, signed_at}) — 도메인 분리 + instance ID (불변식 5)
- `GET /public-key` (시크릿 불필요 — 공개키): {witness_id, algorithm:"ed25519",
  public_key(pem spki)}
- `GET /records/:request_id` (시크릿): 보관 기록 원본 (RS-T15 대조용)
- `GET /healthz` (공개 — 컨테이너 헬스체크만, 터널 미노출)
- 기록 검증: 같은 request_id로 다른 action_hash 재요청 → 409 (기록 불변)

### 4.3 api 측 ACK 흐름 (executor/witness-client.ts + worker)

1. **ACK 펌프**: WAITING_ACK + receipt 없음 → witness-client가 프리.Record
   전송(요청 스냅샷 재구성: requests·delegations·fixtures 조인) → receipt 수신
   → **서명 검증**(공개키 캐시: 기동 시 /public-key 1회 + 검증 실패 시 1회 재조회)
   → 검증 성공: receipts INSERT + REVIEW_WINDOW 전이,
   review_until = min(now+window, expires_at) + audit `ack_received`
2. 검증 실패(서명/action_hash 불일치): receipt 미보관, REVIEW_WINDOW 미시작,
   audit 없음, 구조화 오류 로그 — 다음 tick 재시도하되 **실행은 절대 차단**
   (RS-T09). 요청 만료 시 sweep이 EXPIRED.
3. Witness 다운: fetch 실패 → 동일하게 대기 유지 → 만료 시 EXPIRED (발송 0건).

### 4.4 Worker 루프 (executor/worker.ts — api 프로세스 내, 기본 1s tick)

순서(매 tick, 각 단계는 멱등·락 가드):

1. **철회/만료 sweep**: WAITING_ACK/REVIEW_WINDOW/READY 요청 where 위임
   revoked_at≠null → REVOKED(+audit `revoked`); 위임 또는 요청 만료 →
   EXPIRED(+audit `expired`). (DELEGATION→REQUEST 잠금 순서)
2. **ACK 펌프** (§4.3)
3. **검토만료**: REVIEW_WINDOW where review_until ≤ now → READY(+audit
   `review_passed`). L2는 검토시간 없음(D2에서READY 직접).
4. **선점+전송** (L2/L3 READY):
   - 트랜잭션: delegation FOR UPDATE → request FOR UPDATE → 재검증(위임 활성·
     미철회·미만료, status=READY, L3면 review_until 경과, recipient==
     allowed_recipient, fixture digest==action_hash 스냅샷의 fixture_digest)
     → GMAIL_SMTP 미구성가드(§4.6) → smtp_deliveries INSERT(message_id
     선발급, UNIQUE) + request READY→SENDING 조건부 UPDATE → COMMIT
   - UNIQUE 충돌(중복 worker/선행 하네스 주입) → 조용히 skip(재시도 없음)
   - COMMIT 후 **전송 1회**: transport.send({to: target, subject, body:
     fixture content, messageId}) — 메시지 구성 규칙은 §4.5
   - 결과: accepted → accepted_at+result+SENDING→EXECUTED+audit
     `send_accepted` / 확정 거절(rejected) → FAILED+audit `send_rejected` /
     모호·타임아웃·crash(D-7 주입 포함) → DELIVERY_UNKNOWN+audit
     `send_unknown`. **자동 재시도 없음**(PLAN §5.2).
5. **stuck 회수**: SENDING where claimed_at < now - grace → DELIVERY_UNKNOWN
   (error_category=worker_crash) + audit (D-10, RS-T14)

감사 이벤트(D3 추가): `ack_received`, `review_passed`, `revoked`, `expired`,
`veto_committed`, `delivery_claimed`, `send_accepted`, `send_rejected`,
`send_unknown`, `send_failed_config`. actor: "worker"(시스템) — owner 행위는
veto 시 principal sub 축약.

### 4.5 메시지 구성 (RS-T20 — 결정론적 규칙, agent 자유입력 0)

```text
From:    Record Seal Test <record-seal@localhost>   (고정)
To:      <target>  — 단일 수신처만. CC/BCC/Reply-To 미설정.
Subject: [Record Seal D3] test email send <request_id 8자리 축약>
Message-ID: <{uuid}@record-seal.test>  — 요청별 고유 (수신 대조 증거)
본문:    fixtures.seeded_content 원문 그대로 (추가 텍스트/첨부 없음)
```

- 구성 시점 재검증: target == 위임 allowed_recipient (선점 트랜잭션에서 이미
  검증 — 구성 함수는 입력 대조를 한 번 더단 (방어 심화))
- 첨부·헤더 주입 통로 없음(계약에 recipient/fixture_id 외 입력 없음)
- TEST_DOUBLE 캡처: `/data/smtp-outbox/{message_id sanitized}.eml` (헤더+본문
  원문) — 하네스가 읽어 구조 검증(RS-T20)

### 4.6 GMAIL_SMTP 게이트 (RS-T18)

- `SMTP_TRANSPORT_MODE`(기본 TEST_DOUBLE | GMAIL_SMTP), `RS_SMTP_ENABLED`
  (기본 false), 자격증명 `RS_SMTP_HOST/PORT/USER/PASS`(.env — 사용자만 관리)
- 모드 GMAIL_SMTP + (미활성 또는 자격증명 공백) → 선점 전 가드:
  READY→FAILED + audit `send_failed_config`(error_category=config) —
  **발송권 소모 없음, SMTP 호출 0건, 오류가 성공으로 표시되지 않음**
- 활성+자격증명 있음 → nodemailer `requireTLS:true`(평문 fallback 금지),
  connectionrefused/인증실패=확정 거절 FAILED, 타임아웃/응답 유실=
  DELIVERY_UNKNOWN. 실발송 시나리오(D5)는 사용자 승인 후 별도.
- nodemailer 의존성 추가 (apps/api, 순수 JS)

### 4.7 Owner veto 엔드포인트 (501 → 구현)

POST /api/owner/requests/:id/veto (rs.owner 스코프, principal 스코핑):
- 잠금 순서: delegation FOR UPDATE → request FOR UPDATE (선점과 동일 규율 —
  RS-T13 원자성: veto 커밋이 선점 재검증보다 먼저면 VETOED, 나중이면
  VETO_TOO_LATE)
- status ∈ {WAITING_ACK, REVIEW_WINDOW, READY} → VETOED + audit
  `veto_committed`(actor=owner sub 축약) → 200 {request_id, status:"VETOED"}
- 이미 VETOED → 멱등 200
- status ∈ {SENDING, EXECUTED} → 409 {error:"veto_too_late"} ( PLAN §4.4 —
  선점 커밋 이후 거부는 VETO_TOO_LATE, 접수된 메일 회수 불가 명시. 이미
  SMTP 접수되면 ALREADY_EXECUTED로 안내문구 구분)
- 종단(DENIED/REVOKED/EXPIRED/FAILED/DELIVERY_UNKNOWN) → 409 invalid_state
- body: POST_OWNER_VETO_BODY {reason?} (audit payload에 기록)

철회 전파(D2 revoke → 진행 중 요청): revoke는 D2 유지(필드 기록), 진행 중
전이는 worker sweep(§4.4-1)이 ≤1 tick 내 처리 — revoke 핸들러에서 즉시
전이를 병행할 수도 있으나 sweep 단일 경로로 단순화(D2 결정 유지). 선점
재검증이 2중 안전망.

### 4.8 검증 CLI (tools/witness-verify.mjs — RS-T15)

```text
docker compose -p rs-dots-poc exec -T api node /app/tools/witness-verify.mjs <request_id>
```
1. api DB(read-only): request 스냅샷·receipt 조회
2. Witness `/records/:request_id`(시크릿 env는 컨테이너에 존재) + `/public-key`
3. receipt 서명 검증(Ed25519, 도메인 분리 스키마 재계산) + action_hash 3자
   대조(api 행 vs witness 기록 vs receipt) + witness_id 대조
4. 결과 출력 VERIFY_OK/VERIFY_FAIL(불일치 항목) — "저장된 request snapshot
   변경/누락 탐지"(PLAN §11.1 RS-T15)

### 4.9 compose/env 변화

- services.witness 신규(build: apps/witness, volume witness-data, env
  WITNESS_INTERNAL_SECRET, 내부 포트 8090 — 호스트 미노출, healthcheck)
- services.api env 추가: WITNESS_INTERNAL_URL=http://witness:8090,
  WITNESS_INTERNAL_SECRET, RS_REVIEW_WINDOW_SECONDS(60),
  RS_WORKER_INTERVAL_MS(1000), RS_SENDING_GRACE_MS(120000),
  SMTP_TRANSPORT_MODE(TEST_DOUBLE), RS_SMTP_ENABLED(false),
  RS_TEST_DOUBLE_MODE(accept), RS_SMTP_HOST/PORT/USER/PASS(GMAIL_SMTP 전용)
- **.env에 추가 필요(사용자 작업)**: WITNESS_INTERNAL_SECRET=«무작위 32바이트
  hex» (placeholder만 .env.example에)
- 터널 hostname 추가 없음 (witness 미공개 — §12)

### 4.10 저장소 구조 변화 (D3 후)

```text
apps/
  witness/                     (신규 — node:http + node:crypto, 의존성 0)
    src/server.ts  keys.ts  records.ts
    package.json  tsconfig.json  Dockerfile?  (루트 Dockerfile 다단계 재사용 or 자체)
apps/api/src/
  executor/
    worker.ts        (신규 — tick 루프 5단계)
    witness-client.ts(신규 — ACK 전송·서명 검증)
    transport.ts     (신규 — TEST_DOUBLE/GMAIL_SMTP 선택·캡처)
    message.ts       (신규 — 메시지 구성 규칙 §4.5)
    claim.ts         (신규 — 선점 트랜잭션 §4.4-4)
    veto.ts          (신규 — veto 트랜잭션 §4.7)
  config.ts          (신규 env 키)
  routes/owner.ts    (veto 501 → 구현)
db/migrations/004_receipts_deliveries.sql (신규)
packages/core/src/
  witness.ts         (신규 — 서명 canonical 스키마·검증 순수 함수)
  message.ts         (신규 — 메시지 구성 규칙 순수 함수? — nodeMailer 의존 없게 문자열 생성만)
tools/
  witness-verify.mjs (신규)
tests/
  integration/l3-execution.test.mjs (신규 — RS-T04/05-fast/06/08/09/13/14/19)
  integration/witness.test.mjs      (신규 — ACK·서명·멱등·409)
  unit (core witness/message, api executor 규칙)
```

---

## 5. 단계 분할 (각 단계 끝: 게이트 통과 → 커밋)

| 단계 | 내용 | 게이트 |
|---|---|---|
| S1 | migration 004 + core/witness.ts(서명 canonical·검증) + core/message.ts(구성 규칙) + 단위시험(서명 위조·변조·도메인 분리, 메시지 규칙, review window 계산) | typecheck 0, 단위 green |
| S2 | apps/witness 서비스 + compose 배선 + .env.example + tools/witness-verify.mjs + witness.test.mjs(ACK 멱등·동일 request 다른 hash 409·공개키·헬스) | typecheck 0, witness 통합 green |
| S3 | executor(worker 5단계·witness-client·claim·transport DOUBLE·캡처) + L2/L3 실행 통합(RS-T04, T05-fast-forward, T06 veto 후속은 S4, T08, T09 witness-down, T14 stuck, T19 ambiguous) | typecheck 0, 통합 green |
| S4 | veto 엔드포인트 + 경쟁조건(RS-T13: veto-wins/VETO_TOO_LATE) + GMAIL_SMTP 게이트(RS-T18) + T15 CLI 대조(변조 탐지) + T20 outbox 구조 검증 | typecheck 0, 통합 green |
| S5 | RS_TEST_SLOW=1 L3 실측 60초 1회(T05 권위 실행) + smoke 실행 경로 확장 + 전체 게이트 + TEST-REPORT-D3 + TASKS/PROGRESS | smoke green, 문서 커밋 |

각 단계 커밋: 한글 Conventional Commits, CJK 잔존어 스캔, UTF-8(BOM 없음)+LF.

---

## 6. 시험 계획 (게이트 매핑)

### 단위

- 서명: canonical 스키마 고정 벡터, 위조 signature 거부, action_hash 불일치
  거부, 도메인 문자열 변조 거부, witness_id 불일치 거부
- 메시지: To 단일/CC·BCC 없음, 본문==fixture 원문, Message-ID 요청별 고유,
  Subject 규칙, target 불일치 구성 거부
- review window: min(ack+window, expires) 계산 (window 경계, 만료 임박)
- 전이 가드: VETO_TOO_LATE 응답 분기, stuck 회수 조건

### 통합 (fast-forward 기법 — D-8 하네스 DB 접근)

review_until/claimed_at을 하네스가 직접 과거로 UPDATE → worker tick이 실제
 sweeping/선점/전송 경로를 태움 (60초 대기 없이 파이프라인 전체 검증):

- RS-T04 (L2): 요청 → READY → claim → SENDING → double accepted → EXECUTED,
  smtp_deliveries 1행(Message-ID unique), outbox .eml 존재, audit 체인
- RS-T05-fast (L3): WAITING_ACK → (witness ACK) → REVIEW_WINDOW →
  fast-forward → READY → claim → EXECUTED. **권위 실행은 S5의 실측 60초**
- RS-T06 (veto): REVIEW_WINDOW 중 veto → VETOED, smtp_deliveries 0, outbox 0
- RS-T08 (철회): WAITING_ACK/READY 중 위임 철회 → REVOKED, 발송 0
- RS-T09 (Witness 장애/위조): ① 단위시험 — 위조·변조 서명/action_hash
  불일치 → REVIEW_WINDOW 미시작(실행 차단). ② 통합 — WAITING_ACK 만료
  fast-forward → EXPIRED + 발송 0건(ACK 없는 경로의 종단 검증). ③ 선택(수동)
  — `docker compose -p rs-dots-poc stop witness` 창에서 L3 요청이
  WAITING_ACK 유지 → 만료 EXPIRED 관찰(시험 컨테이너에 docker 소켓이 없어
  자동 정지는 불가 — 수동 항목으로 기록)
- RS-T13 (경쟁): ① REVIEW_WINDOW veto 커밋 후 fast-forward → READY 아님
  (VETOED 종단) → claim 불가·발송 0. ② EXECUTED 후 veto → 409 veto_too_late.
  ③ 선점 후(SENDING) veto → 409. 원자성: veto/claim 동일 잠금 순서(코드
  검토 + 조건부 UPDATE 가드 단위시험)
- RS-T14 (중단/중복): ① stuck SENDING 주입(claimed_at 과거) → 회수 →
  DELIVERY_UNKNOWN, 재선점 0. ② smtp_deliveries 행 선주입 → worker claim
  skip(UNIQUE), 전송 0. ③ api 재시작 후에도 미완료 요청 파이프라인 지속
  (재시작 안전성 — RS-T14 일부)
- RS-T15: witness-verify CLI — 정상 VERIFY_OK, api action_hash 변조(하네스)
  → FAIL 탐지, receipt 누락 → FAIL
- RS-T18: GMAIL_SMTP+미활성 → READY→FAILED(config), SMTP 호출 0, EXECUTED
  아님. (실자격증명 실패 경로는 D5 전 환경 확인 — 로컬에서는 단위/게이트만)
- RS-T19: RS_TEST_DOUBLE_MODE=ambiguous → DELIVERY_UNKNOWN, 자동 재전송 0
  (smtp_deliveries 1행 유지). crash → stuck 회수와 동일 경로
- RS-T20: outbox .eml 파싱 — To 단일·CC/BCC 없음·본문==fixture·Message-ID
  형식·첨부 없음. agent가 헤더/본문에 영향줄 통로 없음(계약 입력 3필드)

### slow (RS_TEST_SLOW=1 — S5 1회)

- RS-T05 권위: 실제 60초 검토시간 경과 후 EXECUTED (PLAN §11.2 "ACK부터
  최소 60초" 정량 목표)

### D4/D5 이관

RS-T02-dots(L2/L3 봉봉 시연 T-B/T-C/T-D), RS-T17, RS-T21(실발송 대조),
Portal E2E — D4/D5.

---

## 7. 리스크 및 대응

| 리스크 | 대응 |
|---|---|
| worker tick과 veto/claim 경합 | 동일 잠금 순서(delegation→request) + 조건부 UPDATE + 선점 재검증 — RS-T13 3분면 시험 |
| ACK 재전송 중 중복 receipt | witness /ack 멱등(동등 기록 → 같은 receipt 재반환) + receipts PK |
| 공개키 로테이션(볼륨 재생성) | 검증 실패 시 1회 재조회, 실패 계속 시 WAITING_ACK 유지(EXECUTE 차단) — 운영 문서화 |
| stuck 회수의 오발(전송은 살아있는데 grace 초과) | grace 기본 120s(전송 타임아웃보다 넉넉게) + DELIVERY_UNKNOWN은 "자동 재시도 없음"이므로 오발해도 안전측(성공을 주장하지 않음) |
| nodemailer 실발송 오작동 | RS_SMTP_ENABLED 기본 false + 모드 기본 TEST_DOUBLE — 오발송 경로 물리적 차단(D5 승인 전) |
| 시험 하네스 DB 쓰기의 오용 | 하네스 코드는 tests/에만, 런타임 코드 경로 없음 — TEST-REPORT에 사용 범위 문서화 |
| witness 볼륨 유실(증소실) | records.jsonl append-only + 볼륨 백업 절차 문서화(독립 증거 보관 한계 — PLAN §5.2 한계 문구 유지) |

---

## 8. PLAN.md 역참조

| PLAN 절 | D3 반영 |
|---|---|
| §4.3 1~8 (L3 실행) | 전 단계: 스냅샷(D2)→Witness ACK(§4.2~4.3)→review_until(§4.4-3)→veto(§4.7)→선점+전송(§4.4-4)→상태 조회(D2 도구) |
| §4.4 오류 사례 | veto_too_late/ALREADY_EXECUTED 문구, 만료 EXPIRED, 재시도 멱등(D2), SMTP 오류 FAILED/DELIVERY_UNKNOWN, 자동 재발송 0 |
| §5.1 receipts·smtp_deliveries | migration 004 (§4.1) |
| §5.2 잠금 순서·선점·Worker 1회 | §4.4-4, D-9, D-10 |
| §6.2 POST /internal/witness/ack | witness /ack (§4.2) — "Witness 인증·서명 검증 후 receipt 등록"은 witness 측 /ack이 기록 보관 후 api가 receipts 등록으로 이어지는 내부 경로로 구현(동일 의미) |
| §6.3 집행 경계 | DB 역할 분리(에이전트 쓰기 금지 — D2 유지), SMTP 자격증명 Worker/Executor만(§4.6), Mock Target=TEST_DOUBLE(D-6) |
| §11.1 RS-T04~09, T13~15, T18~20 | §6 시험 계획 |
| §11.2 정량 | 60초(S5 slow), 발송 시도 최대 1회(재시도 0), veto/철회/거부 발송 0건 |
| §12 운영 원칙 | Witness 키 미전달(D-1), 내부 인터페이스 미공개(터널 없음), 실발송 비활성 기본(D-6) |

---

## 9. 사용자 결정 항목 (승인 대기)

1. **Witness = 별도 컨테이너**(같은 compose, 독립 볼륨, Ed25519 키 자체 생성·
   컨테이너 외부 미노출, 내부 bearer 시크릿) — PLAN §12 키 비전달 원칙 준수안.
2. **Worker = api 프로세스 내 주기 루프**(1s) + 선점 배타(UNIQUE+조건부
   UPDATE)로 중복 안전. Executor HTTP 미노출.
3. **검토시간 60초(env 조정 가능)** + 통합시험 fast-forward 기법(하네스 DB
   직접 조작) + 실측 60초는 S5에서 1회(RS_TEST_SLOW=1).
4. **SMTP: TEST_DOUBLE 기본**(outbox 캡처), GMAIL_SMTP 코드는 완성하되
   RS_SMTP_ENABLED=false 기본(실발송 D5·사용자 승인). nodemailer 의존성 추가.
5. **통합시험 하네스의 DB 직접 접근 허용 범위**(읽기 단정/stuck 주입/변조
   시뮬레이션 — tests/ 한정, 런타임 불변식 무관).

## 10. 검토 체크리스트

- [ ] §2 결정 테이블(D-1~D-10) 중 이견 항목
- [ ] §3 범위 경계 — D3/D4/D5 분할 누락 확인
- [ ] §4.4 worker tick 5단계 순서·감사 이벤트 목록
- [ ] §4.5 메시지 규칙(수신 대조 증거 요건)
- [ ] §6 시험 계획 — 게이트("로컬 가짜 SMTP·자격증명·실행/차단/경쟁조건") 충족 여부
- [ ] §9 결정 항목 1~5 승인/수정
- [ ] (사용자 작업 예고) .env에 WITNESS_INTERNAL_SECRET 추가 필요 — 승인 후 안내

---

## 부록 A. D2 이관 메모

- D2 한계(TWO-principal 격리, 만료 경계 통합)는 D3에서도 유지 — D4 이관.
- D2의 "L2/L3는 접수까지만" 상태 message("발송 성공 아님")는 D3 실행 후
  EXECUTED.message로 대체되나, READY/WAITING_ACK 문구는 유지(진실성 원칙).
- audit_events.details(003)는 D3 이벤트 payload에 그대로 사용.