import { test } from "node:test";
import assert from "node:assert/strict";
import { canonicalJson, digestOf, sha256Hex } from "../dist/index.js";

test("canonical: 키 정렬 (UTF-16 코드유닛 순 — RFC 8785)", () => {
  assert.equal(canonicalJson({ b: 1, a: "x" }), '{"a":"x","b":1}');
  assert.equal(canonicalJson({ z: { y: 1 }, a: 2 }), '{"a":2,"z":{"y":1}}');
  // 삽입 순서 무관 — 동일 데이터는 동일 직렬화
  assert.equal(canonicalJson({ a: 1, b: 2 }), canonicalJson({ b: 2, a: 1 }));
});

test("canonical: 배열은 순서 보존, 기본 타입", () => {
  assert.equal(canonicalJson([3, 1, 2]), "[3,1,2]");
  assert.equal(canonicalJson(null), "null");
  assert.equal(canonicalJson(true), "true");
  assert.equal(canonicalJson(false), "false");
  assert.equal(canonicalJson("a\"b\\c\nd"), JSON.stringify('a"b\\c\nd'));
  // ES number 직렬화 (RFC 8785 강제 규칙과 동일)
  assert.equal(canonicalJson(0.1 + 0.2), "0.30000000000000004");
  assert.equal(canonicalJson(-0), "0");
  assert.equal(canonicalJson(1e21), "1e+21");
});

test("canonical: undefined 처리 — 객체 값 skip, 배열 요소 거부", () => {
  assert.equal(canonicalJson({ a: 1, b: undefined }), '{"a":1}');
  assert.throws(() => canonicalJson([undefined]), /undefined/);
});

test("canonical: 비유한 number·plain object 이외 값 거부", () => {
  assert.throws(() => canonicalJson(NaN), /non-finite/);
  assert.throws(() => canonicalJson(Infinity), /non-finite/);
  assert.throws(() => canonicalJson(-Infinity), /non-finite/);
  assert.throws(() => canonicalJson(new Date()), /plain objects/);
  assert.throws(() => canonicalJson(new Map()), /plain objects/);
  assert.throws(() => canonicalJson(() => 1), /unsupported type/);
  assert.throws(() => canonicalJson(undefined), /unsupported type/);
});

test("digest: 고정 벡터 — 구현 간 안정성 (ADR-003 불변식 5, 결정 D-8)", () => {
  // 아래 값들은 2026-12-25 구현 시점 계산 고정분. 규칙 변경 시 의도적 갱신만 허용
  // ( 갱신 시 PROGRESS.md에 기록 — 서버/Witness 간 동등성 영향 ).
  assert.equal(
    canonicalJson({ b: 1, a: "x" }),
    '{"a":"x","b":1}'
  );
  assert.equal(
    digestOf({ b: 1, a: "x" }),
    "cdab067e9f3beb32d1252cfd63e492592fecbf591b0d08cadb24bb17f3864246"
  );
  assert.equal(
    digestOf({ z: { y: [1, 2, { q: true, p: null }] }, a: "v" }),
    "913bb8c3db6ff3e04997383cede23a2f807fe4a9ba0912172a3d380b0dc13bba"
  );
  // D2 action_hash 바인딩 예시 (PLAN §5.1 — 정책 판정 입력 바인딩)
  assert.equal(
    digestOf({
      action_type: "send_test_email",
      recipient: "k.cod.hack@gmail.com",
      fixture_digest:
        "419b949db698579c08d324f2db564d1cc08bfba1ff11172b9aa9fa8889f90829",
      delegation_version: 1,
      request_id: "00000000-0000-4000-8000-000000000000",
      expires_at: "2026-12-25T00:00:00.000Z",
    }),
    "a583f5fbc985d92e41268614dc820087c87fda69f2432d6f59cae0a957a058f2"
  );
  // 키 순서가 달라도 동일 데이터면 동일 digest
  assert.equal(
    digestOf({ a: "x", b: 1 }),
    digestOf({ b: 1, a: "x" })
  );
});

test("sha256: 잘 알려진 벡터", () => {
  assert.equal(
    sha256Hex(""),
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
  );
  assert.equal(
    sha256Hex("abc"),
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
  );
});

test("fixture digest 규칙 일치: 002_seed_fixtures와 동일 계산식", () => {
  // migration 002의 PUBLIC_FIXTURE_01 digest = SHA-256(seeded_content 원문 utf8)
  // (canonical 대상 아님 — fixture는 원문 digest 규칙, digest.ts 문서화 참조)
  const content = "프로젝트 진행 상황 보고: 3단계 완료, 4단계 예정. (고정 테스트 문구 — 비민감)";
  assert.equal(
    sha256Hex(content),
    "419b949db698579c08d324f2db564d1cc08bfba1ff11172b9aa9fa8889f90829"
  );
});