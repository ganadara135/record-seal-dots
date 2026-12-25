/**
 * 테스트 이메일 메시지 구성 규칙 (RS-D3 S1, RS-T20) — 순수 문자열 생성.
 *
 * PLAN.md §6.3/§11.1(RS-T20) 요건:
 * - 승인된 단일 테스트 주소만 전달 가능 — 수신처 1개, CC/BCC/Reply-To 없음
 * - 첨부 없음 (구조상 attachment 필드 자체가 없음)
 * - 본문 = fixture seeded_content 원문 (agent 자유 입력 텍스트 없음)
 * - Message-ID는 요청별 고유 — 수신 대조 증거 (PLAN §5.2)
 * - 헤더 인젝션 차단: target/requestId에 CRLF·제어문자 거부
 *
 * 실제 SMTP 전송(nodemailer)은 apps/api executor가 담당 — 이 모듈은
 * 메시지 "내용"만 결정론적으로 만든다(의존성 0, I/O 없음).
 */

/** 고정 발신인 — TEST_DOUBLE 캡처·GMAIL_SMTP 모두 동일 규칙. */
export const MESSAGE_FROM = "Record Seal Test <record-seal@localhost>";

/** Message-ID 도메인 (수신 대조 시 식별용 — 실제 도메인 아님). */
export const MESSAGE_ID_DOMAIN = "record-seal.test";

export interface TestMessage {
  from: string;
  /** 단일 수신처 — 배열 아님 (구조적으로 다중 수신 불가). */
  to: string;
  subject: string;
  message_id: string;
  /** fixture seeded_content 원문. */
  body: string;
}

/** 헤더 주입 금지 문자 — CR/LF/NUL/제어문자 (RFC 5322 헤더 인젝션). */
const HEADER_UNSAFE = /[\r\n\x00-\x1F]/;

export function buildMessageId(uuid: string): string {
  if (HEADER_UNSAFE.test(uuid) || uuid === "") {
    throw new Error("message: invalid message id uuid");
  }
  return `<${uuid}@${MESSAGE_ID_DOMAIN}>`;
}

/** Subject 규칙: [Record Seal D3] test email send <request_id 8자리 축약>. */
export function buildSubject(requestId: string): string {
  if (HEADER_UNSAFE.test(requestId) || requestId === "") {
    throw new Error("message: invalid request id");
  }
  return `[Record Seal D3] test email send ${requestId.slice(0, 8)}`;
}

/**
 * 메시지 구성 — 입력 검증 후 결정론적 생성.
 * target 불일치 판정(위임 allowed_recipient 대조)은 선점 트랜잭션의
 * 책임이며, 이 함수는 형식·구조 규칙만 강제한다.
 */
export function buildTestMessage(input: {
  requestId: string;
  target: string;
  fixtureContent: string;
  messageIdUuid: string;
}): TestMessage {
  const { requestId, target, fixtureContent, messageIdUuid } = input;
  if (target.trim() === "" || HEADER_UNSAFE.test(target)) {
    throw new Error("message: invalid target (empty or header injection)");
  }
  if (typeof fixtureContent !== "string") {
    throw new Error("message: fixture content must be string");
  }
  return {
    from: MESSAGE_FROM,
    to: target,
    subject: buildSubject(requestId),
    message_id: buildMessageId(messageIdUuid),
    body: fixtureContent,
  };
}

/**
 * .eml 직렬화 (TEST_DOUBLE outbox 캡처 — RS-T20 하네스 검증용).
 * 이메일 관례대로 CRLF 줄-ending. Date는 호출 측 주입(결정론 유지).
 */
export function serializeEml(msg: TestMessage, dateIso: string): string {
  if (HEADER_UNSAFE.test(dateIso)) {
    throw new Error("message: invalid date header");
  }
  const headers = [
    `From: ${msg.from}`,
    `To: ${msg.to}`,
    `Subject: ${msg.subject}`,
    `Message-ID: ${msg.message_id}`,
    `Date: ${dateIso}`,
  ];
  // CC/BCC/Reply-To/첨부 헤더는 의도적으로 생성하지 않는다 (RS-T20).
  return [...headers, "", msg.body].join("\r\n");
}