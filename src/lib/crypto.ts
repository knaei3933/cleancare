import { createHash, randomBytes } from "node:crypto";

/** 추측하기 어려운 토큰 (32바이트 = 256비트, base64url 43자) */
export function newToken(): string {
  return randomBytes(32).toString("base64url");
}

/** DB 에는 토큰 원문 대신 이 해시만 저장한다 */
export function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** 토큰 모양 검사 (DB 조회 전에 쓰레기 입력을 걸러냄) */
export function looksLikeToken(token: unknown): token is string {
  return typeof token === "string" && /^[A-Za-z0-9_-]{43}$/.test(token);
}
