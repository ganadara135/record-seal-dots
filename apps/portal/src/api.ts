/**
 * Portal API 클라이언트 — same-origin /api/* + Bearer (RS-D4 계획서 D-8/D-9).
 * 에러 봉투 계약(contracts/errors.ts)의 error/message만 표시 — 내부 상세 없음.
 */

import { t } from "./i18n";

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  /** 에러 봉투의 request_id (DENIED 등) — 표시용 선택 필드. */
  readonly requestId?: string;
  constructor(status: number, code: string, message: string, requestId?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    if (requestId !== undefined) {
      this.requestId = requestId;
    }
  }
}

export interface ApiRequestInit {
  method?: "GET" | "POST";
  body?: unknown;
}

export async function apiFetch<T>(path: string, token: string, init?: ApiRequestInit): Promise<T> {
  const headers: Record<string, string> = { authorization: `Bearer ${token}` };
  const body = init?.body;
  const res = await fetch(path, {
    method: init?.method ?? "GET",
    headers: body === undefined ? headers : { ...headers, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  let json: unknown;
  try {
    json = text === "" ? undefined : JSON.parse(text);
  } catch {
    json = undefined;
  }
  if (!res.ok) {
    const envelope = (json ?? {}) as { error?: unknown; message?: unknown; request_id?: unknown };
    const code = typeof envelope.error === "string" ? envelope.error : "error";
    const message =
      typeof envelope.message === "string" ? envelope.message : `HTTP ${res.status}`;
    const requestId = typeof envelope.request_id === "string" ? envelope.request_id : undefined;
    throw new ApiError(res.status, code, message, requestId);
  }
  return json as T;
}

/** receipt 등 원본 JSON 다운로드 — Blob URL로 저장 트리거. */
export async function downloadJson(path: string, token: string, filename: string): Promise<void> {
  const res = await fetch(path, { headers: { authorization: `Bearer ${token}` } });
  if (!res.ok) {
    throw new ApiError(res.status, "download_failed", t("common.apiDownloadFail", res.status));
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

/** UUID 표시 축약 — 전체값은 title 속성으로. */
export function shortId(id: string): string {
  return id.length > 12 ? `${id.slice(0, 8)}…` : id;
}

export function isoOrDash(value: string | null | undefined): string {
  if (value === null || value === undefined || value === "") {
    return "—";
  }
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? value : d.toLocaleString("ko-KR", { hour12: false });
}