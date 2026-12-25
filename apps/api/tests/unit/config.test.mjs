import { test } from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../../dist/config.js";

const TEST_DB_URL = "postgres://rs_api:test@localhost:5432/rs_api";
const TEST_KC_ISSUER = "http://keycloak:8080/realms/rs-d0";

test("loadConfig: 기본값", () => {
  const config = loadConfig({ DATABASE_URL: TEST_DB_URL, KEYCLOAK_ISSUER: TEST_KC_ISSUER });
  assert.equal(config.host, "0.0.0.0");
  assert.equal(config.port, 8787);
  assert.equal(config.databaseUrl, TEST_DB_URL);
  assert.equal(config.keycloakIssuer, TEST_KC_ISSUER);
  assert.equal(config.jwksUrl, `${TEST_KC_ISSUER}/protocol/openid-connect/certs`);
  assert.equal(config.rsApiAudience, "rs-api");
  assert.equal(config.rsPublicBaseUrl, "http://127.0.0.1:8787");
  // canonical resource 기본값 = 공개 base + /mcp
  assert.equal(config.rsResourceUrl, "http://127.0.0.1:8787/mcp");
  assert.equal(config.trustProxy, false);
  assert.equal(config.rateLimit.max, 300);
});

test("loadConfig: 환경 변수 반영", () => {
  const config = loadConfig({
    HOST: "127.0.0.1",
    PORT: "9000",
    DATABASE_URL: "postgres://rs_api:test@db:5432/rs_api",
    KEYCLOAK_ISSUER: "https://auth.example.test/realms/rs-d0/",
    KEYCLOAK_JWKS_URL: "http://keycloak:8080/realms/rs-d0/protocol/openid-connect/certs",
    RS_API_AUDIENCE: "custom-aud",
    RS_PUBLIC_BASE_URL: "https://mcp.example.test",
    RS_RESOURCE_URL: "https://mcp.example.test/custom",
    TRUST_PROXY: "true",
    RATE_LIMIT_MAX: "50",
    RATE_LIMIT_WINDOW_MS: "30000",
  });
  assert.equal(config.host, "127.0.0.1");
  assert.equal(config.port, 9000);
  assert.equal(config.databaseUrl, "postgres://rs_api:test@db:5432/rs_api");
  // issuer 끝 슬래시 제거
  assert.equal(config.keycloakIssuer, "https://auth.example.test/realms/rs-d0");
  // JWKS URL은 별도 지정이 우선 (S5 split-horizon)
  assert.equal(
    config.jwksUrl,
    "http://keycloak:8080/realms/rs-d0/protocol/openid-connect/certs"
  );
  assert.equal(config.rsApiAudience, "custom-aud");
  assert.equal(config.rsPublicBaseUrl, "https://mcp.example.test");
  assert.equal(config.rsResourceUrl, "https://mcp.example.test/custom");
  assert.equal(config.trustProxy, true);
  assert.equal(config.rateLimit.max, 50);
  assert.equal(config.rateLimit.timeWindowMs, 30000);
});

test("loadConfig: 잘못된 PORT 거부", () => {
  const base = { DATABASE_URL: TEST_DB_URL, KEYCLOAK_ISSUER: TEST_KC_ISSUER };
  assert.throws(() => loadConfig({ ...base, PORT: "abc" }), /PORT/);
  assert.throws(() => loadConfig({ ...base, PORT: "0" }), /PORT/);
  assert.throws(() => loadConfig({ ...base, PORT: "70000" }), /PORT/);
});

test("loadConfig: 필수 환경 변수 누락 거부 (S2/S3부터)", () => {
  assert.throws(() => loadConfig({}), /KEYCLOAK_ISSUER/);
  assert.throws(() => loadConfig({ KEYCLOAK_ISSUER: TEST_KC_ISSUER }), /DATABASE_URL/);
  assert.throws(() => loadConfig({ DATABASE_URL: TEST_DB_URL, KEYCLOAK_ISSUER: "  " }), /KEYCLOAK_ISSUER/);
});