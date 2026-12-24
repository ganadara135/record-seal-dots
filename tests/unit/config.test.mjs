import { test } from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../../dist/config.js";

test("loadConfig: 기본값", () => {
  const config = loadConfig({});
  assert.equal(config.host, "0.0.0.0");
  assert.equal(config.port, 8787);
  assert.equal(config.dbPath, "./data/record-seal-dots.db");
  assert.equal(config.trustProxy, false);
  assert.equal(config.rateLimit.max, 300);
});

test("loadConfig: 환경 변수 반영", () => {
  const config = loadConfig({
    HOST: "127.0.0.1",
    PORT: "9000",
    DB_PATH: "/tmp/x.db",
    TRUST_PROXY: "true",
    RATE_LIMIT_MAX: "50",
    RATE_LIMIT_WINDOW_MS: "30000",
  });
  assert.equal(config.host, "127.0.0.1");
  assert.equal(config.port, 9000);
  assert.equal(config.dbPath, "/tmp/x.db");
  assert.equal(config.trustProxy, true);
  assert.equal(config.rateLimit.max, 50);
  assert.equal(config.rateLimit.timeWindowMs, 30000);
});

test("loadConfig: 잘못된 PORT 거부", () => {
  assert.throws(() => loadConfig({ PORT: "abc" }), /PORT/);
  assert.throws(() => loadConfig({ PORT: "0" }), /PORT/);
  assert.throws(() => loadConfig({ PORT: "70000" }), /PORT/);
});