import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MESSAGE_FROM,
  MESSAGE_ID_DOMAIN,
  buildMessageId,
  buildSubject,
  buildTestMessage,
  serializeEml,
} from "../dist/index.js";

const REQ_ID = "9a8b7c6d-5e4f-3a2b-1c0d-9e8f7a6b5c4d";
const FIXTURE_CONTENT =
  "제한 등급 테스트 문구 — 고정 fixture, 외부 공개 금지, 실제 비밀 포함하지 않음. (비민감 테스트 데이터)";

/* ---------- 메시지 구성 규칙 (RS-T20) ---------- */

test("buildTestMessage: 단일 수신처 + 본문==fixture 원문 + 구조 고정", () => {
  const msg = buildTestMessage({
    requestId: REQ_ID,
    target: "k.cod.hack@gmail.com",
    fixtureContent: FIXTURE_CONTENT,
    messageIdUuid: "11111111-2222-4333-8444-555555555555",
  });
  assert.equal(msg.from, MESSAGE_FROM);
  assert.equal(msg.to, "k.cod.hack@gmail.com");
  assert.equal(msg.body, FIXTURE_CONTENT, "본문은 fixture 원문 그대로");
  assert.equal(msg.message_id, `<11111111-2222-4333-8444-555555555555@${MESSAGE_ID_DOMAIN}>`);
  // 첨부·다중 수신 통로 부재 (구조 검증)
  assert.deepEqual(Object.keys(msg).sort(), ["body", "from", "message_id", "subject", "to"]);
});

test("buildSubject: [Record Seal D3] + request_id 8자리 축약", () => {
  assert.equal(buildSubject(REQ_ID), "[Record Seal D3] test email send 9a8b7c6d");
});

test("buildMessageId: 요청별 고유 형식 <uuid@record-seal.test>", () => {
  const a = buildMessageId("aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee");
  const b = buildMessageId("11111111-2222-4333-8444-555555555555");
  assert.notEqual(a, b);
  assert.match(a, /^<[0-9a-f-]{36}@record-seal\.test>$/);
});

test("헤더 인젝션 차단: target/requestId의 CRLF·제어문자 거부", () => {
  const base = {
    requestId: REQ_ID,
    target: "k.cod.hack@gmail.com",
    fixtureContent: "x",
    messageIdUuid: "11111111-2222-4333-8444-555555555555",
  };
  assert.throws(() => buildTestMessage({ ...base, target: "a@b.c\r\nBcc: ev@il.com" }));
  assert.throws(() => buildTestMessage({ ...base, target: "a@b.c\nX-Hdr: 1" }));
  assert.throws(() => buildTestMessage({ ...base, target: "  " }));
  assert.throws(() => buildTestMessage({ ...base, requestId: "r\x00q" }));
  assert.throws(() => buildMessageId("u\x00id"));
});

/* ---------- .eml 직렬화 (outbox 캡처) ---------- */

test("serializeEml: CRLF 줄-ending + CC/BCC/Reply-To 헤더 없음 + 본문 말미", () => {
  const msg = buildTestMessage({
    requestId: REQ_ID,
    target: "k.cod.hack@gmail.com",
    fixtureContent: FIXTURE_CONTENT,
    messageIdUuid: "11111111-2222-4333-8444-555555555555",
  });
  const eml = serializeEml(msg, "Fri, 26 Dec 2026 00:00:00 +0000");
  assert.ok(eml.includes("\r\n"), "CRLF 줄-ending");
  assert.ok(eml.startsWith("From: Record Seal Test <record-seal@localhost>\r\n"));
  assert.ok(eml.includes("To: k.cod.hack@gmail.com\r\n"));
  assert.ok(eml.includes(`Message-ID: <11111111-2222-4333-8444-555555555555@${MESSAGE_ID_DOMAIN}>\r\n`));
  // RS-T20: CC/BCC/Reply-To/첨부 헤더 부재
  for (const bad of ["Cc:", "Bcc:", "Reply-To:", "Content-Disposition", "attachment"]) {
    assert.ok(!eml.includes(bad), `헤더 누출: ${bad}`);
  }
  // 본문은 빈 줄 이후 말미
  const parts = eml.split("\r\n\r\n");
  assert.equal(parts.length, 2, "본문 내 빈 줄로 분할되면 안 됨 (fixture 1줄)");
  assert.equal(parts[1], FIXTURE_CONTENT);
});

test("serializeEml: Date 헤더 인젝션 거부", () => {
  const msg = buildTestMessage({
    requestId: REQ_ID,
    target: "a@b.cz",
    fixtureContent: "x",
    messageIdUuid: "11111111-2222-4333-8444-555555555555",
  });
  assert.throws(() => serializeEml(msg, "d\r\nBcc: x@y.z"));
});