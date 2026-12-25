/**
 * 외부 입력 검증 규칙.
 *
 * D0는 인증 없는 공개 probe이므로 입력을 엄격히 제한한다.
 * 라벨에는 개인정보·비밀·URL·이메일 형태를 넣을 수 없도록 문자 집합을 제한한다.
 */

export const LABEL_MAX_LENGTH = 64;
export const DEFAULT_LABEL = "rs-d0-fixture";

/**
 * 첫 글자는 영대소소/한글/숫자, 이후 문자는 영대소소/한글/숫자/공백(literal space)/점/괄호/대시/콜론/샵/쉼표만 허용.
 * \s를 쓰지 않는다: \s는 \n/\t 등 제어문자까지 통과시키기 때문.
 * 제어문자, URL(/), 이메일(@), injection에 쓰이기 쉬운 문자는 거부한다.
 * 앞뒤 공백은 스키마 레벨에서 trim으로 먼저 제거한다(zod .trim().regex()).
 */
export const LABEL_PATTERN =
  /^[A-Za-z0-9가-힣][A-Za-z0-9가-힣 \-._():#,]{0,63}$/;

export const UUID_PATTERN =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

export function isUuid(value: string): boolean {
  return UUID_PATTERN.test(value);
}

export function isValidLabel(value: string): boolean {
  return value.length <= LABEL_MAX_LENGTH && LABEL_PATTERN.test(value);
}

/**
 * label이 생략되면 고정 기본 fixture 라벨을 사용한다.
 * 앞뒤 공백은 제거한다(스키마 레벨에서는 공백 포함 값을 거부하므로 정상 경로에서는 거의 사용되지 않음).
 */
export function normalizeLabel(raw: string | undefined): string {
  if (raw === undefined) {
    return DEFAULT_LABEL;
  }
  const trimmed = raw.trim();
  return trimmed === "" ? DEFAULT_LABEL : trimmed;
}