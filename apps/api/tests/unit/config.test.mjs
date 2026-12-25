import { test } from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../../dist/config.js";

const TEST_DB_URL = "postgres://rs_api:test@localhost:5432/rs_api";

test("loadConfig: 기본값", () => {
  const config = loadConfig({ DATABASE_URL: TEST_DB_URL });
  assert.equal(config.host, "0.0.0.0");
  assert.equal(config.port, 8787);
  assert.equal(config.databaseUrl, TEST_DB_URL);
  assert.equal(config.trustProxy, false);
  assert.equal(config.rateLimit.max, 300);
});

test("loadConfig: 환경 변수 반영", () => {
  const config = loadConfig({
    HOST: "127.0.0.1",
    PORT: "9000",
    DATABASE_URL: "postgres://rs_api:test@db:5432/rs_api",
    TRUST_PROXY: "true",
    RATE_LIMIT_MAX: "50",
    RATE_LIMIT_WINDOW_MS: "30000",
  });
  assert.equal(config.host, "127.0.0.1");
  assert.equal(config.port, 9000);
  assert.equal(config.databaseUrl, "postgres://rs_api:test@db:5432/rs_api");
  assert.equal(config.trustProxy, true);
  assert.equal(config.rateLimit.max, 50);
  assert.equal(config.rateLimit.timeWindowMs, 30000);
});

test("loadConfig: 잘못된 PORT 거부", () => {
  assert.throws(() => loadConfig({ DATABASE_URL: TEST_DB_URL, PORT: "abc" }), /PORT/);
  assert.throws(() => loadConfig({ DATABASE_URL: TEST_DB_URL, PORT: "0" }), /PORT/);
  assert.throws(() => loadConfig({ DATABASE_URL: TEST_DB_URL, PORT: "70000" }), /PORT/);
});

test("loadConfig: DATABASE_URL 없으면 거부 (S2부터 필수)", () => {
  assert.throws(() => loadConfig({}), /DATABASE_URL/);
  assert.throws(() => loadConfig({ DATABASE_URL: "  " }), /DATABASE_URL/);
});