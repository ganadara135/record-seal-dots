# RS-D1 연결 시험 보고서 (TEST-REPORT-D1)

- 목적: ChatGPT 커스텀 MCP 플러그인 + 봉봉(dots)에서 **OAuth(인증됨) MCP 연결**의
  read→write→read 종단 검증 (RS-T01/T02 — PLAN.md §11.1, D1 계획서 §1 완료 조건)
- 시험 시각: **2026-12-25 14:57–15:19 UTC** (연결 확인 + T-1~T-3)
- 환경: 로컬 Docker 스택(api / keycloak 26.5 / postgres 16) + Cloudflare Tunnel
  (`mcp.sas-security.site`, `auth.sas-security.site`) + Keycloak realm `rs-d0`
  + ChatGPT 플러그인 "Record Seal D1 (test)" (DCR 클라이언트 name "ChatGPT")
- 검증 방식: 서버 측 로그(api JSON lines + `mcp_call_log` 테이블)와 클라이언트
  응답 대조. 도구 호출 이력은 `docker compose -p rs-dots-poc exec -T api node /app/tools/call-log.mjs`

---

## 요약 표

| 시험 ID | surface | 판정 | 시각(UTC) | 근거 |
|---|---|---|---|---|
| RS-T01-GPT | 일반 ChatGPT | **PASS** | 12-25 14:57 | initialize 200, tools/list 200 (Bearer 토큰 검증 통과) |
| RS-T02-GPT | 일반 ChatGPT | **PASS** | 12-25 15:11–15:15 | record `96743127-…` 생성→조회 왕복 일치 |
| RS-T01-DOTS | 봉봉(dots) | **PASS** | 12-25 15:18 | rs_ping ok (dots 세션 c108d095) |
| RS-T02-DOTS | 봉봉(dots) | **PASS** | 12-25 15:18 | record `5730289f-…` 생성→조회 왕복 일치 |

로컬 게이트 참고: S3 권한 차단 통합 18/18, smoke 인증 30/30, 단위 28/28 — PROGRESS.md 속기 12~16.

---

## RS-T02-GPT 증거 (일반 ChatGPT)

```text
15:11:34  server/discover 프로브(400 — 무해) → initialize 200   session=5a92ac11  (T-1 앞 handshake)
15:11:35  rs_ping                  ok   session=5a92ac11   duration=0ms      (T-1)
15:12:33  initialize 200                                session=c6703a06
15:12:34  rs_create_test_record    ok   session=c6703a06   11.1ms            (T-2)
          label="GPT-D1-T02-test"
          record_id=96743127-2eaf-44bf-902b-3824618ef458
15:15:56  initialize 200                                session=a43a0d1a
15:15:57  rs_get_test_record       ok   session=a43a0d1a   2.5ms             (T-3)
          record_id=96743127-2eaf-44bf-902b-3824618ef458  ← T-2와 동일 (왕복 일치)
```

persist-check 독립 조회 재확인: label "GPT-D1-T02-test", created_at 2026-12-25T15:12:34.122Z — api 로그와 일치.

## RS-T02-DOTS 증거 (봉봉)

```text
15:18:39  initialize 200                                session=c108d095
15:18:40  rs_ping                  ok   session=c108d095   0ms               (T-1)
15:18:44  initialize 200                                session=16981e93
15:18:44  rs_create_test_record    ok   session=16981e93   3.2ms             (T-2)
          label="Dots-D1-T02-test"
          record_id=5730289f-14c1-462a-ad74-56c45710ef3c
15:18:48  initialize 200                                session=c550de4f
15:18:48  rs_get_test_record       ok   session=c550de4f   1.8ms             (T-3)
          record_id=5730289f-14c1-462a-ad74-56c45710ef3c  ← T-2와 동일 (왕복 일치)
```

호출원: 전 호출 OpenAI egress(9.129.43.17~31), 전 tools/call HTTP 200.

---

## surface 판별 유의

- 서버 로그만으로는 일반 ChatGPT와 봉봉을 구분할 수 없다 (둘 다 OpenAI 커넥터
  egress에서 동일 패턴으로 도착).
- 판별 근거: T-2 라벨 지시문("GPT-D1-T02-test" / "Dots-D1-T02-test") — **사용자 확인 필요**.
- Round 2(15:18)의 라벨이 "Dots-D1-T02-test"이므로 봉봉 수행으로 기록.

## 관측 사항 (D2 이관 참고)

1. `server/discover` 프로브 → 우리 서버 400(세션 없음) → ChatGPT가 initialize로 폴백하고 성공 (D0-era와 동일 패턴 — 호환성 검토 대상, 계획서 §8 관측).
2. `Content-Type: application/octet-stream` 프로브 1회 → 415 → **무해** (이후 JSON-RPC 흐름은 전부 성공). "no browser setup URL" 에러와 무관함 확인.
3. DCR은 **브라우저 측**에서 수행됨 (CLIENT_REGISTER* 이벤트의 ipAddress = 사용자 home IP) — Trusted Hosts의 sender-match check off가 정답이었음.
4. Keycloak은 성공 LOGIN/CODE_TO_TOKEN 이벤트를 기본 기록하지 않음(에러만 기록) — 인증 검증 근거는 api 측 토큰 검증 로그.
5. OAuth 전 과정(DCR → 로그인 rs-owner-demo → consent → 토큰 발급 → tools/call)이 **두 surface 모두** 통과.
6. ChatGPT는 턴마다 새 세션을 생성/종료 — stateful 세션 구현과 호환 확인.

## Cleanup 체크리스트 (2026-12-26 완료 확인)

- [x] 터널 중단 — 확인됨: cloudflared 미기동, mcp/auth.sas-security.site HTTP 530
- [x] ChatGPT 플러그인 "Record Seal D1 (test)" 삭제 — 사용자 보고
- [x] 시뮬레이션 클라이언트 3종 삭제: "ChatGPT Connector Sim", "ChatGPT Connector Sim 2",
      "ChatGPT Connector Sim Defaults" — 사용자 보고
- [x] DCR 클라이언트(name "ChatGPT", `80b39dae-…`) 삭제 — 선택 항목, 사용자 보고
- [ ] (선택) Keycloak 익명 DCR 정책 원복 — realm이 PoC 전용이면 유지 무해, 재사용 계획 시 검토

## 최종 판정

**RS-D1 연결 시험 PASS** — 인증된 OAuth MCP가 일반 ChatGPT·봉봉 양쪽에서
read→write→read 종단 동작. RS-D2 착수 여부는 사용자 결정 대기.