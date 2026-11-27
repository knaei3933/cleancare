// 대표 비밀번호 해시 (scrypt). 스크립트(scripts/hash-password.mjs)와 앱이 함께 쓰므로 순수 JS 로 둔다.
// 형식: scrypt:N:r:p:salt(base64url):hash(base64url)  — '$' 를 쓰지 않아 .env 의 변수 치환에 걸리지 않는다.
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

const N = 32768;
const R = 8;
const P = 1;
const KEYLEN = 64;
const MAXMEM = 128 * N * R * 2;

/** @param {string} password @returns {string} */
export function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, KEYLEN, { N, r: R, p: P, maxmem: MAXMEM });
  return ["scrypt", N, R, P, salt.toString("base64url"), hash.toString("base64url")].join(":");
}

/** @param {string} password @param {string} stored @returns {boolean} */
export function verifyPassword(password, stored) {
  const parts = String(stored).split(":");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const [, n, r, p, saltB64, hashB64] = parts;
  const expected = Buffer.from(hashB64, "base64url");
  if (expected.length !== KEYLEN) return false;
  try {
    const actual = scryptSync(password, Buffer.from(saltB64, "base64url"), KEYLEN, {
      N: Number(n),
      r: Number(r),
      p: Number(p),
      maxmem: 128 * Number(n) * Number(r) * 2,
    });
    return timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}
