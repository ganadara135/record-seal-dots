#!/usr/bin/env node
/**
 * one-shot: keycloakdb 데이터베이스 생성 (없을 때만).
 *
 * 결정 D-5(계획서 §2): Keycloak은 동일 postgres 인스턴스의 별도 DB `keycloakdb`를 사용한다.
 * postgres 이미지 초기화는 rs_api DB만 만들므로 keycloakdb는 여기서 생성한다.
 * 주의(편차 기록 — PROGRESS): Keycloak의 DB 접속 자격증명은 rs_api를 재사용한다
 * (호스트 미노출 로컬 구성 전제, 새 시크릿 증가 방지). 운영 강화 시 별도 유저로 분리.
 *
 * 실행: compose one-shot 서비스(db-bootstrap) — postgres healthy 이후.
 */

import { Pool } from "pg";

const databaseUrl = process.env.DATABASE_URL;
if (databaseUrl === undefined || databaseUrl === "") {
  console.error("DATABASE_URL 이 필요합니다.");
  process.exit(2);
}

const pool = new Pool({ connectionString: databaseUrl });
try {
  try {
    await pool.query("CREATE DATABASE keycloakdb OWNER rs_api");
    console.log("keycloakdb created");
  } catch (err) {
    if (err.code === "42P04") {
      console.log("keycloakdb already exists");
    } else {
      throw err;
    }
  }
} finally {
  await pool.end();
}