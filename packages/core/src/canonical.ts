/**
 * Canonical JSON 직렬화 — RFC 8785 (JCS) 방식, 결정 D-8(계획서 §2).
 *
 * 규칙:
 * - 지원 타입: string / number(유한) / boolean / null / array / plain object
 * - 객체 키: UTF-16 코드유닛 오름차순 정렬(JS 기본 sort — RFC 8785와 동일 규칙)
 * - number: ES 직렬화 규칙(JSON.stringify와 동일 — RFC 8785도 이를 강제)
 * - string: JSON.stringify 이스케이핑(ES2019+ well-formed — 고아 서러게이트 \uXXXX 처리)
 * - 금지(throw): 비유한 number(NaN/Infinity), undefined(객체 값은 skip — JSON.stringify
 *   동작과 일치, 배열 요소는 거부), Date/Map/Set/클래스 인스턴스(plain data만)
 *
 * 사용처: ADR-003 불변식 5 — 요청 action_hash 등 digest 바인딩 입력의 정규화.
 * 서버와 Witness는 같은 규칙으로 digest를 검증해야 한다(D3).
 */

function serialize(value: unknown): string {
  if (value === null) {
    return "null";
  }
  switch (typeof value) {
    case "string":
      return JSON.stringify(value);
    case "boolean":
      return value ? "true" : "false";
    case "number":
      if (!Number.isFinite(value)) {
        throw new Error("canonicalJson: non-finite number is not allowed (JCS)");
      }
      // ES number 직렬화 (최단 왕복 표현, -0 → "0")
      return JSON.stringify(value);
    case "object":
      break;
    default:
      throw new Error(`canonicalJson: unsupported type: ${typeof value}`);
  }
  if (Array.isArray(value)) {
    const parts: string[] = [];
    for (const item of value) {
      if (item === undefined) {
        throw new Error("canonicalJson: undefined array element is not allowed");
      }
      parts.push(serialize(item));
    }
    return `[${parts.join(",")}]`;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    throw new Error(
      "canonicalJson: only plain objects are allowed (Date/class instances forbidden)"
    );
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  const parts = keys.map((k) => `${JSON.stringify(k)}:${serialize(obj[k])}`);
  return `{${parts.join(",")}}`;
}

/** canonical JSON 문자열을 반환한다. 지원되지 않는 값은 Error를 던진다. */
export function canonicalJson(value: unknown): string {
  return serialize(value);
}