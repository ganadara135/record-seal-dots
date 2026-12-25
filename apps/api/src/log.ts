/**
 * 구조화 로그 (JSON lines).
 *
 * 원칙:
 * -stdout: info/warn JSON lines, stderr: error JSON lines.
 * - 헤더·원본 요청 본문·인증 값은 어떤 경우에도 기록하지 않는다.
 * - 에러는 name과 잘린 message만 남긴다(stack/원본 페이로드 제외).
 */

export type LogLevel = "info" | "warn" | "error";

export interface Logger {
  info(msg: string, fields?: Record<string, unknown>): void;
  warn(msg: string, fields?: Record<string, unknown>): void;
  error(msg: string, fields?: Record<string, unknown>): void;
  child(bindings: Record<string, unknown>): Logger;
}

export function createLogger(bindings: Record<string, unknown> = {}): Logger {
  function emit(level: LogLevel, msg: string, fields: Record<string, unknown>): void {
    const record = {
      level,
      time: new Date().toISOString(),
      msg,
      ...bindings,
      ...fields,
    };
    const line = JSON.stringify(record);
    if (level === "error") {
      process.stderr.write(line + "\n");
    } else {
      process.stdout.write(line + "\n");
    }
  }

  return {
    info: (msg, fields = {}) => emit("info", msg, fields),
    warn: (msg, fields = {}) => emit("warn", msg, fields),
    error: (msg, fields = {}) => emit("error", msg, fields),
    child: (extra) => createLogger({ ...bindings, ...extra }),
  };
}

/**비밀정보 없이 에러를 식별할 수 있는 최소 문자열만 반환한다.*/
export function safeErrorText(err: unknown): string {
  if (err instanceof Error) {
    const message = err.message.replace(/\s+/g, " ").trim().slice(0, 200);
    return `${err.name}: ${message}`;
  }
  return String(err).replace(/\s+/g, " ").trim().slice(0, 200);
}

/** 세션 토큰 전문 대신 상관분석용 짧은 식별자만 반환한다. */
export function shortId(value: string | undefined): string {
  if (value === undefined || value === "") {
    return "-";
  }
  return value.slice(0, 8);
}