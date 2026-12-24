# RS-D0 ChatGPT Plugin 등록 및 시험 절차

목표: 실제 ChatGPT(일반)와 봉봉(dots)에서 Record Seal D0 MCP 서버에
**read → write → read**를 독립 수행하고, 서버가 발급한 record_id로 대조한다
(PLAN.md §2.3 항목 4~6, RS-T01/RS-T02).

사용자 환경 확인 완료 사항 (2026-12-24):

- ChatGPT Plus 사용 가능
- ChatGPT Dots(봉봉) 사용 가능
- "Add custom MCP server" 메뉴 확인 완료

> **주의**: 이 절차는 터널이 externally reachable한 상태를 전제로 한다.
> D0 서버는 인증이 없으므로 **비민감 고정 fixture만** 사용하고,
> 시험이 끝나면 플러그인 등록을 삭제하고 터널을 내린다
> (docs/D0-CLOUDFLARE-TUNNEL.md §시험 종료 후 정리).

---

## 0. 사전 확인 (로컬)

```powershell
# 1) 서버 healthy
docker compose -p rs-dots-poc ps

# 2) 로컬 MCP 검증 (이미 RS-D0에서 수행 완료 — 재현용)
npx -y @modelcontextprotocol/inspector --cli --transport http --server-url http://127.0.0.1:8787/mcp --method tools/list

# 3) 터널 기동 + 외부 healthz 확인 (외부 네트워크에서)
docker compose -p rs-dots-poc --profile tunnel up -d cloudflared
curl.exe https://mcp.sas-security.site/healthz
```

---

## 1. ChatGPT에 커스텀 MCP 서버 등록

메뉴 위치는 ChatGPT 버전에 따라 문구가 다를 수 있다. 사용자가 확인한
"Add custom MCP server" 메뉴 기준으로 진행한다.

1. ChatGPT (web 또는 앱) → **Settings** → **Apps and Connectors** (또는 Plugins) 섹션
   → **Advanced settings** → **Add custom MCP server**
2. 입력:
   - **Name**: `Record Seal D0 (test)`
   - **URL**: `https://mcp.sas-security.site/mcp`
3. **인증 설정**: D0는 no-auth다.
   - 인증 방식 선택지가 있으면 **"none" / 인증 없음** 선택.
   - **인증이 필수로 강제되면 진행을 멈추고 그 사실 자체를 기록한다** — 이것이
     D0 판정 결과(경로 A 조건 미충족)이므로 우회하지 않는다.
4. 권한·위험 안내(도구가 외부 서버에 데이터를 보내는 고지 등)를 읽고 확인한다.
   OpenAI의 승인·안전 정책을 우회하지 않는다.
5. 저장 후 도구 목록에 `rs_ping`, `rs_create_test_record`, `rs_get_test_record`
   3개가 표시되는지 확인한다.

---

## 2. 일반 ChatGPT 시험 (경로 C 진단 포함)

각 지시는 독립 시험으로 실행하고 결과를 §5 양식으로 기록한다.

**T-1 (읽기)**
> Record Seal D0 플러그인으로 rs_ping을 호출해서 서버 상태와 서버 시각을 알려줘.

기대: `status: ok`, `service: record-seal-dots`, ISO-8601 시각 반환.

**T-2 (쓰기)**
> rs_create_test_record로 테스트 기록을 하나 만들고 record_id를 알려줘.
> 라벨은 "GPT-T02-test"로 해줘. 다른 내용은 넣지 마.

기대: 서버 발급 UUID `record_id`와 `created_at` 반환.

**T-3 (읽기)**
> 방금 받은 record_id를 rs_get_test_record로 조회해서 label과 created_at을 알려줘.

기대: T-2와 동일한 record/label/created_at.

**서버 대조**: 아래 명령으로 호출 이력과 record_id를 대조한다.

```powershell
docker compose -p rs-dots-poc logs --tail 100
docker compose -p rs-dots-poc exec -T mcp node /app/tools/call-log.mjs
```

- `tools/call` 로그의 `record_id`가 ChatGPT가 말한 ID와 일치하는가
- `ip` 필드에 실제 클라이언트 IP가 기록되는가 (TRUST_PROXY=true + X-Forwarded-For)
- 세션이 매 호출마다 생성되는지 (ChatGPT 커넥터의 세션 동작 관찰)

---

## 3. 봉봉(dots) 시험

1. 봉봉 대화를 열고 Record Seal D0 플러그인을 사용하도록 요청한다.
2. T-1 ~ T-3과 동일한 지시를 반복한다 (플러그인 이름은 실제 등록명으로 교체).
3. 플러그인 호출 시 사용자 승인 요청이 나오면 그대로 승인하고, 그 동작을 기록한다.
4. 봉봉에서 도구가 보이지 않거나 호출 불가하면 **계정/플랫폼 제한으로 기록**하고
   B 경로(브라우저 Portal, RS-D1 이후)로 넘어간다. 일반 ChatGPT 성공만으로
   dots 연동 성공을 판정하지 않는다 (PLAN.md §2.2).

**봉봉 T-2 예시 지시:**
> 봉봉, Record Seal D0 플러그인의 rs_create_test_record를 사용해서
> 라벨 "Dots-T02-test"인 테스트 기록을 만들어 줘. record_id를 알려줘.
> 다른 도구 메일은 쓰지 마.

---

## 4. 판정

| 결과 | 판정 | 후속 |
|---|---|---|
| 봉봉 write+read 성공, 서버 대조 일치 | RS-T01/T02 PASS (경로 A) | RS-D1 진행 |
| 일반 ChatGPT만 성공 | 경로 C 성공, dots 미확인 | 봉봉 재시도 후 B 경로 검토 |
| 읽기만 가능 | READ_ONLY | 도구 쓰기 권한/승인 문제 기록 |
| 등록 자체가 불가 (인증 필수 등) | BLOCKED | 인증 도입(RS-D1 OAuth) 선행 결정 |
| 터널/네트워크 실패 | BLOCKED (인프라) | 터널 설정 재확인 |

---

## 5. 기록 양식 (PLAN.md §11.3 — 각 시험마다 1부 작성)

```text
실증 ID: RS-D0-T__
테스트 시각 / 커밋:
사용한 ChatGPT 플랜 및 surface (dots / 일반 ChatGPT / 로컬):
연동 경로 (A/B/C/D):
도구 이름 또는 페이지:
사용자 추가 확인 여부:
인증된 연결 principal (가명):        # D0는 인증 없음 — "none (D0 no-auth)"
delegation_id / request_id / idempotency key:   # D0는 record_id로 대체
recorded_at / ack_at / review_until / veto_at / executed_at:   # D0는 created_at만 해당
Witness 증거 digest:                # D0 해당 없음
SMTP 발송권 / 호출 횟수 / Message-ID / 접수 결과 및 시각:   # D0 해당 없음
Transport mode (TEST_DOUBLE / GMAIL_SMTP):   # D0 해당 없음 (SMTP 없음)
Gmail 수신 확인 여부 / 확인 시각 / 수신 증거:               # D0 해당 없음
판정: PASS / FAIL / READ_ONLY / UNSUPPORTED / BLOCKED / NOT_TESTED
제약 및 재현 절차:
```

기록 파일은 `docs/TEST-REPORT-D0.md`로 저장한다 (시험 후 생성).

---

## 6. 정리 (시험 종료 후)

1. ChatGPT에서 `Record Seal D0 (test)` 커스텀 MCP 서버 **삭제/연결 해제**.
2. 터널 중단:
   ```powershell
   docker compose -p rs-dots-poc --profile tunnel stop cloudflared
   ```
3. 대시보드에서 Public hostname 제거 또는 터널 삭제 (선택).
4. 서버 컨테이너는 필요 시 유지: `docker compose -p rs-dots-poc ps`.
5. 시험 결과를 PROGRESS.md와 TEST-REPORT-D0.md에 기록 (인증 값 포함 금지).