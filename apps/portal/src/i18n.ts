/**
 * RS-D6-S2 — Portal i18n (EN/KO).
 *
 * - 기본 언어: **EN** (localStorage `rs-portal-lang` 에 ko 만 저장, 그 외 전부 EN).
 * - 컴포넌트는 `useT()` 로 t 를 받고, 언어 전환 시 자동 리렌더(useSyncExternalStore).
 * - 문자열은 en 사전을 원본으로, ko 는 `typeof en` 구조를 강제(키 누락 컴파일 오류).
 * - 보간은 `{0}`, `{1}` 자리 Replacement — t(key, ...args).
 */

import { useSyncExternalStore } from "react";

export type Lang = "en" | "ko";

const STORAGE_KEY = "rs-portal-lang";

const en = {
  "lang.label": "Language",
  "common.logout": "Log out",
  "common.refresh": "Refresh",
  "common.processing": "Processing…",
  "common.loading": "Loading…",
  "common.loadFail": "Failed to load",
  "common.detailFail": "Failed to load details",
  "common.downloadFail": "Download failed",
  "common.apiDownloadFail": "Download failed (HTTP {0})",
  "login.subtitle": "Keycloak login — authorization code + PKCE",
  "login.booting": "Signing in…",
  "login.ownerBtn": "Owner login",
  "login.agentBtn": "Agent login",
  "login.flowFail": "Login processing failed",
  "login.startFail": "Failed to start login",
  "login.hint":
    "Owner = delegation register/revoke, veto, audit lookup (PLAN §7, three screens). " +
    "Agent = scope lookup, request registration, status lookup (path-B fallback — registration only, never executes). " +
    "Tokens live in memory only; refreshing requires re-login.",
  "guide.title": "How to use",
  "guide.s1":
    "Record Seal is an MCP server that records and seals AI agent actions — important actions run only after Owner review (review window).",
  "guide.s2": "Try it now: sign in with the demo account below (or your own) → Owner login.",
  "guide.s3": "Owner: register delegation → approve/veto in the review window → view receipts and audit.",
  "guide.s4":
    "Agent: connect dots/ChatGPT over MCP (https://mcp.sas-security.site/mcp) and call tools such as rs_ping.",
  "guide.s5": "Evidence: cross-check receipts, Witness digests, and SMTP delivery history.",
  "guide.demoTitle": "Demo account",
  "guide.demoNote":
    "Public credentials. Data is isolated per demo principal and may be reset periodically.",
  "guide.demoCopy": "Copy password",
  "guide.demoDisabled": "Demo account is not enabled in this deployment.",
  "guide.passwordless":
    "Passwordless entry: the demo card above is the zero-friction path with public credentials. " +
    "For real onboarding, Keycloak email-OTP self-registration is the optional path (see RS-D6 plan).",
  "owner.footer":
    "Fixture-only demo environment (PLAN §7). This screen performs lookup and veto only — " +
    "sending (SMTP) is handled deterministically by the server worker; the screen never sends directly.",
  "pa.tab": "Pending Actions",
  "pa.desc":
    "WAITING_ACK = awaiting independent confirmation (Witness) · REVIEW_WINDOW = review window (countdown) · " +
    "READY = ready to send (no review). Rejection here is veto — it blocks sending only in the pre-execution state.",
  "pa.empty": "No pending actions.",
  "pa.elapsed": "Review window elapsed",
  "pa.ackWaiting": "Waiting",
  "pa.ackDone": "Done (recorded on entering REVIEW_WINDOW)",
  "pa.dtAction": "Action",
  "pa.dtTarget": "Recipient",
  "pa.dtFixture": "fixture",
  "pa.dtCreated": "Created",
  "pa.dtExpires": "Expires",
  "pa.dtReview": "Review until",
  "pa.dtAck": "Witness ACK",
  "pa.vetoed": "Vetoed (VETOED): {0}",
  "pa.vetoFail": "Veto failed ({0}): {1}",
  "pa.vetoFailGen": "Veto failed",
  "pa.reasonPh": "Veto reason (optional, max 500 chars)",
  "pa.vetoBtn": "Veto (reject)",
  "del.tab": "Delegations",
  "del.thIntent": "Intent",
  "del.thConn": "Connection",
  "del.thActions": "Actions",
  "del.thRecipient": "Recipient",
  "del.thValid": "Valid until",
  "del.thLimit": "Limit",
  "del.thStatus": "Status",
  "del.empty": "No delegations — register one with the form below.",
  "del.revoked": "Revoked",
  "del.active": "Active",
  "del.revokeBtn": "Revoke",
  "del.formTitle": "New delegation",
  "del.intentLabel": "Intent description",
  "del.intentPh": "e.g. progress-update test mail for a fictional vendor (non-sensitive fixture)",
  "del.connLabel": "Agent connection",
  "del.noConn": "No connection — Agent first call required",
  "del.inactive": "[inactive]",
  "del.actionsLegend": "Allowed actions",
  "del.actL0": "List recipients (L0)",
  "del.actL1": "Save draft (L1)",
  "del.actL23": "Send test email (L2/L3)",
  "del.recipientLabel": "Allowed recipient (fixed test address)",
  "del.minutesLabel": "Valid (minutes)",
  "del.maxLabel": "Send limit (optional)",
  "del.maxPh": "Leave empty for no limit",
  "del.submitBtn": "Register delegation",
  "del.registered": "Delegation registered.",
  "del.registerFail": "Registration failed",
  "del.revokedNotice": "Delegation revoked.",
  "del.revokeFail": "Revocation failed",
  "audit.tab": "Audit / Delivery",
  "audit.listTitle": "Audit / SMTP Delivery",
  "audit.detailTitle": "Audit detail",
  "audit.back": "← Back to list",
  "audit.thRequest": "Request",
  "audit.thAction": "Action",
  "audit.thRecipient": "Recipient",
  "audit.thFixture": "fixture",
  "audit.thLevel": "Level",
  "audit.thStatus": "Status",
  "audit.thCreated": "Created at",
  "audit.empty": "No requests.",
  "audit.dtAction": "Action",
  "audit.dtTarget": "Recipient",
  "audit.dtFixture": "fixture",
  "audit.dtPolicy": "Policy version",
  "audit.dtCreated": "Created",
  "audit.dtExpires": "Expires",
  "audit.dtReview": "Review until",
  "audit.dtExecuted": "Executed at",
  "audit.notAttempted": "(not attempted)",
  "audit.dtMisclass": "Misclassification",
  "audit.dtClaimed": "Claimed",
  "audit.dtAttempted": "Attempted",
  "audit.receiptTitle": "Witness receipt (independent ACK)",
  "audit.dtSigned": "Signed at",
  "audit.dlReceipt": "Download receipt",
  "audit.receiptNotice": "Receipt downloaded — cross-check with tools/witness-verify.mjs (D5).",
  "audit.chainTitle": "Audit chain ({0} events)",
  "audit.thEvent": "Event",
  "audit.thActor": "actor",
  "audit.thTime": "Time",
  "agent.tabScope": "Scope (delegations)",
  "agent.tabRequest": "New request",
  "agent.tabStatus": "Status lookup",
  "agent.footer":
    "This screen only registers requests — execution (SMTP sending) is handled deterministically by the server worker. " +
    "READY/WAITING_ACK/SENDING/DELIVERY_UNKNOWN do not mean sending succeeded.",
  "agent.scopeTitle": "Delegated scope",
  "agent.scopeEmpty": "No active delegations — ask the Owner to register one.",
  "agent.dtAllowedActions": "Allowed actions",
  "agent.dtAllowedRecipients": "Allowed recipients",
  "agent.dtValidUntil": "Valid until",
  "agent.dtLimit": "Limit",
  "agent.reqTitle": "New request (register only)",
  "agent.reqDesc":
    "Only fixed fixtures registered on the server are usable — arbitrary recipients/free-form input are rejected (DENIED).",
  "agent.lblDelegation": "Delegation",
  "agent.lblAction": "Action",
  "agent.lblRecipient": "Recipient",
  "agent.lblFixture": "Fixture ID",
  "agent.lblIdem": "Idempotency key",
  "agent.optDraft": "create_draft (L1 draft)",
  "agent.optSend": "send_test_email (L2/L3 send request)",
  "agent.submitReq": "Register request",
  "agent.accepted": "Accepted",
  "agent.deniedTitle": "Denied (DENIED)",
  "agent.reqFail": "Request failed",
  "agent.loadingDelegations": "Loading delegations…",
  "agent.noDelegationsReq": "No active delegations — cannot register a request. Contact the Owner.",
  "agent.statusTitle": "Status lookup",
  "agent.statusDesc":
    "WAITING_ACK/REVIEW_WINDOW are not reported as complete — re-look-up with the received ID.",
  "agent.lookupBtn": "Look up",
  "agent.lookupBusy": "Looking up…",
  "auth.metaFail": "Metadata lookup failed ({0})",
  "auth.metaNoServers": "No authorization_servers in metadata",
  "auth.discoveryFail": "OIDC discovery failed ({0})",
  "auth.discoveryNoEndpoint": "OIDC discovery response has no endpoints",
  "auth.loginDenied": "Login was denied: {0}",
  "auth.noPkce": "No login state (PKCE) — sign in again",
  "auth.stateMismatch": "State mismatch — sign in again",
  "auth.tokenFail": "Token exchange failed ({0})",
  "auth.noAccessToken": "Token response has no access_token",
} as const;

export type TKey = keyof typeof en;

const ko: Record<TKey, string> = {
  "lang.label": "언어",
  "common.logout": "로그아웃",
  "common.refresh": "새로고침",
  "common.processing": "처리 중…",
  "common.loading": "불러오는 중…",
  "common.loadFail": "조회에 실패했습니다",
  "common.detailFail": "상세 조회에 실패했습니다",
  "common.downloadFail": "다운로드에 실패했습니다",
  "common.apiDownloadFail": "다운로드 실패 (HTTP {0})",
  "login.subtitle": "Keycloak 로그인 — authorization code + PKCE",
  "login.booting": "로그인 처리 중…",
  "login.ownerBtn": "Owner 로그인",
  "login.agentBtn": "Agent 로그인",
  "login.flowFail": "로그인 처리에 실패했습니다",
  "login.startFail": "로그인 시작에 실패했습니다",
  "login.hint":
    "Owner = 위임 등록/철회·veto·감사 조회(PLAN §7 화면 3종). Agent = scope 조회·요청 등록·상태 조회" +
    "(경로 B 대체 접점 — 요청만 등록하며 실행하지 않는다). 토큰은 메모리에만 보관되므로 새로고침 시 재로그인이 필요합니다.",
  "guide.title": "사용 방법",
  "guide.s1":
    "Record Seal은 AI 에이전트 행위를 기록·봉인하는 MCP 서버입니다 — 중요한 행위는 Owner 검토(검토창)를 통과해야만 실행됩니다.",
  "guide.s2": "바로 체험: 아래 데모 계정(또는 자기 계정)으로 로그인 → Owner 로그인.",
  "guide.s3": "Owner: 위임 등록 → 검토창 내 승인/거부(veto) → 영수증(receipt)·감사 조회.",
  "guide.s4": "Agent: dots/ChatGPT에서 MCP(https://mcp.sas-security.site/mcp)로 연결 후 rs_ping 등 도구 호출.",
  "guide.s5": "증거: receipt·Witness digest·SMTP 발송 이력 대조.",
  "guide.demoTitle": "데모 계정",
  "guide.demoNote": "공개 자격증명입니다. 데이터는 데모 principal별로 격리되며 주기 초기화될 수 있습니다.",
  "guide.demoCopy": "비밀번호 복사",
  "guide.demoDisabled": "이 배포에서는 데모 계정이 비활성화되어 있습니다.",
  "guide.passwordless":
    "비밀번호 없는 입장: 위 데모 카드가 공개 자격증명 기반 zero-friction 입장 경로입니다. " +
    "실사용자 온보딩은 Keycloak email OTP 자체 등록(무비밀번호)이 선택지입니다 (RS-D6 계획서 참조).",
  "owner.footer":
    "fixture 전용 시연 환경(PLAN §7) · 이 화면은 조회와 veto만 수행합니다 — 발송(SMTP) 실행은 서버 워커가 " +
    "결정론적으로 처리하며, 화면에서 직접 발송하지 않습니다.",
  "pa.tab": "검토 대기",
  "pa.desc":
    "WAITING_ACK = 독립 확인(Witness) 대기 · REVIEW_WINDOW = 검토시간(카운트다운) · READY = 발송 대기(검토 없음). " +
    "이 화면의 거부는 veto이며, 실행 전 상태에서만 발송을 차단합니다.",
  "pa.empty": "대기 중인 행위가 없습니다.",
  "pa.elapsed": "검토시간 경과",
  "pa.ackWaiting": "대기 중",
  "pa.ackDone": "완료 (REVIEW_WINDOW 진입 시 기록)",
  "pa.dtAction": "행위",
  "pa.dtTarget": "수신처",
  "pa.dtFixture": "fixture",
  "pa.dtCreated": "접수",
  "pa.dtExpires": "만료",
  "pa.dtReview": "검토시간",
  "pa.dtAck": "독립 ACK",
  "pa.vetoed": "요청을 거부했습니다 (VETOED): {0}",
  "pa.vetoFail": "veto 실패 ({0}): {1}",
  "pa.vetoFailGen": "veto에 실패했습니다",
  "pa.reasonPh": "거부 사유 (선택, 최대 500자)",
  "pa.vetoBtn": "Veto (거부)",
  "del.tab": "위임",
  "del.thIntent": "의도",
  "del.thConn": "연결",
  "del.thActions": "허용 행위",
  "del.thRecipient": "수신처",
  "del.thValid": "유효기간",
  "del.thLimit": "한도",
  "del.thStatus": "상태",
  "del.empty": "위임이 없습니다 — 아래 양식으로 등록하세요.",
  "del.revoked": "철회됨",
  "del.active": "활성",
  "del.revokeBtn": "철회",
  "del.formTitle": "위임 등록",
  "del.intentLabel": "의도 설명",
  "del.intentPh": "예: 가상 거래처 진행 상황 테스트 메일 전달 (비민감 fixture)",
  "del.connLabel": "Agent 연결",
  "del.noConn": "연결 없음 — Agent 최초 호출 필요",
  "del.inactive": "[비활성]",
  "del.actionsLegend": "허용 행위",
  "del.actL0": "수신처 목록 조회 (L0)",
  "del.actL1": "초안 저장 (L1)",
  "del.actL23": "테스트 이메일 발송 (L2/L3)",
  "del.recipientLabel": "허용 수신처 (고정 테스트 주소)",
  "del.minutesLabel": "유효(분)",
  "del.maxLabel": "발송 한도 (선택)",
  "del.maxPh": "비우면 제한 없음",
  "del.submitBtn": "위임 등록",
  "del.registered": "위임이 등록되었습니다.",
  "del.registerFail": "등록에 실패했습니다",
  "del.revokedNotice": "위임을 철회했습니다.",
  "del.revokeFail": "철회에 실패했습니다",
  "audit.tab": "감사 · 발송",
  "audit.listTitle": "Audit / SMTP Delivery",
  "audit.detailTitle": "Audit 상세",
  "audit.back": "← 목록으로",
  "audit.thRequest": "요청",
  "audit.thAction": "행위",
  "audit.thRecipient": "수신처",
  "audit.thFixture": "fixture",
  "audit.thLevel": "등급",
  "audit.thStatus": "상태",
  "audit.thCreated": "접수 시각",
  "audit.empty": "요청이 없습니다.",
  "audit.dtAction": "행위",
  "audit.dtTarget": "수신처",
  "audit.dtFixture": "fixture",
  "audit.dtPolicy": "정책 버전",
  "audit.dtCreated": "접수",
  "audit.dtExpires": "만료",
  "audit.dtReview": "검토시간",
  "audit.dtExecuted": "실행 시각",
  "audit.notAttempted": "(미시도)",
  "audit.dtMisclass": "오분류",
  "audit.dtClaimed": "선점",
  "audit.dtAttempted": "시도",
  "audit.receiptTitle": "Witness receipt (독립 ACK)",
  "audit.dtSigned": "서명 시각",
  "audit.dlReceipt": "receipt 원본 다운로드",
  "audit.receiptNotice": "receipt를 다운로드했습니다 — tools/witness-verify.mjs 대조에 사용 (D5).",
  "audit.chainTitle": "감사 체인 ({0}건)",
  "audit.thEvent": "이벤트",
  "audit.thActor": "actor",
  "audit.thTime": "시각",
  "agent.tabScope": "Scope (위임)",
  "agent.tabRequest": "요청 생성",
  "agent.tabStatus": "상태 조회",
  "agent.footer":
    "이 화면은 요청만 등록합니다 — 실행(SMTP 발송)은 서버 워커가 결정론적으로 처리합니다. " +
    "READY/WAITING_ACK/SENDING/DELIVERY_UNKNOWN은 발송 성공을 의미하지 않습니다.",
  "agent.scopeTitle": "위임된 범위",
  "agent.scopeEmpty": "활성 위임이 없습니다 — Owner에게 위임 등록을 요청하세요.",
  "agent.dtAllowedActions": "허용 행위",
  "agent.dtAllowedRecipients": "허용 수신처",
  "agent.dtValidUntil": "유효기간",
  "agent.dtLimit": "한도",
  "agent.reqTitle": "요청 생성 (등록만)",
  "agent.reqDesc": "서버에 등록된 고정 fixture만 사용 — 임의 수신처/자유 입력은 거부됩니다(DENIED).",
  "agent.lblDelegation": "위임",
  "agent.lblAction": "행위",
  "agent.lblRecipient": "수신처",
  "agent.lblFixture": "Fixture ID",
  "agent.lblIdem": "Idempotency key",
  "agent.optDraft": "create_draft (L1 초안)",
  "agent.optSend": "send_test_email (L2/L3 발송 요청)",
  "agent.submitReq": "요청 등록",
  "agent.accepted": "접수됨",
  "agent.deniedTitle": "거부됨 (DENIED)",
  "agent.reqFail": "요청에 실패했습니다",
  "agent.loadingDelegations": "위임 로딩 중…",
  "agent.noDelegationsReq": "활성 위임이 없습니다 — 요청을 등록할 수 없습니다. Owner에게 문의하세요.",
  "agent.statusTitle": "상태 조회",
  "agent.statusDesc": "WAITING_ACK/REVIEW_WINDOW는 완료로 안내하지 않습니다 — 접수 ID로 재조회하세요.",
  "agent.lookupBtn": "조회",
  "agent.lookupBusy": "조회 중…",
  "auth.metaFail": "메타데이터 조회 실패 ({0})",
  "auth.metaNoServers": "메타데이터에 authorization_servers가 없습니다",
  "auth.discoveryFail": "OIDC discovery 실패 ({0})",
  "auth.discoveryNoEndpoint": "OIDC discovery 응답에 endpoint가 없습니다",
  "auth.loginDenied": "로그인이 거부되었습니다: {0}",
  "auth.noPkce": "로그인 상태(PKCE)가 없습니다 — 다시 로그인하세요",
  "auth.stateMismatch": "state 불일치 — 로그인을 다시 진행하세요",
  "auth.tokenFail": "토큰 교환 실패 ({0})",
  "auth.noAccessToken": "토큰 응답에 access_token이 없습니다",
};

const tables: Record<Lang, Record<TKey, string>> = { en, ko };

function readLang(): Lang {
  try {
    return localStorage.getItem(STORAGE_KEY) === "ko" ? "ko" : "en";
  } catch {
    return "en";
  }
}

let current: Lang = readLang();
const listeners = new Set<() => void>();

export function getLang(): Lang {
  return current;
}

export function setLang(next: Lang): void {
  if (next === current) {
    return;
  }
  current = next;
  try {
    localStorage.setItem(STORAGE_KEY, next);
  } catch {
    /* storage 불가 환경 — 세션 내 유지로 충분 */
  }
  for (const fn of listeners) {
    fn();
  }
}

export function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** 현재 언어의 문자열 테이블 — 키 누락 시 en 폴백, 없으면 키 자체(방어). */
export function t(key: TKey, ...args: Array<string | number>): string {
  const table = tables[current];
  let out: string = table[key] ?? en[key] ?? key;
  for (let i = 0; i < args.length; i += 1) {
    out = out.split(`{${i}}`).join(String(args[i]));
  }
  return out;
}

/** 언어 전환 시 리렌더되는 t 바인딩 훅 — 컴포넌트는 이걸로 t 를 받는다. */
export function useT(): typeof t {
  useSyncExternalStore(subscribe, getLang, () => "en" as Lang);
  return t;
}