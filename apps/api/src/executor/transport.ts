/**
 * SMTP transport (RS-D3 S3, 계획서 §4.5~§4.6).
 *
 * - TEST_DOUBLE (기본): 네트워크 없이 메시지 구성+수신 시뮬. 캡처는
 *   /data/smtp-outbox/*.eml (RS-T20 하네스 검증 — 단일 To, CC/BCC 없음,
 *   본문==fixture 원문). 결함 주입 RS_TEST_DOUBLE_MODE (RS-T19):
 *   accept|reject|ambiguous|crash.
 *   - reject: 확정 거절(550) → FAILED
 *   - ambiguous: 접수 여부 불명(타임아웃형) → DELIVERY_UNKNOWN
 *   - crash: 결과 미기록 상태로 예외 → 행이 SENDING에 머물러 회수 대상
 *     (worker 중단 시뮬 — RS-T14와 동일 종착)
 * - GMAIL_SMTP: S4에서 nodemailer 연동 + RS_SMTP_ENABLED 게이트.
 *   그 전까지는 구성 오류로 거부된다 (평문 fallback 금지 — RS-T18).
 *
 * 전송은 "1회"만 호출된다 (PLAN §5.2 — 자동 재시도 없음).
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  buildTestMessage,
  serializeEml,
  type TestMessage,
} from "@rs-dots/core";

export type TestDoubleMode = "accept" | "reject" | "ambiguous" | "crash";

export interface SendRequest {
  requestId: string;
  target: string;
  fixtureContent: string;
  messageIdUuid: string;
}

export type SendOutcome =
  | { kind: "accepted"; messageId: string; responseCode: string }
  | { kind: "rejected"; responseCode: string; errorCategory: string }
  | { kind: "unknown"; errorCategory: string }
  | { kind: "crashed" };

export interface Transport {
  readonly mode: "TEST_DOUBLE" | "GMAIL_SMTP";
  send(req: SendRequest): Promise<SendOutcome>;
}

const OUTBOX_DIR = join("/data", "smtp-outbox");

/** Message-ID sanitization — 파일명 사용 금지 문자 제거. */
function safeFileName(messageId: string): string {
  return messageId.replace(/[^A-Za-z0-9._@-]/g, "_");
}

export class TestDoubleTransport implements Transport {
  readonly mode = "TEST_DOUBLE" as const;
  private readonly faultMode: TestDoubleMode;

  constructor(faultMode: TestDoubleMode = "accept") {
    this.faultMode = faultMode;
  }

  async send(req: SendRequest): Promise<SendOutcome> {
    // 메시지 구성 (규칙은 core message.ts — RS-T20)
    const message: TestMessage = buildTestMessage({
      requestId: req.requestId,
      target: req.target,
      fixtureContent: req.fixtureContent,
      messageIdUuid: req.messageIdUuid,
    });
    switch (this.faultMode) {
      case "crash":
        // 결과 미기록 — 행은 SENDING 유지 → reaper가 DELIVERY_UNKNOWN 회수
        return { kind: "crashed" };
      case "reject":
        return { kind: "rejected", responseCode: "550 5.0.0 (test-double reject)", errorCategory: "rejected" };
      case "ambiguous":
        return { kind: "unknown", errorCategory: "ambiguous" };
      case "accept":
      default:
        break;
    }
    // accept: outbox 캡처 후 접수 확인
    try {
      mkdirSync(OUTBOX_DIR, { recursive: true });
      writeFileSync(
        join(OUTBOX_DIR, `${safeFileName(message.message_id)}.eml`),
        serializeEml(message, new Date().toUTCString()),
        "utf8"
      );
    } catch {
      // 캡처 실패가 접수 판정을 바꾸지 않는다 (증거 보존 best-effort — 로그는 호출 측)
    }
    return {
      kind: "accepted",
      messageId: message.message_id,
      responseCode: "250 2.0.0 OK (test-double)",
    };
  }
}

/**
 * transport 팩토리 — 모드 선택.
 * GMAIL_SMTP는 S4(SMTP 게이트) 전까지 구성 오류로 거부:
 * "실발송 비활성"이 기본 동작이다 (RS-T18 — 평문 fallback 금지).
 */
export function createTransport(opts: {
  mode: "TEST_DOUBLE" | "GMAIL_SMTP";
  testDoubleMode?: TestDoubleMode;
  smtpEnabled?: boolean;
}): Transport | { configError: string } {
  if (opts.mode === "GMAIL_SMTP") {
    return {
      configError:
        "GMAIL_SMTP 모드는 RS-D3 S4(SMTP 게이트) 전까지 비활성입니다 — RS_SMTP_ENABLED 정책 확인 (.env).",
    };
  }
  return new TestDoubleTransport(opts.testDoubleMode ?? "accept");
}