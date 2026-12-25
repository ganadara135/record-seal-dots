#!/usr/bin/env node
/**
 * Keycloak realm `rs-d0` 부트스트랩 (idempotent — 매 기동 재실행 안전).
 *
 * 수행:
 *  1. admin 토큰 취득 (master realm, admin-cli, ROPC)
 *  2. realm 생성 (rs-d0-realm.json — 비밀 포함하지 않음)
 *  3. client scope 생성: rs.tools.read / rs.tools.write / rs.owner
 *  4. 클라이언트 생성/동기화:
 *     - rs-agent: public + PKCE S256 (ChatGPT MCP 커넥터 — redirect URI는 S5 실측 후 등록)
 *     - rs-owner: confidential (Owner Portal, D4)
 *     - rs-test-client: confidential + service account (권한 차단 통합시험 머신 토큰)
 *  5. 클라이언트 시크릿 주입 — 환경 변수에서 읽어서 사용, 절대 출력하지 않음
 *  6. audience mapper(rs-api) 부여, rs-test-client 스코프 배정(default: tools, optional: owner)
 *
 * 실행: compose one-shot 서비스(kc-bootstrap) — keycloak healthcheck 이후.
 * 실패 시: ROPC(admin-cli) 비활성 환경이면 kcadm.sh 폴백 필요 — PROGRESS 기록 참조.
 */

import { readFile } from "node:fs/promises";

const KC_INTERNAL = (process.env.KEYCLOAK_INTERNAL_URL ?? "http://keycloak:8080").replace(/\/$/, "");
const ADMIN_USER = process.env.KC_BOOTSTRAP_ADMIN_USERNAME ?? "admin";
const ADMIN_PASS = process.env.KC_BOOTSTRAP_ADMIN_PASSWORD;
const OWNER_SECRET = process.env.RS_OWNER_CLIENT_SECRET;
const TEST_SECRET = process.env.RS_TEST_CLIENT_SECRET;
const REALM = "rs-d0";
const AUDIENCE = "rs-api";

const scopeIds = new Map();

if (ADMIN_PASS === undefined || ADMIN_PASS === "") {
  console.error("KC_BOOTSTRAP_ADMIN_PASSWORD 가 필요합니다.");
  process.exit(2);
}
if (OWNER_SECRET === undefined || OWNER_SECRET === "") {
  console.error("RS_OWNER_CLIENT_SECRET 가 필요합니다.");
  process.exit(2);
}
if (TEST_SECRET === undefined || TEST_SECRET === "") {
  console.error("RS_TEST_CLIENT_SECRET 가 필요합니다.");
  process.exit(2);
}

let accessToken = "";

async function call(method, path, body) {
  return fetch(`${KC_INTERNAL}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${accessToken}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function getJson(path) {
  const res = await call("GET", path);
  const text = await res.text();
  return {
    status: res.status,
    json: text === "" ? undefined : JSON.parse(text),
    location: res.headers.get("location"),
  };
}

function idFromLocation(location) {
  if (location === null) {
    throw new Error("location 헤더가 없습니다.");
  }
  const parts = location.split("/");
  const last = parts[parts.length - 1];
  if (last === undefined || last === "") {
    throw new Error(`location에서 id를 추출할 수 없습니다: ${location}`);
  }
  return last;
}

async function ensureScopes() {
  const list = await getJson(`/admin/realms/${REALM}/client-scopes`);
  if (!list.json) {
    throw new Error(`client-scopes 조회 실패: ${list.status}`);
  }
  for (const name of ["rs.tools.read", "rs.tools.write", "rs.owner"]) {
    const found = list.json.find((s) => s.name === name);
    if (found !== undefined) {
      scopeIds.set(name, found.id);
      continue;
    }
    const cr = await call("POST", `/admin/realms/${REALM}/client-scopes`, {
      name,
      protocol: "openid-connect",
      description: name,
      attributes: {
        "include.in.token.scope": "true",
        "display.on.consent.screen": "false",
        "consent.screen.text": "",
      },
    });
    if (!cr.ok) {
      throw new Error(`client-scope ${name} 생성 실패: ${cr.status} ${(await cr.text()).slice(0, 200)}`);
    }
    scopeIds.set(name, idFromLocation(cr.headers.get("location")));
    console.log(`client-scope ${name} created`);
  }
}

async function ensureAudienceMapper(clientUuid) {
  const cur = await getJson(`/admin/realms/${REALM}/clients/${clientUuid}`);
  if (!cur.json) {
    throw new Error(`클라이언트 표현 조회 실패: ${cur.status}`);
  }
  const mapperName = `${AUDIENCE}-audience`;
  const mappers = cur.json.protocolMappers ?? [];
  // 이름 우선 확인 + config 형태 불일치 대비(재실행 idempotency)
  const has = mappers.some(
    (m) =>
      m.name === mapperName ||
      (m.protocol === "oidc-audience-mapper" &&
        m.config !== undefined &&
        m.config["included.client.audience"] === AUDIENCE)
  );
  if (has) {
    return;
  }
  const mr = await call("POST", `/admin/realms/${REALM}/clients/${clientUuid}/protocol-mappers/models`, {
    name: mapperName,
    protocol: "openid-connect",
    protocolMapper: "oidc-audience-mapper",
    config: {
      "included.client.audience": AUDIENCE,
      "access.token.claim": "true",
      "id.token.claim": "false",
    },
  });
  if (mr.status === 409) {
    // 이미 존재(경합/이전 실행 잔여) — 성공으로 취급
    console.log(`audience mapper(${AUDIENCE}) already exists`);
    return;
  }
  if (!mr.ok) {
    throw new Error(`audience mapper 생성 실패: ${mr.status} ${(await mr.text()).slice(0, 200)}`);
  }
  console.log(`audience mapper(${AUDIENCE}) added`);
}

async function upsertClient(def, secret, defaultScopes, optionalScopes) {
  const search = await getJson(`/admin/realms/${REALM}/clients?clientId=${encodeURIComponent(def.clientId)}`);
  const list = search.json ?? [];
  let clientUuid;
  if (list.length === 0) {
    const cr = await call("POST", `/admin/realms/${REALM}/clients`, def);
    if (!cr.ok) {
      throw new Error(`client ${def.clientId} 생성 실패: ${cr.status} ${(await cr.text()).slice(0, 300)}`);
    }
    clientUuid = idFromLocation(cr.headers.get("location"));
    console.log(`client ${def.clientId} created`);
  } else {
    clientUuid = list[0].id;
    console.log(`client ${def.clientId} exists (sync)`);
  }

  // 현재 표현 조회 → 시크릿/필드 동기화 (PUT은 전체 교체 의미론)
  const cur = await getJson(`/admin/realms/${REALM}/clients/${clientUuid}`);
  if (cur.json === undefined) {
    throw new Error(`클라이언트 표현 조회 실패 ${def.clientId}: ${cur.status}`);
  }
  const rep = cur.json;
  if (secret !== undefined && rep.secret !== secret) {
    rep.secret = secret;
  }
  rep.enabled = def.enabled;
  rep.publicClient = def.publicClient;
  rep.standardFlowEnabled = def.standardFlowEnabled ?? false;
  rep.serviceAccountsEnabled = def.serviceAccountsEnabled ?? false;
  rep.directAccessGrantsEnabled = def.directAccessGrantsEnabled ?? false;
  rep.redirectUris = def.redirectUris ?? [];
  rep.attributes = { ...(rep.attributes ?? {}), ...(def.attributes ?? {}) };
  const ur = await call("PUT", `/admin/realms/${REALM}/clients/${clientUuid}`, rep);
  if (!ur.ok) {
    throw new Error(`client ${def.clientId} 동기화 실패: ${ur.status} ${(await ur.text()).slice(0, 300)}`);
  }

  // Default scope 동기화: 요청 배정 + 초과분 제거.
  // (Keycloak default client scope는 토큰에 항상 포함된다 — rs-test-client는
  //  scope 요청 기반 발급을 원하므로 default를 비운다. I-3 격리 시험 전제.)
  const curDefaults = await getJson(`/admin/realms/${REALM}/clients/${clientUuid}/default-client-scopes`);
  const currentDefaults = curDefaults.json ?? [];
  const desiredIds = new Set(defaultScopes.map((n) => scopeIds.get(n)));
  for (const s of currentDefaults) {
    if (!desiredIds.has(s.id)) {
      const dr = await call(
        "DELETE",
        `/admin/realms/${REALM}/clients/${clientUuid}/default-client-scopes/${s.id}`
      );
      if (!dr.ok) {
        throw new Error(`default scope 제거 실패 ${s.name ?? s.id}: ${dr.status}`);
      }
    }
  }
  for (const name of defaultScopes) {
    const id = scopeIds.get(name);
    if (id === undefined) {
      throw new Error(`scope id 미확인: ${name}`);
    }
    const ar = await call("PUT", `/admin/realms/${REALM}/clients/${clientUuid}/default-client-scopes/${id}`);
    if (!ar.ok) {
      throw new Error(`default scope 배정 실패 ${name}: ${ar.status}`);
    }
  }
  // Optional scope 배정 (additive — 이미 배정분은 PUT no-op)
  for (const name of optionalScopes) {
    const id = scopeIds.get(name);
    if (id === undefined) {
      throw new Error(`scope id 미확인: ${name}`);
    }
    const ar = await call("PUT", `/admin/realms/${REALM}/clients/${clientUuid}/optional-client-scopes/${id}`);
    if (!ar.ok) {
      throw new Error(`optional scope 배정 실패 ${name}: ${ar.status}`);
    }
  }
  return clientUuid;
}

async function main() {
  // 1. admin 토큰 (ROPC)
  const tokRes = await fetch(`${KC_INTERNAL}/realms/master/protocol/openid-connect/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "password",
      client_id: "admin-cli",
      username: ADMIN_USER,
      password: ADMIN_PASS,
    }),
  });
  if (!tokRes.ok) {
    const text = await tokRes.text();
    throw new Error(
      `admin 토큰 취득 실패 (${tokRes.status}): ${text.slice(0, 200)} — ROPC 비활성 환경이면 kcadm.sh 폴백 필요`
    );
  }
  accessToken = (await tokRes.json()).access_token;

  // 2. realm
  const realmDef = JSON.parse(
    await readFile(new URL("./rs-d0-realm.json", import.meta.url), "utf8")
  );
  const realmCheck = await call("GET", `/admin/realms/${REALM}`);
  if (realmCheck.status === 404) {
    const created = await call("POST", "/admin/realms", realmDef);
    if (!created.ok) {
      throw new Error(`realm 생성 실패: ${created.status} ${(await created.text()).slice(0, 300)}`);
    }
    console.log(`realm ${REALM} created`);
  } else if (!realmCheck.ok) {
    throw new Error(`realm 확인 실패: ${realmCheck.status}`);
  } else {
    console.log(`realm ${REALM} exists`);
  }

  // 3. client scopes
  await ensureScopes();

  // 4~6. clients + mapper + scope 배정
  const rsAgentUuid = await upsertClient(
    {
      clientId: "rs-agent",
      name: "ChatGPT MCP Connector",
      description: "ChatGPT 커스텀 MCP 커넥터 (S5 재등록 시 redirect URI 추가)",
      enabled: true,
      publicClient: true,
      standardFlowEnabled: true,
      directAccessGrantsEnabled: false,
      serviceAccountsEnabled: false,
      redirectUris: [],
      attributes: { "pkce.code.challenge.method": "S256" },
    },
    undefined,
    [],
    ["rs.tools.read", "rs.tools.write"]
  );
  await ensureAudienceMapper(rsAgentUuid);

  const rsOwnerUuid = await upsertClient(
    {
      clientId: "rs-owner",
      name: "Owner Portal",
      description: "Owner Portal 로그인 (D4)",
      enabled: true,
      publicClient: false,
      standardFlowEnabled: true,
      directAccessGrantsEnabled: false,
      serviceAccountsEnabled: false,
      redirectUris: [],
    },
    OWNER_SECRET,
    ["rs.owner"],
    []
  );
  await ensureAudienceMapper(rsOwnerUuid);

  // rs-test-client: default 스코프 없음 — scope 파라미터로 요청한 스코프만 발급.
  // (default가 있으면 항상 토큰에 포함되어 owner 전용 토큰 시험(I-3)이 격리되지 않는다.)
  const rsTestUuid = await upsertClient(
    {
      clientId: "rs-test-client",
      name: "Integration Test Client",
      description: "권한 차단 통합시험용 머신 토큰 (client_credentials, 요청 기반 scope)",
      enabled: true,
      publicClient: false,
      standardFlowEnabled: false,
      directAccessGrantsEnabled: false,
      serviceAccountsEnabled: true,
      redirectUris: [],
    },
    TEST_SECRET,
    [],
    ["rs.tools.read", "rs.tools.write", "rs.owner"]
  );
  await ensureAudienceMapper(rsTestUuid);

  console.log("kc-bootstrap complete (realm, client scopes, clients, audience mappers)");
}

main().catch((err) => {
  console.error("kc-bootstrap failed:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});