import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createTransport,
  TestDoubleTransport,
  GmailTransport,
} from "../../dist/executor/transport.js";

const REQ = {
  requestId: "9a8b7c6d-5e4f-3a2b-1c0d-9e8f7a6b5c4d",
  target: "k.cod.hack@gmail.com",
  fixtureContent: "고정 fixture 본문 (비민감)",
  messageIdUuid: "11111111-2222-4333-8444-555555555555",
};

/* ---------- 팩토리 게이트 매트릭스 (RS-T18) ---------- */

test("createTransport: 기본 TEST_DOUBLE → TestDoubleTransport", () => {
  const t = createTransport({ mode: "TEST_DOUBLE" });
  assert.ok(t instanceof TestDoubleTransport);
  assert.equal(t.mode, "TEST_DOUBLE");
});

test("createTransport: GMAIL_SMTP + 미활성(기본) → configError (RS-T18)", () => {
  const t = createTransport({ mode: "GMAIL_SMTP", smtpEnabled: false });
  assert.ok("configError" in t, "configError여야 함");
  assert.match(t.configError, /RS_SMTP_ENABLED/);
});

test("createTransport: GMAIL_SMTP + smtpEnabled 미지정 → configError", () => {
  const t = createTransport({ mode: "GMAIL_SMTP" });
  assert.ok("configError" in t);
});

test("createTransport: GMAIL_SMTP + 활성이나 자격증명 불완전 → configError (평문 fallback 금지)", () => {
  for (const gmail of [
    undefined,
    { host: "", port: 587, user: "u", pass: "p" },
    { host: "smtp.example.test", port: 587, user: "", pass: "p" },
    { host: "smtp.example.test", port: 587, user: "u", pass: "" },
  ]) {
    const t = createTransport({ mode: "GMAIL_SMTP", smtpEnabled: true, gmail });
    assert.ok("configError" in t, `configError여야 함: ${JSON.stringify(gmail)}`);
    assert.match(t.configError, /자격증명|불완전/);
  }
});

test("createTransport: GMAIL_SMTP + 활성 + 자격증명 → GmailTransport (lazy — 연결 없음)", () => {
  const t = createTransport({
    mode: "GMAIL_SMTP",
    smtpEnabled: true,
    gmail: { host: "smtp.example.test", port: 587, user: "u", pass: "p" },
  });
  assert.ok(t instanceof GmailTransport);
  assert.equal(t.mode, "GMAIL_SMTP");
});

/* ---------- TEST_DOUBLE 결함 주입 (RS-T19) ---------- */

test("TestDoubleTransport: reject → rejected outcome", async () => {
  const t = new TestDoubleTransport("reject");
  const o = await t.send(REQ);
  assert.equal(o.kind, "rejected");
});

test("TestDoubleTransport: ambiguous → unknown outcome", async () => {
  const t = new TestDoubleTransport("ambiguous");
  const o = await t.send(REQ);
  assert.equal(o.kind, "unknown");
  assert.equal(o.errorCategory, "ambiguous");
});

test("TestDoubleTransport: crash → crashed outcome (outbox 기록 없음)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rs-outbox-"));
  try {
    const t = new TestDoubleTransport("crash", dir);
    const o = await t.send(REQ);
    assert.equal(o.kind, "crashed");
    assert.equal(readdirSync(dir).length, 0, "crash는 파일을 남기면 안 됨");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("TestDoubleTransport: accept → accepted + outbox .eml 캡처", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rs-outbox-"));
  try {
    const t = new TestDoubleTransport("accept", dir);
    const o = await t.send(REQ);
    assert.equal(o.kind, "accepted");
    assert.match(o.messageId, /^<11111111-2222-4333-8444-555555555555@record-seal\.test>$/);
    const files = readdirSync(dir);
    assert.equal(files.length, 1);
    const eml = readFileSync(join(dir, files[0]), "utf8");
    assert.ok(eml.includes(`To: ${REQ.target}\r\n`));
    assert.ok(!eml.includes("Cc:") && !eml.includes("Bcc:"));
    assert.ok(eml.includes(REQ.fixtureContent), "본문 == fixture 원문");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("TestDoubleTransport: CRLF target → 헤더 인젝션 거부 (throw)", async () => {
  const t = new TestDoubleTransport("accept");
  await assert.rejects(() =>
    t.send({ ...REQ, target: "k.cod.hack@gmail.com\r\nBcc: ev@il.test" })
  );
});