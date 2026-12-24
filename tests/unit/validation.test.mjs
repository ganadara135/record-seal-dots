import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_LABEL,
  LABEL_MAX_LENGTH,
  isUuid,
  isValidLabel,
  normalizeLabel,
} from "../../dist/validation.js";

test("label: 영문/한글/숫자 및 허용 구두점 조합 수락", () => {
  assert.equal(isValidLabel("RS-D0 smoke test"), true);
  assert.equal(isValidLabel("테스트 레코드 01"), true);
  assert.equal(isValidLabel("a".repeat(LABEL_MAX_LENGTH)), true);
  assert.equal(isValidLabel("fixture-01 (public)"), true);
});

test("label: injection·개인기·URL·이메일·제어문자 거부", () => {
  assert.equal(isValidLabel("bad\nlabel"), false);
  assert.equal(isValidLabel("bad\tlabel"), false);
  assert.equal(isValidLabel("https://example.com"), false);
  assert.equal(isValidLabel("example.com/path"), false);
  assert.equal(isValidLabel("a@b.com"), false);
  assert.equal(isValidLabel("<script>alert(1)</script>"), false);
  assert.equal(isValidLabel(" leading space"), false);
  assert.equal(isValidLabel(""), false);
  assert.equal(isValidLabel("a".repeat(LABEL_MAX_LENGTH + 1)), false);
  assert.equal(isValidLabel("한글이름@gmail.com"), false);
  // 앞뒤 공백은 API 스키마의 trim 단계에서 제거되므로 raw 패턴 단위에서는 허용 집합에 포함됨
  assert.equal(isValidLabel("trailing space"), true);
});

test("uuid: 표준 UUID 형태만 수락", () => {
  assert.equal(isUuid("3f2b6c1e-9b4a-4c7d-8e2f-1a2b3c4d5e6f"), true);
  assert.equal(isUuid("00000000-0000-4000-8000-000000000000"), true);
  assert.equal(isUuid("not-a-uuid"), false);
  assert.equal(isUuid(""), false);
  assert.equal(isUuid("3f2b6c1e-9b4a-4c7d-8e2f-1a2b3c4d5e6"), false);
  assert.equal(isUuid("3f2b6c1e9b4a4c7d8e2f1a2b3c4d5e6f"), false);
});

test("normalizeLabel: 생략 시 기본 fixture 라벨", () => {
  assert.equal(normalizeLabel(undefined), DEFAULT_LABEL);
  assert.equal(normalizeLabel("   "), DEFAULT_LABEL);
  assert.equal(normalizeLabel("  keep  "), "keep");
});