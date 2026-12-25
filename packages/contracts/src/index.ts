/**
 * @rs-dots/contracts — API/MCP 공통 계약(zod 스키마) 단일 원천.
 *
 * 소비 방향: apps/api → contracts, packages/core → contracts(타입만).
 * contracts는 I/O(DB/HTTP)와 로직을 갖지 않는 순수 스키마 모듈이다.
 *
 * 구성 (RS-D1 계획서 §4 D1-6):
 * - states: 상태/수준/행위 enum (PLAN.md §4.2, §5.2)
 * - errors: 에러 봉투
 * - mcp-tools: MCP 도구 계약 (probe 3 + D2 전용 4)
 * - rest: REST 경로 계약 (PLAN.md §6.2)
 */

export * from "./states.js";
export * from "./errors.js";
export * from "./mcp-tools.js";
export * from "./rest.js";