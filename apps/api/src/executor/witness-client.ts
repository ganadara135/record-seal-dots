/**
 * Witness 클라이언트 (RS-D3 S3, 계획서 §4.3).
 *
 * api → witness 내부 경로: 사전기록(요청 스냅샷) 전송 + receipt 수신.
 * - 공개키는 기동 시 1회 조회·캐시. 서명 검증 실패 시 1회 재조회 후
 *   재검증(키 로테이션 흡수 — 계획서 §7 리스크).
 * - 모든 실패(네트워크/4xx/5xx)는 null 반환 — worker가 "이번 tick에 ACK 없음"
 *   으로 처리한다. 요청은 WAITING_ACK 유지 → 만료 시 EXPIRED (RS-T09:
 *   실행은 절대 차단).
 * - 시크릿은 로그/예외 문구에 포함하지 않는다 (ADR-003 불변식 10).
 */

import {
  receiptCanonical,
  verifyReceiptSignature,
  type WitnessReceipt,
} from "@rs-dots/core";

/** witness에 전송하는 사전기록 (apps/witness records.ts PreRecord와 동일 형태). */
export interface PreRecordPayload {
  request_id: string;
  action_type: string;
  target: string;
  fixture_id: string | null;
  fixture_digest: string;
  action_hash: string;
  policy_version: string;
  delegation_id: string;
}

export interface WitnessPublicKey {
  witness_id: string;
  public_key: string;
}

export interface WitnessClientOptions {
  url: string;
  secret: string;
}

const TIMEOUT_MS = 5_000;

export class WitnessClient {
  private readonly opts: WitnessClientOptions;
  private publicKeyCache: WitnessPublicKey | null = null;

  constructor(opts: WitnessClientOptions) {
    this.opts = opts;
  }

  get available(): boolean {
    return this.opts.secret !== "";
  }

  private async fetchJson(path: string, init?: RequestInit): Promise<Response> {
    return await fetch(`${this.opts.url.replace(/\/+$/, "")}${path}`, {
      ...init,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  }

  /** 공개키 조회 (캐시). */
  async getPublicKey(force = false): Promise<WitnessPublicKey | null> {
    if (this.publicKeyCache !== null && !force) {
      return this.publicKeyCache;
    }
    try {
      const res = await this.fetchJson("/public-key");
      if (!res.ok) {
        return null;
      }
      const body = (await res.json()) as Partial<WitnessPublicKey>;
      if (
        typeof body.witness_id !== "string" ||
        typeof body.public_key !== "string"
      ) {
        return null;
      }
      this.publicKeyCache = {
        witness_id: body.witness_id,
        public_key: body.public_key,
      };
      return this.publicKeyCache;
    } catch {
      return null;
    }
  }

  /**
   * 사전기록 전송(ACK) — 성공 시 서명 검증된 receipt 반환.
   * witness는 멱등(동일 스냅샷 재전송 → 동일 receipt) — tick 재시도 안전.
   * 검증 실패(서명/스키마)는 null + force 재조회 1회 시도.
   */
  async sendPreRecord(
    record: PreRecordPayload
  ): Promise<WitnessReceipt | null> {
    if (!this.available) {
      return null;
    }
    let res: Response;
    try {
      res = await this.fetchJson("/ack", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${this.opts.secret}`,
        },
        body: JSON.stringify(record),
      });
    } catch {
      return null;
    }
    if (!res.ok) {
      // 409(record_conflict) 등 — 스냅샷 불일치는 운영자 확인 대상(자동 재시도 의미 없음)
      return null;
    }
    const body = (await res.json().catch(() => null)) as
      | { receipt?: unknown }
      | null;
    const receipt = body?.receipt;
    if (
      receipt === null ||
      typeof receipt !== "object" ||
      typeof (receipt as WitnessReceipt).signature !== "string"
    ) {
      return null;
    }
    const typed = receipt as WitnessReceipt;
    if (
      typed.request_id !== record.request_id ||
      typed.action_hash !== record.action_hash
    ) {
      return null;
    }
    let pk = await this.getPublicKey();
    if (pk === null) {
      return null;
    }
    if (!verifyReceiptSignature(pk.public_key, typed)) {
      // 키 로테이션 가능성 — 1회 강제 재조회 후 재검증 (계획서 §7)
      pk = await this.getPublicKey(true);
      if (pk === null || !verifyReceiptSignature(pk.public_key, typed)) {
        return null;
      }
    }
    return typed;
  }
}

/** canonical 재계산 유틸 — witness-verify CLI와 동일 스키마 (테스트/도구용 re-export). */
export { receiptCanonical };