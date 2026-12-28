# ADR-004: 배포 — Oracle Cloud Free Tier VM + Cloudflare Tunnel 유지

- 상태: **승인** (2026-12-26 작성·승인 — 사용자 결정 "Oracle Cloud Free Tier / D5
  착수 전 이전" 반영, §"확인 결과" 4건 권장안 그대로 확인)
- 작성: OpenCode
- 관련: PLAN.md §12, ADR-002 §3(공개 경로), docs/DEPLOY-ORACLE-SETUP.md(실행 런북),
  TASKS.md RS-ORB

## 배경

- 현재 외부 경로는 로컬 PC Docker + Cloudflare Tunnel이다(D0/D1 검증 완료 —
  TEST-REPORT-D0/D1). 터널은 D1 cleanup 시 중단했고 로컬 스택은 루프백 전용이다.
- RS-D5(실발송 + 봉봉 시연)에는 **안정적인 공개 HTTPS 엔드포인트**가 필요하다.
  로컬 PC 터널은 PC 가동 의존·시험 시간대 제한이 데모/실증에 부적합하다.
- 사용자 결정 (2026-12-26):
  1. 외부 클라우드 = **Oracle Cloud Free Tier**.
  2. 이전 시점 = **RS-D5 착수 전** (RS-D4는 로컬에서 개발).
  3. Gmail SMTP 자격증명 = **D5 시작 시** `.env`에 제공 (PLAN §6.3 — 현재는
     TEST_DOUBLE 게이트로 D3 완료, `RS_SMTP_ENABLED` 기본 false가 오발송 차단).
- PLAN.md §12: "테스트 HTTPS URL이 필요할 경우 사용자 승인 후 신규 서버 또는
  터널을 선택한다. 기존 AWS/Lightsail 배포는 변경하지 않는다." → Oracle은
  신규 서버(사용자 승인됨), 기존 AWS/`demo.sas-security.site`는 untouched.
- AGENTS.md 제약: remote push 금지(코드 전달 = 결정 4), DNS 변경·외부 공개는
  사용자 확인 대상(실행 = 사용자 단계), 비밀은 `.env`에만(OpenCode 열람 금지).

## 결정

### 1. 형상: VM.Standard.A1.Flex 단일 인스턴스 (2 OCPU / 12 GB)

- Oracle 공식 문서 확인 (2026-12-26): **2026-06-21 Always Free 정책 변경** —
  A1 = 월 1,500 OCPU-hours + 9,000 GB-hours 무료("상시 2 OCPU + 12 GB와 등가").
  이전 정책(4 OCPU/24GB)에서 축소됨.
- AMD Micro(VM.Standard.E2.1.Micro, 1GB ×2)는 Keycloak(JVM) 기동에 부족 → 제외.
- 스택 메모리 추정: keycloak ~0.7–1.2GB + postgres ~0.1–0.3GB + api ~0.1–0.2GB +
  witness/cloudflared ~0.1GB + OS ~0.3–0.5GB ≈ **1.5–2.5GB** → 12GB에 충분한 여유.
- 부트 볼륨 기본 50GB (Always Free 블록 합계 200GB — 이미지 ~3GB + 데이터, 충분).
- 리스크: home region 필수, "out of host capacity"(A1 용량 부족) 빈발 →
  AD 변경/시간대 재시도/Resource Manager 템플릿 (런북 Phase 1).

### 2. 네트워크: Tunnel 유지 — 인바운드 포트 0개

- VM의 cloudflared는 **outbound 443만** 사용 → security list에 인바운드 open
  불필요 (SSH 22만 유지, 선택적으로 출처 IP 제한).
- **기존 터널 `rs-d0` + public hostname 재사용**
  (`mcp.sas-security.site` → `http://api:8787`,
  `auth.sas-security.site` → `http://keycloak:8080`) →
  Cloudflare 대시보드/DNS 변경 0건. 토큰은 `.env`의 `CLOUDFLARE_TUNNEL_TOKEN`.
- 로컬 cloudflared는 이미 중단 상태(D1 cleanup) → 커넥터 단일화. Oracle 가동 중
  로컬 터널을 동시에 켜지 않는다 (단일 환경 원칙 — 데이터 분산 방지).
- **앱 설정 0 changes**: `RS_PUBLIC_BASE_URL`/`KEYCLOAK_ISSUER`/`RS_RESOURCE_URL`이
  동일한 공개 URL → compose.yaml·Dockerfile 수정 불필요.
- 대안 거부: 공인 IP + Cloudflare proxy(A 레코드) — 80/443 open + origin 인증서
  관리 + DNS 변경이 필요하고 노출면적이 크다.
- SMTP egress: Oracle은 **포트 25** outbound를 기본 차단한다(공식 문서) — 우리는
  **587/STARTTLS**(PLAN §6.3.1)라 영향 없음. 클라우드 IP에서의 도달성은
  **실측·기록** 필요 (런북 Phase 6, PLAN §6.3.1 요건).

### 3. 비밀정보: `.env` 직접 전달 (복사 또는 재생성 — 사용자 결정)

- 필요 키 6종: `POSTGRES_PASSWORD`, `KC_BOOTSTRAP_ADMIN_PASSWORD`,
  `RS_OWNER_CLIENT_SECRET`, `RS_TEST_CLIENT_SECRET`, `WITNESS_INTERNAL_SECRET`,
  `CLOUDFLARE_TUNNEL_TOKEN`.
- 전달: 코드 패키지와 별개로 scp, VM에서 `chmod 600`. Git 제외·로그/프롬프트
  금지(기존 규칙 동일). **OpenCode 열람 안 함.**
- 복사(로컬 값 그대로) vs 재생성(로컬/Oracle 격리 — 노출면적 분리): 모두 가능.
  PoC는 기간 한정·비민감 fixture 전제 → 기본 권장 **복사**(단순성), 원하면 재생성.
- Gmail 앱 비밀번호: **D5 시작 시에만** VM `.env`에 추가
  (`RS_SMTP_USER`/`RS_SMTP_PASS` 등 — PLAN §6.3 승인 절차). 실증 종료 후 폐기.

### 4. 코드 전달: git archive zip + scp (remote 없이)

- AGENTS.md push 금지 → 기본안: `git archive --format=zip HEAD`
  (tracked 파일만 — node_modules/.env 자동 제외) → scp → VM에서 unzip.
- 갱신 = 재아카이브 + scp + `docker compose -p rs-dots-poc up -d --build`.
- 반복 빈도가 높아지면 비공개 저장소 추가는 **별도 사용자 승인 항목**.

### 5. 데이터: Fresh Start — 이관 없음

- postgres: 기동 시 자동 migration(001~004 + fixture 재시드). witness: 기동 시
  키 자체 생성 → **새 witness_id** (외부 의존 없음 — receipt는 요청 단위이고,
  권위 증거는 TEST-REPORT + git에 이미 기록됨).
- 로컬의 시험 데이터(probe/delegation/request 레코드)는 이관하지 않는다
  (일회성 fixture). 로컬 볼륨은 보존 (`down -v` 금지).
- 선택 백업(장기 idle 전): witness 볼륨 tar + pg_dump (런북 부록).

### 6. Idle 회수: 수인 + 재구축 런북

- 공식 정책 (2026-12-26 확인): 7일간 ① 95th percentile CPU < 20% ② 네트워크
  < 20% ③ (A1만) 메모리 < 20% → **회수 가능**. 시험 공백기의 우리 스택은
  사용량이 낮아 유휴(idle) 판정 위험이 있다.
- 대응: (a) 코드+`.env`가 로컬에 있으므로 **~15분 재구축**(런북 "재구축" 절),
  (b) 시험 중심 운영(노출 최소화 — ADR-002 결과 원칙), (c) 선택 백업.
- Pay-As-You-Go 전환은 불필요 (Always Free로 충분하며, 회수 정책은 Always Free
  인스턴스에 적용되므로 계정 유형과 무관).

## 결과

- compose.yaml/Dockerfile **수정 0건** (이미지 전체가 멀티아키 — arm64는 VM 빌드로
  자동 검증됨, 런북 Phase 0 사전 확인 항목).
- 로컬: D4 개발은 로컬 스택(루프백)에서 계속. Oracle은 시험/데모 시간대만 가동.
- D5 실행 환경 = Oracle VM + 공개 URL + dots/ChatGPT + (승인 시) 실발송.
- 새 작업 ID: TASKS.md RS-ORB (ORB-1~4).

## 확인 결과 (사용자 — 2026-12-26 승인)

| # | 항목 | 결정 |
|---|---|---|
| 1 | 형상 | A1.Flex 단일 인스턴스 2 OCPU / 12 GB (권장안 그대로) |
| 2 | 비밀정보 | 로컬 `.env` 복사 (권장안 그대로 — PoC 기간 한정) |
| 3 | 코드 전달 | zip+scp (권장안 그대로 — remote 없이) |
| 4 | OS 이미지 | Ubuntu 24.04 aarch64 (권장안 그대로) |

---

## 시점 조정 (2026-12-27 — RS-D5 계획서 결정 1-a)

사용자 승인 — RS-D5는 **로컬 터널**로 실행한다(핵심 목표 Gmail 실발송+수신
대조는 환경 무관, A1 용량 리스크 제거). **Oracle Cloud 이전(ORB-2~4)은
RS-D6(실증 영상) 전으로 이동.** ADR 본문(형상/네트워크/비밀/전달/데이터/
회수 전략)은 변경 없음. §"결과"의 "D5 실행 환경 = Oracle VM" 행도 이
조정으로 로컬 터널이 된다.

## 결정 4 갱신 (2026-12-28 — GitHub public 저장소 승인)

사용자 승인 — public + main push (`ganadara135/record-seal-dots`, AGENTS.md
정책 행 갱신, 커밋 27f70e0). VM의 코드 전달은 **git clone/pull**로 변경
(public 저장소 — 자격증명/deploy key 불필요). zip+scp는 폴백으로 유지.

## 실행 편차 (2026-12-28 — capacity wall + PAYG 전환 + E4 브릿지)

사용자 승인 기록(대화): 방식 A(유료 브릿지) 진행 지시.

- **형상 편차**: A1.Flex 2/12 → **VM.Standard.E4.Flex 1 OCPU/6GB 브릿지**.
  사유: Tokyo(ap-tokyo-1, home region, AD-1) A1 풀이 shape 수준 고갈
  (A1 2/12·4/24, E5 1/6 모두 "Out of capacity" — 무료/유료 무관, 속기 42).
  이미지 x86_64(Ubuntu 24.04 Minimal) — 멀티아키 이미 compose 수정 0 유지.
- **PAYG 전환**: 본문 "Pay-As-You-Go 전환은 불필요" 가정은 capacity wall
  으로 무효화됨 — 브릿지 과금(크레딧 $300, 1/24까지) absorb 용으로
  사용자 승인 후 전환(Plan Type = Pay As You Go 확인). Always Free 한도 내
  사용분은 무료 유지(home region).
- **브릿지 lifecycle**: 크레딧 소진(예상 ~1/4~1/8) 전 삭제 또는 A1 capacity
  열림 시 A1 2/12 무료 재생성(fresh start 정책) — 리마인더 2027-01-03 09:00
  KST 등록(automation). 공인 IP 변경은 터널/DNS hostname 기반이라 무영향.
- **공인 IP**: 129.203.129.54 (브릿지) — 재작성 시 갱신 필요.
- **후속 결정(2026-12-28 사용자 지시)**: Cloudflare Tunnel 재사용 결정(인바운드 0 원칙
  포함)은 **직접 공개로 대체** — docs/PLAN-DIRECT-EXPOSURE-v1.0.md (Caddy 컨테이너
  ingress, 인바운드 22/80/443 확장). 터널 자원은 롤백용으로 보존.