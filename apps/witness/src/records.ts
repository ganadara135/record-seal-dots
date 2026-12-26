/**
 * Witness 독립 기록 보관소 (RS-D3 S2, 계획서 §4.2).
 *
 * PLAN.md §5.2: "Witness는 별도 인증 키와 독립 기록 보관소를 사용한다."
 * - append-only JSONL (한 줄 = 한 건 — 수정 없음, 재시작 후에도 재생성 없음).
 *   한계: 해시 체인/JSONL만으로 운영자의 파일 전체 재작성은 방지하지 못한다
 *   (PLAN §5.2 한계 문서화 의무 — receipt 서명이 무결성의 1차 근거).
 * - 멱등: 같은 request_id + 같은 action_hash 재요청 → 기존 기록·signed_at
 *   재사용(동일 receipt 바이트 재반환 — Ed25519 결정론).
 * - 불변: 같은 request_id + 다른 action_hash → conflict(409 매핑은 서버가).
 */

import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
} from "node:fs";
import { join } from "node:path";

/** api가 보내는 사전기록 (PLAN §4.3 step 3 — 변경할 수 없는 요청 스냅샷). */
export interface PreRecord {
  request_id: string;
  action_type: string;
  target: string;
  fixture_id: string | null;
  fixture_digest: string;
  action_hash: string;
  policy_version: string;
  delegation_id: string;
}

/** 보관 항목 = 사전기록 + 최초 ACK 시각 (멱등 재반환용). */
export interface StoredEntry {
  record: PreRecord;
  signed_at: string;
}

const RECORDS_FILE = "records.jsonl";

export class RecordStore {
  private readonly filePath: string;

  constructor(dataDir: string) {
    if (!existsSync(dataDir)) {
      mkdirSync(dataDir, { recursive: true });
    }
    this.filePath = join(dataDir, RECORDS_FILE);
  }

  private loadAll(): StoredEntry[] {
    if (!existsSync(this.filePath)) {
      return [];
    }
    const entries: StoredEntry[] = [];
    for (const line of readFileSync(this.filePath, "utf8").split("\n")) {
      const trimmed = line.trim();
      if (trimmed === "") {
        continue;
      }
      try {
        entries.push(JSON.parse(trimmed) as StoredEntry);
      } catch {
        // 손상 줄은 건너뛴다 (append-only이므로 정상 줄은 보존) — 로그는 서버가
      }
    }
    return entries;
  }

  get(requestId: string): StoredEntry | null {
    for (const entry of this.loadAll()) {
      if (entry.record?.request_id === requestId) {
        return entry;
      }
    }
    return null;
  }

  /**
   * 기록 append. 기존 기록과 action_hash가 다르면 Error("conflict")를 던진다
   * (불변식 — 같은 요청 ID로 다른 스냅샷 재기록 거부, PLAN §4.4 "변경:
   * 동일 ID로 대상/fixture를 교체할 수 없다").
   */
  appendIfAbsent(entry: StoredEntry): { created: boolean } {
    const existing = this.get(entry.record.request_id);
    if (existing !== null) {
      if (existing.record.action_hash !== entry.record.action_hash) {
        throw new Error("conflict");
      }
      return { created: false };
    }
    appendFileSync(this.filePath, `${JSON.stringify(entry)}\n`, "utf8");
    return { created: true };
  }
}