# DEPLOY-ORACLE-SETUP.md — Oracle Cloud Free Tier 배포 런북 (RS-D5 착수 전)

- 상태: ADR-004(승인 2026-12-26 — 확인 4건 확정)의 실행 절차.
- 모든 단계는 **사용자 실행**이다 (VM 생성·비밀 전달·터널 기동 = 외부 공개 —
  AGENTS.md 경계). OpenCode는 문서·명령 prepared 상태만 제공하며 비밀을 열람하지
  않는다.
- 전제: 로컬 저장소가 clean하고 D3까지 커밋된 상태. 스택 구성은 로컬과 동일
  (compose.yaml 무수정 — ADR-004 결정 2).
- **대체 노트(2026-12-28)**: 본 런북의 "터널 기동"(Phase 5~6 및 관련 절차)은
  **직접 공개로 대체 실행**됨 — docs/PLAN-DIRECT-EXPOSURE-v1.0.md (Caddy
  컨테이너 ingress + DNS A DNS-only + 80/443). 2026-12-28 브릿지 VM에서
  실행·공개 검증 완료(issuer https 일치). 터널 자산은 롤백용으로 보존.

## Phase 0 — 사전 확인 (로컬, 선택)

```powershell
cd C:\works\localLLM\record-seal-dots
git status --short   # clean 확인
git log --oneline -1 # 배포할 커밋 확인
```

- (선택) arm64 매니페스트 확인: `docker buildx imagetools inspect node:26-bookworm-slim`
  등. 생략 가능 — VM(ARM)에서 직접 빌드하므로 실패 시 Phase 4에서 즉시 드러난다.

## Phase 1 — Oracle VM 생성 (사용자, 콘솔)

1. Oracle Cloud 계정 생성 (Always Free — 결제수단 인증 요구 가능).
2. Compute → Instance creation → shape 변경:
   - **Ampere A1 (VM.Standard.A1.Flex), 2 OCPU, 12 GB** (ADR-004 결정 1).
   - "out of host capacity" 오류 → 다른 Availability Domain 선택 또는 잠시 후
     재시도 (home region 필수).
3. Image: **Ubuntu 24.04 aarch64** (권장) 또는 Oracle Linux 9 aarch64 —
   "Always Free eligible" 표기 확인.
4. 부트 볼륨: 기본(50GB) 유지. SSH 키(공개키) 등록.
5. 네트워크: public subnet + 공인 IPv4 자동 할로 생성.
   - 공인 IP는 DNS가 참조하지 않는다(터널 방식) — IP 변경은 무해.
6. Security list: **기본값(22 inbound) 유지** — 8787/8080/5432 등 열지 않음
   (트래픽은 전부 터널 outbound). 선택: SSH 출처 IP를 사용자 공인 IP로 제한.

## Phase 2 — VM 기본 설정 (사용자, SSH)

```bash
ssh ubuntu@<VM-IP>        # Oracle Linux면: ssh opc@<VM-IP>

# Docker 설치 (compose 플러그인 포함)
curl -fsSL https://get.docker.com -o get-docker.sh && sudo sh get-docker.sh
sudo usermod -aG docker ubuntu   # Oracle Linux면: sudo usermod -aG docker opc
# 재로그인 또는: newgrp docker

docker compose version    # v2 확인
uname -m                  # aarch64 확인
free -h                   # ~12GB 확인
```

## Phase 3 — 코드 + `.env` 전달 (사용자)

코드 (GitHub public 저장소 — 2026-12-28 승인, **자격증명 불필요**):

```bash
# VM에서
git clone https://github.com/ganadara135/record-seal-dots.git ~/rs-dots
cd ~/rs-dots
```

갱신 = `git pull` (zip 재전달 불필요). 폴백: 로컬 `git archive --format=zip` + scp (구 절차 — ADR-004 결정 4 원안).

`.env` 전달 — **비밀이므로 사용자가 직접 실행** (OpenCode 개입 없음):

```powershell
# 로컬 PowerShell — 복사안(ADR-004 결정 2)일 때:
scp .env ubuntu@<VM-IP>:~/rs-dots/.env
```

VM에서 권한 고정:

```bash
chmod 600 ~/rs-dots/.env
```

- `.env`에 포함될 키 6종 확인:
  `POSTGRES_PASSWORD`, `KC_BOOTSTRAP_ADMIN_PASSWORD`, `RS_OWNER_CLIENT_SECRET`,
  `RS_TEST_CLIENT_SECRET`, `WITNESS_INTERNAL_SECRET`, `CLOUDFLARE_TUNNEL_TOKEN`.
- 누락 시 compose가 `:?` 가드로 거부된다(fail-fast 설계).
- Gmail `RS_SMTP_*` 키는 **D5 시작 시에만** 추가 (PLAN §6.3 — 지금 불필요).
- (재생성안을 골랐다면) VM에서 새로 생성:
  `node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"`
  (URL-safe hex만 — DATABASE_URL 조립 요건). 터널 토큰은 기존 값 복사 또는
  Zero Trust에서 재발급.

## Phase 4 — 스택 배포 (사용자, VM)

```bash
cd ~/rs-dots
docker compose -p rs-dots-poc up -d --build   # 첫 빌드는 수 분 (ARM, 2 OCPU)
docker compose -p rs-dots-poc ps              # 전부 healthy (keycloak start_period 60s)
docker compose -p rs-dots-poc logs api --tail 50
# 기대: migration 001~004 적용, worker 기동 로그, 에러 없음
```

- 기동 순서(자동): postgres healthy → db-bootstrap(keycloakdb) → keycloak healthy
  → kc-bootstrap(realm/클라이언트/스코프) → api → (터널 프로필 시) cloudflared.

## Phase 5 — 검증

VM 로컬:

```bash
curl -fsS http://127.0.0.1:8787/healthz
# {"status":"ok",...}

docker compose -p rs-dots-poc exec postgres \
  psql -U rs_api -d rs_api -c '\dt'
# 기대: principals, agent_connections, intents, delegations, fixtures,
#       requests, audit_events, probe_records, mcp_call_log, drafts,
#       receipts, smtp_deliveries, schema_migrations 등

docker compose -p rs-dots-poc exec postgres \
  psql -U rs_api -d rs_api -c "select id from schema_migrations order by 1"
# 기대: 001_init, 002_seed_fixtures, 003_*, 004_*
```

터널 기동 — **외부 공개이므로 사용자 승인 후 실행**:

```bash
docker compose -p rs-dots-poc --profile tunnel up -d cloudflared
```

외부에서 (로컬 PC PowerShell 또는 브라우저):

```powershell
# 1) healthz 공개
Invoke-WebRequest https://mcp.sas-security.site/healthz        # 200
# 2) /mcp 비인증 거부 (POST, 토큰 없음)
Invoke-WebRequest -Method Post https://mcp.sas-security.site/mcp  # 401 + WWW-Authenticate
# 3) protected-resource metadata
Invoke-WebRequest https://mcp.sas-security.site/.well-known/oauth-protected-resource  # 200, resource=canonical URI
# 4) issuer discovery (M-1 재확인 — https)
Invoke-WebRequest https://auth.sas-security.site/realms/rs-d0/.well-known/openid-configuration
#    issuer == https://auth.sas-security.site/realms/rs-d0
```

## Phase 6 — SMTP egress 실측 (사용자, VM — 자격증명 불필요)

```bash
openssl s_client -starttls smtp -connect smtp.gmail.com:587 -brief </dev/null
# 기대: TLS handshake 성공 + 220 smtp.gmail.com ESMTP 배너
```

- Oracle은 포트 **25** outbound를 기본 차단하나, 우리는 **587**을 쓰므로
  영향 없음 (공식 문서 확인 — ADR-004 결정 2).
- 결과를 PROGRESS.md에 기록 (PLAN §6.3.1 "SMTP egress 실측·기록" 요건).
- 실패 시: Oracle service limit 요청 또는 대안 조사 (그 시점에 결정).

## Phase 7 — 전환 (cutover)

- 로컬 cloudflared: 이미 중단 상태(D1 cleanup) — 로컬에서
  `docker compose -p rs-dots-poc ps`에 cloudflared가 없음 확인.
- 로컬 스택: 개발용으로 유지하거나 `docker compose -p rs-dots-poc stop`
  (볼륨 보존 — **`down -v` 금지**).
- 단일 환경 원칙: Oracle 가동 중 로컬 터널을 동시에 기동하지 않는다.

## Phase 8 — D5 준비 (전환 후)

1. ChatGPT 플러그인 재등록: `docs/D1-CHATGPT-OAUTH-SETUP.md` — hostname/URL이
   동일하므로 대시보드 변경 없이 등록 절차만 반복.
2. 봉봉(dots) 재시험 T-1~T-3 → 서버 대조 → TEST-REPORT 기록.
3. Gmail 앱 비밀번호 생성(2단계 인증 확인 → myaccount.google.com/apppasswords)
   → VM `.env`에 추가 + `SMTP_TRANSPORT_MODE=GMAIL_SMTP`, `RS_SMTP_ENABLED=true`
   → **사용자 승인 후 실발송** (PLAN §6.3).
4. L2/L3 실발송·거부(veto)·철회 시나리오 → TEST-REPORT-D5.

## 재구축 런북 (idle 회수·인스턴스 분실 대응)

- 정책: 7일간 95th percentile CPU/네트워크/메모리 모두 < 20%면 회수 가능
  (ADR-004 결정 6). 시험 공백 7일 초과 시 각오할 항목.
- 대응: Phase 1~5 반복 (**~15분** — 코드와 `.env`는 로컬에 보존). 데이터는
  fresh start가 원칙(결정 5) — 시험 레코드 이관 불필요.
- 선택 백업 (장기 idle 예측 시, VM에서):

```bash
# witness 볼륨 (Ed25519 키 + receipt JSONL)
docker run --rm -v rs-dots-poc_rs-dots-witness-data:/v -v ~:/b \
  alpine tar czf /b/witness-backup-$(date +%F).tgz -C /v .
# postgres dump
docker compose -p rs-dots-poc exec -T postgres \
  pg_dump -U rs_api rs_api > ~/rs_api-$(date +%F).sql
```

- 백업 파일을 로컬로 scp 해두면 인스턴스 분실 시 witness 키/기록 복원 가능.

## Phase 1 실행 관찰 (2026-12-28 — 첫 프로비저닝 세션)

- **리전**: ap-tokyo-1 (home region, 단일 리전 구독). 계정: Free Trial.
- **네트워크 선행 생성 필수**: 인스턴스 마법사의 인라인 "Create new VCN/subnet"
  플로우는 **public IP 스위치를 비활성**으로 제공(경고 안내) → 사전에
  VCN(Networking 페이지) → subnet(public, regional) → IGW → 라우트 규칙
  (0.0.0.0/0 → IGW) 생성 후 마법사에서 "Select existing" 선택 — 검증된 경로.
  기본 security list(SSH 22 ingress)는 VCN 생성 시 자동.
- **A1 용량**: "Out of capacity … AD-1" — 마법사가 AD-1만 제공(AD-2/3 미등재
  = 용량 없음 추정). 2 OCPU/12GB·1 OCPU/6GB 모두 차단, 연속 시도는
  "Too many requests for the tenant" rate limit → **재시도 간격 확보 + 대기**
  (용량은 분 단위로 변동, 저피크 UTC 심야/새벽 유리).
- **SSH 키**: `C:\Users\kcod\.ssh\rs_dots_oracle` (ed25519 — 배포 전용,
  공개키는 콘솔 등록, 개인키는 로컬 전용).
- **보존 상태**: 마법사 탭 새로고침 금지(폼 소실), VCN/subnet/IGW/라우트는
  영속 자원 — 용량 열리면 Create 즉시 가능(폼 재입력 ~5분).

## Cleanup (프로젝트 종료 시 — PLAN §12)

1. 터널 중단: `docker compose -p rs-dots-poc --profile tunnel stop cloudflared`
2. (선택) 인스턴스 terminate — 데이터 소실(필요분 백업 후).
3. Gmail 앱 비밀번호 폐기 + `.env`의 `RS_SMTP_*` 제거 (D5 실증 종료 시).
4. 터널 토큰 폐기(더 이상 재사용하지 않으면) — Zero Trust 대시보드에서 delete.
5. Cloudflare DNS의 `mcp`/`auth` CNAME 제거 여부: 재사용 계획이면 유지.