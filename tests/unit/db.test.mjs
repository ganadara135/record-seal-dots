import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RecordStore } from "../../dist/db.js";

function withTempStore(t, fn) {
  const dir = mkdtempSync(join(tmpdir(), "rs-dots-test-"));
  const store = new RecordStore(join(dir, "test.db"));
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return store;
}

test("RecordStore: 생성/조회/미존재/개수", (t) => {
  const store = withTempStore(t);
  const created = store.createTestRecord({
    record_id: "r1",
    label: "unit fixture",
    created_at: "2026-01-01T00:00:00.000Z",
    source: "test",
  });
  assert.equal(created.record_id, "r1");

  const found = store.getTestRecord("r1");
  assert.equal(found?.label, "unit fixture");
  assert.equal(found?.created_at, "2026-01-01T00:00:00.000Z");

  assert.equal(store.getTestRecord("missing"), null);
  assert.equal(store.countTestRecords(), 1);
  store.ping();
});

test("RecordStore: 프로세스 재시작 후에도 영속", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "rs-dots-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dbPath = join(dir, "persist.db");

  // Windows에서는 파일 핸들이 닫힌 후에만 디렉터리 삭제가 가능하므로
  // close를 테스트 본문(finally)에서 먼저 수행한다.
  const first = new RecordStore(dbPath);
  try {
    first.createTestRecord({
      record_id: "persist-1",
      label: "after restart",
      created_at: "2026-01-01T00:00:00.000Z",
      source: "test",
    });
  } finally {
    first.close();
  }

  const second = new RecordStore(dbPath);
  try {
    assert.equal(second.getTestRecord("persist-1")?.label, "after restart");
  } finally {
    second.close();
  }
});

test("RecordStore: MCP 호출 로그 기록/조회", (t) => {
  const store = withTempStore(t);
  store.logMcpCall({
    ts: "2026-01-01T00:00:00.000Z",
    session_id: "abcd1234",
    tool_name: "rs_ping",
    ok: true,
    error: null,
    record_id: null,
    duration_ms: 1.5,
  });
  store.logMcpCall({
    ts: "2026-01-01T00:00:01.000Z",
    session_id: null,
    tool_name: "rs_get_test_record",
    ok: false,
    error: "record_not_found",
    record_id: null,
    duration_ms: 0.5,
  });
  const recent = store.recentMcpCalls(10);
  assert.equal(recent.length, 2);
  // 최신 순서
  assert.equal(recent[0]?.tool_name, "rs_get_test_record");
  assert.equal(recent[0]?.ok, false);
  assert.equal(recent[0]?.error, "record_not_found");
  assert.equal(recent[1]?.tool_name, "rs_ping");
  assert.equal(recent[1]?.ok, true);
});