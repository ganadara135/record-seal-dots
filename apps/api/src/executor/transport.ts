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
import nodemailer from "nodemailer";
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

/** Message-ID sanitization — 파일명 사용 금지 문자 제거. */
function safeFileName(messageId: string): string {
  return messageId.replace(/[^A-Za-z0-9._@-]/g, "_");
}

export class TestDoubleTransport implements Transport {
  readonly mode = "TEST_DOUBLE" as const;
  private readonly faultMode: TestDoubleMode;
  private readonly outboxDir: string;

  constructor(faultMode: TestDoubleMode = "accept", outboxDir?: string) {
    this.faultMode = faultMode;
    // outboxDir 주입 가능 — 단위시험은 임시 디렉터리 사용 (호스트 /data 오염 방지)
    this.outboxDir = outboxDir ?? join("/data", "smtp-outbox");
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
      mkdirSync(this.outboxDir, { recursive: true });
      writeFileSync(
        join(this.outboxDir, `${safeFileName(message.message_id)}.eml`),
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
 * GMAIL_SMTP transport (RS-D3 S4, 계획서 §4.6) — nodemailer.
 *
 * 안전 원칙 (RS-T18 / PLAN §12):
 * - 생성은 팩토리의 게이트를 통과한 경우만 (RS_SMTP_ENABLED=true + 자격증명).
 * - TLS 필수: secure(port 465) 또는 requireTLS(587) — **평문 fallback 금지**.
 * - 오분류 방지: 확정 거절(EAUTH/EENVELOPE 등)=rejected, 타임아웃/모호=unknown
 *   (DELIVERY_UNKNOWN 수렴 — 자동 재시도 없음).
 * - 실제 발송 시나리오(D5)는 사용자 승인 후 별도 — 기본 경로는 TEST_DOUBLE.
 */
export interface GmailTransportOptions {
  host: string;
  port: number;
  user: string;
  pass: string;
}

/** nodemailer 에러 코드 → 확정 거절(acceptance 전 실패) 판정 집합. */
const DEFINITE_REJECT_CODES = new Set([
  "EAUTH", // 인증 실패 — 접수 전 확정 거절
  "EENVELOPE", // 수신처 거부 — 확정
  "EINVALIDRECIPIENT",
  "EENVELOPETOOMANYRECIPIENTS",
]);

export class GmailTransport implements Transport {
  readonly mode = "GMAIL_SMTP" as const;
  private readonly transporter: ReturnType<typeof nodemailer.createTransport>;

  constructor(opts: GmailTransportOptions) {
    this.transporter = nodemailer.createTransport({
      host: opts.host,
      port: opts.port,
      // 평문 fallback 금지 — 465면 즉시 TLS, 그 외 STARTTLS 요구
      secure: opts.port === 465,
      requireTLS: opts.port !== 465,
      auth: { user: opts.user, pass: opts.pass },
      connectionTimeout: 15_000,
      greetingTimeout: 15_000,
      socketTimeout: 30_000,
    });
  }

  async send(req: SendRequest): Promise<SendOutcome> {
    const message: TestMessage = buildTestMessage({
      requestId: req.requestId,
      target: req.target,
      fixtureContent: req.fixtureContent,
      messageIdUuid: req.messageIdUuid,
    });
    try {
      const info = await this.transporter.sendMail({
        from: message.from,
        to: message.to,
        subject: message.subject,
        messageId: message.message_id,
        text: message.body,
      });
      // 접수 확인 — nodemailer sendMail resolve = SMTP 서버가 메시지를 접수한
      // 경우만(DATA 완료 + 250). EXECUTED/accepted_at 기록의 조건이 된다
      // (worker recordSendOutcome accepted 분기 — 감사 증거).
      // responseCode = 실제 서버 응답 원문(smtp_response_code 열, RS-T21 대조
      // 증거) — 하드코딩 금지. Message-ID는 our 값 재사용(서버가 발급하지 않는
      // 헤더를 우리가 설정 — 증거 일관성).
      const rawResponse = typeof info.response === "string" ? info.response.trim() : "";
      return {
        kind: "accepted",
        messageId: message.message_id,
        responseCode: rawResponse === "" ? "250 accepted (gmail-smtp, no response text)" : rawResponse,
      };
    } catch (err) {
      const code =
        typeof err === "object" && err !== null && "code" in err
          ? String((err as { code: unknown }).code)
          : "EUNKNOWN";
      if (DEFINITE_REJECT_CODES.has(code)) {
        return { kind: "rejected", responseCode: code, errorCategory: code.toLowerCase() };
      }
      // 타임아웃/연결 끊김/미 분류 — 접수 여부 불명 → DELIVERY_UNKNOWN 수렴
      return { kind: "unknown", errorCategory: code.toLowerCase() };
    }
  }
}

/**
 * transport 팩토리 — 모드 선택 + GMAIL_SMTP 게이트 (RS-T18).
 * 게이트 실패는 {configError} 반환 — worker는 발송권 소모 없이
 * READY→FAILED(failForConfig)로 정직 종단시킨다 (SMTP 호출 0건).
 */
export function createTransport(opts: {
  mode: "TEST_DOUBLE" | "GMAIL_SMTP";
  testDoubleMode?: TestDoubleMode | undefined;
  smtpEnabled?: boolean | undefined;
  gmail?: GmailTransportOptions | undefined;
}): Transport | { configError: string } {
  if (opts.mode === "GMAIL_SMTP") {
    if (opts.smtpEnabled !== true) {
      return {
        configError:
          "RS_SMTP_ENABLED=false — 실발송 비활성(기본). D5 승인 전에는 GMAIL_SMTP 발송 불가 (RS-T18).",
      };
    }
    const g = opts.gmail;
    if (g === undefined || g.host === "" || g.user === "" || g.pass === "") {
      return {
        configError:
          "GMAIL_SMTP 자격증명 불완전(RS_SMTP_HOST/USER/PASS) — 평문 fallback 없이 거부 (RS-T18).",
      };
    }
    return new GmailTransport(g);
  }
  return new TestDoubleTransport(opts.testDoubleMode ?? "accept");
}