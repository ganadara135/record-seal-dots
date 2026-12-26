/**
 * Witness 키 관리 (RS-D3 S2, 계획서 §4.2).
 *
 * PLAN.md §12: "Witness 개인 키는 Core, Agent, OpenCode로 전달하지 않으며
 * 별도 저장소에 둔다." — 이 모듈은 키를 **컨테이너 볼륨에서만** 생성·보관한다.
 * Git·저장소·api·OpenCode에는 개인 키가 절대 도달하지 않으며, 공개키만
 * /public-key 엔드포인트로 외부에 나온다.
 *
 * - 기동 시 볼륨에 키가 없으면 Ed25519 쌍을 새로 생성 (0600 권한).
 * - witness_id는 키 파일과 함께 보관되는 instance ID (서명 도메인에 포함 —
 *   ADR-003 불변식 5).
 */

import {
  createPrivateKey,
  generateKeyPairSync,
  randomUUID,
  sign,
  type KeyObject,
} from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface WitnessKeys {
  witnessId: string;
  /** 공개키 PEM (spki) — /public-key로 노출되는 유일한 비밀 관련 값. */
  publicKeyPem: string;
  privateKey: KeyObject;
}

interface KeyFileShape {
  witness_id: string;
  public_key_pem: string;
  private_key_pem: string;
}

const KEY_FILE = "witness-key.json";

export function loadOrCreateKeys(dataDir: string): WitnessKeys {
  if (!existsSync(dataDir)) {
    mkdirSync(dataDir, { recursive: true });
  }
  const keyPath = join(dataDir, KEY_FILE);
  if (existsSync(keyPath)) {
    const raw = JSON.parse(readFileSync(keyPath, "utf8")) as KeyFileShape;
    if (
      typeof raw.witness_id !== "string" ||
      typeof raw.private_key_pem !== "string" ||
      typeof raw.public_key_pem !== "string"
    ) {
      throw new Error("witness key file is corrupt — refusing to guess");
    }
    return {
      witnessId: raw.witness_id,
      publicKeyPem: raw.public_key_pem,
      privateKey: createPrivateKey(raw.private_key_pem),
    };
  }
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
  const privateKeyPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const witnessId = randomUUID();
  writeFileSync(
    keyPath,
    JSON.stringify(
      { witness_id: witnessId, public_key_pem: publicKeyPem, private_key_pem: privateKeyPem },
      null,
      2
    ),
    { mode: 0o600 }
  );
  return { witnessId, publicKeyPem, privateKey };
}

/**
 * receipt 서명 — canonical 문자열(호출 측이 core receiptCanonical로 생성)을
 * Ed25519 서명한다. Ed25519는 결정론적 서명 — 같은 입력이면 같은 서명
 * (멱등 재전송 시 동일 receipt 재반환 근거).
 */
export function signCanonical(keys: WitnessKeys, canonical: string): string {
  return sign(null, Buffer.from(canonical, "utf8"), keys.privateKey).toString("base64");
}