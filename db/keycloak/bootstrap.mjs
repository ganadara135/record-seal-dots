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
 *     - rs-owner: public + PKCE S256 + webOrigins "+" (Owner Portal 브라우저 로그인 —
 *       RS-D4 S2 confidential→public 전환. 브라우저 SPA는 client_secret 보관 불가,
 *       token endpoint CORS는 webOrigins에서 파생된 origin으로 허용)
 *     - rs-agent-web: public + PKCE S256 (Agent Web Portal — RS-D4 S3, 경로 B 대체 접점)
 *     - rs-test-client: confidential + service account (권한 차단 통합시험 머신 토큰)
 *     - rs-second-client: confidential + service account (이원화 격리 통합시험 제2
 *       principal — RS-D4 S3. RS_SECOND_CLIENT_SECRET 미설정 시 생략 + 경고)
 *  5. 클라이언트 시크릿 주입 — 환경 변수에서 읽어서 사용, 절대 출력하지 않음
 *  6. audience mapper(rs-api) 부여, rs-test-client 스코프 배정(default: tools, optional: owner)
 *  7. MCP 커넥터(DCR) 호환 (S5 실측 + CoDNA/Keycloak 공식 문서 검증 방식):
 *     - "openid" client scope 생성 (MCP 클라이언트가 DCR scope 필드에 openid를
 *       포함 요청하나 Keycloak은 기본 거부 — Allowed Client Scopes 허용 목록용)
 *     - rs.tools.read/write/owner client scope에 audience mapper(rs-api) 부여
 *       (DCR로 생성된 클라이언트는 rs-agent가 아니라 새 클라이언트이므로,
 *        토큰 aud=rs-api 는 스코프 mapper에서 나와야 api 검증 통과)
 *     - discovery 광고 축소(include.in.openid.provider.metadata=false) —
 *       service_account 등 익명 등록 불가 스코프 요청 차단 (best-effort)
 *
 * 실행: compose one-shot 서비스(kc-bootstrap) — keycloak healthcheck 이후.
 * 실패 시: ROPC(admin-cli) 비활성 환경이면 kcadm.sh 폴백 필요 — PROGRESS 기록 참조.
 */

import { readFile } from "node:fs/promises";

const KC_INTERNAL = (process.env.KEYCLOAK_INTERNAL_URL ?? "http://keycloak:8080").replace(/\/$/, "");
const ADMIN_USER = process.env.KC_BOOTSTRAP_ADMIN_USERNAME ?? "admin";
const ADMIN_PASS = process.env.KC_BOOTSTRAP_ADMIN_PASSWORD;
/** RS-D4 S2: rs-owner public 전환으로 시크릿 미사용 — .env/compose 호환을 위해 존재 확인만 유지. */
const OWNER_SECRET = process.env.RS_OWNER_CLIENT_SECRET;
const TEST_SECRET = process.env.RS_TEST_CLIENT_SECRET;
/** RS-D4 S3: 이원화 격리 시험 클라이언트 — 미설정 시 rs-second-client 생성 생략 (경고). */
const SECOND_SECRET = process.env.RS_SECOND_CLIENT_SECRET;
const REALM = "rs-d0";
const AUDIENCE = "rs-api";

/** MCP 클라이언트 DCR 호환용 (ChatGPT/Claude/Codex가 scope 필드에 포함 요청). */
const OPENID_SCOPE = "openid";

/**
 * discovery advertisement 축소 목록 — CoDNA 검증: 클라이언트가 advertised 스코프를
 * 일괄 요청하는 경우 익명 등록이 거부하는 service_account 등이 sign-in을 막는다.
 * include.in.openid.provider.metadata — Keycloak 26.8 문서화; 26.5에서는
 * best-effort 시도(무영향/실패 가능 — warn 로그만).
 */
const DISCOVERY_HIDE_SCOPES = [
  "roles",
  "web-origins",
  "organization",
  "service_account",
  "acr",
  "address",
  "phone",
  "basic",
  "microprofile-jwt",
  "acl",
];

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

/**
 * "basic" client scope id 해석 (RS-D4 수정 — Keycloak 26 동작).
 *
 * 배경: Keycloak 26.0부터 sub 클레임이 access token에 자동 포함되지 않는다 —
 * `basic` client scope의 oidc-sub-mapper("Subject (sub)")가 추가한다 (Red Hat
 * 26 업그레이드 가이드 §2.9.5). 서비스 계정은 예외(always sub) — 그래서
 * client_credentials 통합시험은 통과하고 브라우저(authorization code) 로그인만
 * sub가 없었다. Portal 클라이언트(rs-owner/rs-agent-web)의 default scopes에
 * basic이 빠져 있어 사용자 토큰에 sub 누락 → authSubject clientId 폴백 →
 * 클라이언트별 별도 principal → 위임 상호 비표시 (E-3 Scope 빈 목록).
 *
 * basic은 realm 내장(scope 없음=이상 상태) — 생성하지 않고 warn만.
 */
async function ensureBasicScopeId() {
  const list = await getJson(`/admin/realms/${REALM}/client-scopes`);
  const found = (list.json ?? []).find((s) => s.name === "basic");
  if (found === undefined) {
    console.warn("basic client-scope 없음 — 사용자 토큰 sub 누락 위험 (Keycloak 26 basic scope 확인 필요)");
    return;
  }
  scopeIds.set("basic", found.id);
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

/**
 * "openid" client scope 생성 (best-effort).
 * Keycloak은 openid를 client scope로 등록하지 않음(프로토콜 스코프) — DCR scope 필드의
 * openid를 Allowed Client Scopes 허용 목록에 올리려면 동일 이름의 client scope가
 * 필요함 (CoDNA/BaSyx 검증 방식). 생성 성공 후에도 관리 콘솔에서 정책 허용 목록에
 * 추가하는 사용자 단계가 남음.
 */
async function ensureOpenidScope() {
  const list = await getJson(`/admin/realms/${REALM}/client-scopes`);
  const existing = (list.json ?? []).find((s) => s.name === OPENID_SCOPE);
  if (existing !== undefined) {
    scopeIds.set(OPENID_SCOPE, existing.id);
    console.log(`client-scope ${OPENID_SCOPE} exists`);
    return;
  }
  const cr = await call("POST", `/admin/realms/${REALM}/client-scopes`, {
    name: OPENID_SCOPE,
    protocol: "openid-connect",
    description: "MCP client DCR compatibility (openid scope allowlist entry)",
    attributes: {
      "include.in.token.scope": "true",
      "display.on.consent.screen": "false",
    },
  });
  if (!cr.ok) {
    console.warn(
      `client-scope ${OPENID_SCOPE} 생성 실패 (${cr.status}): ${(await cr.text()).slice(0, 200)} — 수동 처리 필요`
    );
    return;
  }
  scopeIds.set(OPENID_SCOPE, idFromLocation(cr.headers.get("location")));
  console.log(`client-scope ${OPENID_SCOPE} created`);
}

/**
 * client scope 단위 audience mapper — DCR 등록 클라이언트의 토큰 aud=rs-api 보장.
 * (ChatGPT는 resource metadata의 rs.tools.* 스코프를 요청하므로 이 스코프들에
 *  mapper가 있으면 새 클라이언트 토큰에도 aud가 포함된다.)
 */
async function ensureScopeAudienceMapper(scopeName) {
  const scopeId = scopeIds.get(scopeName);
  if (scopeId === undefined) {
    console.warn(`scope id 미확인 — mapper skip: ${scopeName}`);
    return;
  }
  const cur = await getJson(`/admin/realms/${REALM}/client-scopes/${scopeId}`);
  if (cur.json === undefined) {
    console.warn(`client-scope 조회 실패 — mapper skip: ${scopeName} (${cur.status})`);
    return;
  }
  const mapperName = `${scopeName}-aud`;
  const mappers = cur.json.protocolMappers ?? [];
  const has = mappers.some(
    (m) =>
      m.name === mapperName ||
      (m.protocolMapper === "oidc-audience-mapper" &&
        m.config !== undefined &&
        m.config["included.client.audience"] === AUDIENCE)
  );
  if (has) {
    return;
  }
  // provider id는 "oidc-audience-mapper" — client scope에서도 동일 provider 사용
  // (26.5에 별도 scope용 audience mapper provider 없음 — 실측 확인).
  const mr = await call(
    "POST",
    `/admin/realms/${REALM}/client-scopes/${scopeId}/protocol-mappers/models`,
    {
      name: mapperName,
      protocol: "openid-connect",
      protocolMapper: "oidc-audience-mapper",
      config: {
        "included.client.audience": AUDIENCE,
        "access.token.claim": "true",
        "id.token.claim": "false",
        "userinfo.token.claim": "false",
      },
    }
  );
  if (!mr.ok) {
    console.warn(
      `scope audience mapper 실패 ${scopeName} (${mr.status}): ${(await mr.text()).slice(0, 200)}`
    );
    return;
  }
  console.log(`scope audience mapper added: ${scopeName} → ${AUDIENCE}`);
}

/**
 * realm-level default client scope 지정 — DCR 자동 등록 클라이언트(ChatGPT 등)가
 * 생성 시 이 스코프들을 자동으로 배정받도록 한다.
 *
 * 배경(S5 실측): ChatGPT의 DCR 클라이언트에는 realm default 스코프만 배정되고
 * rs.tools.*가 없어 authorize 단계에서 "Invalid scopes"로 거부되었다.
 * realm default는 **새로 생성되는 클라이언트**에게만 소급 적용된다 — 기존 클라이언트는
 * 별도 부여가 필요하다(일회성 운영 조치로 처리, PROGRESS 기록).
 *
 * endpoint: default-default-client-scopes (realm default vs client default 구분 —
 * keycloak REST API 명세).
 */
async function ensureRealmDefaultScope(scopeName) {
  const scopeId = scopeIds.get(scopeName);
  if (scopeId === undefined) {
    console.warn(`scope id 미확인 — realm default skip: ${scopeName}`);
    return;
  }
  const list = await getJson(`/admin/realms/${REALM}/default-default-client-scopes`);
  if (!list.json) {
    console.warn(`realm default scopes 조회 실패 ${scopeName} (${list.status})`);
    return;
  }
  if (list.json.some((s) => s.id === scopeId)) {
    return;
  }
  const ar = await call("PUT", `/admin/realms/${REALM}/default-default-client-scopes/${scopeId}`);
  if (!ar.ok) {
    console.warn(
      `realm default scope 배정 실패 ${scopeName} (${ar.status}): ${(await ar.text()).slice(0, 200)}`
    );
    return;
  }
  console.log(`realm default scope added: ${scopeName}`);
}

/** discovery advertisement 축소 (best-effort — 실패는 warn만). */
async function hideScopesFromDiscovery() {
  const list = await getJson(`/admin/realms/${REALM}/client-scopes`);
  for (const s of list.json ?? []) {
    if (!DISCOVERY_HIDE_SCOPES.includes(s.name)) {
      continue;
    }
    if (s.attributes?.["include.in.openid.provider.metadata"] === "false") {
      continue;
    }
    const rep = {
      ...s,
      attributes: {
        ...(s.attributes ?? {}),
        "include.in.openid.provider.metadata": "false",
      },
    };
    const ur = await call("PUT", `/admin/realms/${REALM}/client-scopes/${s.id}`, rep);
    if (!ur.ok) {
      console.warn(`discovery hide 실패 ${s.name} (${ur.status})`);
    } else {
      console.log(`discovery hidden: ${s.name}`);
    }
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

/**
 * 클라이언트 시크릿 제거 (RS-D4 S2 — public 전환 일회성 정리).
 * 시크릿이 없으면 no-op (멱등). PUT은 전체 교체 의미론 — 현재 표현 조회 후 수정.
 */
async function clearClientSecret(clientUuid) {
  const cur = await getJson(`/admin/realms/${REALM}/clients/${clientUuid}`);
  if (cur.json === undefined || cur.json.secret === null || cur.json.secret === undefined) {
    return;
  }
  cur.json.secret = null;
  const res = await call("PUT", `/admin/realms/${REALM}/clients/${clientUuid}`, cur.json);
  if (!res.ok) {
    throw new Error(`시크릿 제거 실패 ${clientUuid}: ${res.status} ${(await res.text()).slice(0, 200)}`);
  }
  console.log(`client ${clientUuid} secret cleared (public 전환)`);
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
  // webOrigins 동기화 (RS-D4 S2 — token endpoint CORS: public 클라이언트의
  // 브라우저 토큰 교환에서 ACAO 허용 origin 결정). 미지정 시 기존 값 보존.
  if (def.webOrigins !== undefined) {
    rep.webOrigins = def.webOrigins;
  }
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
  await ensureBasicScopeId();

  // 3b. MCP 커넥터(DCR) 호환 설정 — openid scope, scope 단위 audience mapper,
  //     discovery advertisement 축소 (S5 실측 진단 + CoDNA/Keycloak 문서 검증 방식)
  await ensureOpenidScope();
  for (const name of ["rs.tools.read", "rs.tools.write", "rs.owner"]) {
    await ensureScopeAudienceMapper(name);
    await ensureRealmDefaultScope(name);
  }
  await hideScopesFromDiscovery();

  // 4~6. clients + mapper + scope 배정
  // basic default scope (RS-D4 수정 — Keycloak 26 sub 클레임: basic scope의
  // oidc-sub-mapper가 user 토큰에 sub를 부여한다. 미해석 시 ensureBasicScopeId warn).
  const basicDefault = scopeIds.has("basic") ? ["basic"] : [];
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

  // RS-D4 S3 — Agent Web Portal (경로 B 대체 접점, PLAN §2.2/§7):
  // 브라우저 로그인(public+PKCE) — rs.tools.read/write default scope.
  // Owner 스코프 미부여 → Owner API 403 (격리는 스코프 가드, ADR-003 불변식 2).
  const rsAgentWebUuid = await upsertClient(
    {
      clientId: "rs-agent-web",
      name: "Agent Portal (Web)",
      description: "Agent Web Portal 브라우저 로그인 (RS-D4 S3)",
      enabled: true,
      publicClient: true,
      standardFlowEnabled: true,
      directAccessGrantsEnabled: false,
      serviceAccountsEnabled: false,
      redirectUris: [
        "https://mcp.sas-security.site/portal/agent/callback",
        "http://127.0.0.1:8787/portal/agent/callback",
      ],
      webOrigins: ["+"],
      attributes: { "pkce.code.challenge.method": "S256" },
    },
    undefined,
    ["rs.tools.read", "rs.tools.write", ...basicDefault],
    []
  );
  await ensureAudienceMapper(rsAgentWebUuid);

  const rsOwnerUuid = await upsertClient(
    {
      clientId: "rs-owner",
      name: "Owner Portal",
      description: "Owner Portal 브라우저 로그인 (RS-D4 S2 — public + PKCE S256)",
      enabled: true,
      publicClient: true,
      standardFlowEnabled: true,
      directAccessGrantsEnabled: false,
      serviceAccountsEnabled: false,
      // 공개 origin(터널) + 로컬 루프백(터널 없는 정적 호스팅 확인) — Portal SPA callback
      redirectUris: [
        "https://mcp.sas-security.site/portal/owner/callback",
        "http://127.0.0.1:8787/portal/owner/callback",
      ],
      // "+" = redirect URI origin에서 파생 (token endpoint CORS ACAO — 계획서 D-3/R-1)
      webOrigins: ["+"],
      attributes: { "pkce.code.challenge.method": "S256" },
    },
    undefined, // 시크릿 미사용 (public client) — OWNER_SECRET은 .env 호환 확인용
    ["rs.owner", ...basicDefault],
    []
  );
  await ensureAudienceMapper(rsOwnerUuid);
  // 일회성: confidential 시절 잔존 시크릿 제거 (혼동/오용 방지)
  await clearClientSecret(rsOwnerUuid);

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

  // RS-D4 S3 — rs-second-client: 이원화 격리 통합시험(isolation.test.mjs)용 제2
  // principal. rs-test-client 패턴(service account, default 없음, 요청 기반 scope).
  // 시크릿 미설정 시 생략(경고) — compose는 :- 기본값으로 기동은 계속된다.
  if (SECOND_SECRET === undefined || SECOND_SECRET === "") {
    console.warn(
      "RS_SECOND_CLIENT_SECRET 미설정 — rs-second-client 생략 (이원화 격리 통합시험 전제)"
    );
  } else {
    const rsSecondUuid = await upsertClient(
      {
        clientId: "rs-second-client",
        name: "Isolation Test Client",
        description: "이원화 격리 통합시험용 제2 principal 머신 토큰 (client_credentials)",
        enabled: true,
        publicClient: false,
        standardFlowEnabled: false,
        directAccessGrantsEnabled: false,
        serviceAccountsEnabled: true,
        redirectUris: [],
      },
      SECOND_SECRET,
      [],
      ["rs.tools.read", "rs.tools.write", "rs.owner"]
    );
    await ensureAudienceMapper(rsSecondUuid);
  }

  console.log("kc-bootstrap complete (realm, client scopes, clients, audience mappers)");
}

main().catch((err) => {
  console.error("kc-bootstrap failed:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});