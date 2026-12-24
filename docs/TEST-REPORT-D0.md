# RS-D0 연결 시험 보고서 (TEST-REPORT-D0)

- 작성 원칙: PLAN.md §11.3 양식. 인증 값·비밀 포함 금지. 실제 결과만 기록.
- D0에서 해당 없는 필드(SMTP/Witness/veto 등)는 "D0 해당 없음"으로 표기.
- 각 시험(T-1~)마다 아래 양식을 1부씩 복사하여 작성.

## 요약 표

| 시험 ID | surface | 경로 | 판정 | 시각(UTC) | 비고 |
|---|---|---|---|---|---|
| RS-T01-LOCAL | 로컬 Inspector | D | **PASS** | 2026-12-24 10:45 | Inspector CLI: tools/list + 도구 3종 호출 |
| RS-T01-GPT | 일반 ChatGPT | C | **PASS** | 2026-12-24 16:13~16:18 | 등록 검증 + tools/list 도구 발견. OpenAI egress IP(9.129.43.x)에서 호출 |
| RS-T01-DOTS | 봉봉(dots) | A | **PASS** | 2026-12-24 16:26 | 플러그인 노출 + rs_ping 호출 (OpenAI egress 9.129.43.x) |
| RS-T02-GPT | 일반 ChatGPT | C | **PASS** | 2026-12-24 16:18~16:19 | T-2 record `ed878c2e-98e3-4e28-98f4-a1920222d460` 생성 → T-3 동일 ID found=true |
| RS-T02-DOTS | 봉봉(dots) | A | **PASS** | 2026-12-24 16:26 | T-2 record `9e955836-28f6-4115-82e5-151bc5bd5edf` 생성 → T-3 동일 ID found=true |

판정 값: PASS / FAIL / READ_ONLY / UNSUPPORTED / BLOCKED / NOT_TESTED

### RS-T02-GPT 서버 대조 증거 (2026-12-24 UTC)

```text
16:18:37  rs_ping                 session=4f9f8f7a  ok        (T-1)
16:18:54  rs_create_test_record   session=582ae5dd  ok        (T-2)
          label="T-2", record_id=ed878c2e-98e3-4e28-98f4-a1920222d460
16:19:19  rs_get_test_record      session=d202842d  ok        (T-3)
          record_id=ed878c2e-98e3-4e28-98f4-a1920222d460 → found=true (왕복 일치)
호출원: OpenAI egress IP 풀 (9.129.43.18~29), X-Forwarded-For 기록 정상
관측: ChatGPT 커넥터는 initialize 전에 `server/discover` 프로브 전송 →
      우리 서버는 세션 없어 400 반환 → ChatGPT가 initialize로 폴백 후 성공.
      D0 무영향. D1에서 프로토콜 호환성 검토 대상.
```

### RS-T02-DOTS 서버 대조 증거 (2026-12-24 UTC, 봉봉/dots)

```text
16:26:09  rs_ping                 session=0f1c99f5  ok        (T-1, 봉봉)
16:26:12  rs_create_test_record   session=b8d51d9f  ok        (T-2)
          label="Dots-T02-test", record_id=9e955836-28f6-4115-82e5-151bc5bd5edf
16:26:15  rs_get_test_record      session=bd665710  ok        (T-3)
          record_id=9e955836-28f6-4115-82e5-151bc5bd5edf → found=true (왕복 일치)
호출원: OpenAI egress IP 풀 (9.129.43.16~31) — 일반 ChatGPT 시험과 동일 패턴
주의: D0 단계는 읽기/쓰기 각 1회 수행. PLAN.md §11.2의 "각 3회 이상 반복"은
      D5 실증 시 quantitative 목표 항목임.
```

---

## 기록 양식 (시험마다 1부)

```text
실증 ID: RS-D0-T__
테스트 시각 / 커밋:
사용한 ChatGPT 플랜 및 surface (dots / 일반 ChatGPT / 로컬):
연동 경로 (A/B/C/D):
도구 이름 또는 페이지:
사용자 추가 확인 여부:
인증된 연결 principal (가명):        # D0: "none (D0 no-auth)"
delegation_id / request_id / idempotency key:   # D0: record_id로 대체
recorded_at / ack_at / review_until / veto_at / executed_at:   # D0: created_at만 해당
Witness 증거 digest:                # D0 해당 없음
SMTP 발송권 / 호출 횟수 / Message-ID / 접수 결과 및 시각:   # D0 해당 없음 (SMTP 없음)
Transport mode (TEST_DOUBLE / GMAIL_SMTP):   # D0 해당 없음
Gmail 수신 확인 여부 / 확인 시각 / 수신 증거:               # D0 해당 없음
판정: PASS / FAIL / READ_ONLY / UNSUPPORTED / BLOCKED / NOT_TESTED
제약 및 재현 절차:
```

---

## 서버 측 대조 기록 (각 시험 첨부)

```text
서버 로그에서 확인한 사항:
- tools/call 기록 시각:
- record_id (서버 발급):
- 세션 ID (축약 8자리):
- 클라이언트 IP (X-Forwarded-For):
- ChatGPT/봉봉이 말한 record_id와 일치 여부:

명령:
  docker compose -p rs-dots-poc logs --tail 100
  docker compose -p rs-dots-poc exec -T mcp node /app/tools/call-log.mjs
```

---

## 최종 판정 (RS-D0 Go/No-Go)

| 결과 | 판정 | 후속 |
|---|---|---|
| 봉봉 write+read 성공, 서버 대조 일치 | PASS (경로 A) | RS-D1 진행 |
| 일반 ChatGPT만 성공 | 경로 C 성공, dots 미확인 | 봉봉 재시도 후 B 경로 검토 |
| 읽기만 가능 | READ_ONLY | 쓰기 권한/승인 문제 기록 |
| 등록 불가 (인증 필수 등) | BLOCKED | RS-D1 OAuth 선행 결정 |
| 터널/네트워크 실패 | BLOCKED (인프라) | 터널 설정 재확인 |

```text
최종 판정: PASS (경로 A — 커스텀 MCP Plugin → 봉봉(dots) 연동 및 쓰기/조회 모두 성공)
결정 시각: 2026-12-24 16:26 UTC (봉봉 시험) / 2026-12-25 (기록·커밋)
다음 단계 결정: RS-D1 진행 권장 (PLAN.md §2.3: "A 또는 B의 가상 쓰기까지 성공하면
                D1~D5를 우선 진행") — 사용자 착수 승인 대기.
미해결/이관: (1) server/discover 프로브 400→폴백 패턴 D1 호환성 검토
            (2) D0 no-auth 상태 — 본체 인증(OAuth)은 RS-D1 필수
            (3) 터널/플러그인 정리 미수행 시 즉시 중단·삭제
```