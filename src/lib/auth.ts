import { createHash, timingSafeEqual } from "node:crypto";
import type { Db } from "./db";
import { hashToken, looksLikeToken, newToken } from "./crypto";
import { verifyPassword } from "./password.mjs";

export class AuthError extends Error {
  constructor() {
    super("unauthorized");
  }
}

export type AdminCredentials = { username: string; passwordHash: string };
export type LoginResult =
  | { ok: true; token: string; expiresAt: Date }
  | { ok: false; reason: "INVALID" | "DISABLED" }
  | { ok: false; reason: "LOCKED"; retryAfterMs: number };

const SESSION_MS = 12 * 3600 * 1000;
/** 같은 곳 + 같은 아이디로 이만큼 틀리면 잠금 */
const PER_SOURCE_USER = 5;
/** 같은 곳에서 (아이디 상관없이) 이만큼 틀리면 잠금 */
const PER_SOURCE = 10;
const LOCK_BASE_MS = 60 * 1000;
const LOCK_MAX_MS = 60 * 60 * 1000;
/** 마지막 실패에서 이만큼 지나면 그 곳의 기록을 지운다 (= 횟수·잠금 배수가 처음으로) */
const FORGET_AFTER_MS = 24 * 3600 * 1000;

function sameString(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

/**
 * 대표 1명용 로그인. 비밀번호는 해시(환경 변수 ADMIN_PASSWORD_HASH)로만 갖는다.
 *
 * 총당 시도 막기 (M2): 보낸 곳(source)별로 센다. "아이디 전체" 잠금은 하지 않는다
 * — 그렇게 하면 누구나 대표를 잠글 수 있기 때문. 잠금 시간은 1분부터 두 배씩(최대 60분) 늘고,
 * 기록은 DB 에 있어 재시작으로 지워지지 않는다. 성공하면 그 곳의 기록은 지운다.
 * 마지막 실패에서 하루가 지나면 기록을 지운다 (횟수·잠금 배수가 처음으로, 표가 끝없이 커지지 않게).
 * source 는 앱 앞의 프록시가 정한 값(X-Forwarded-For 의 마지막 항목)을 쓴다 → README 참조.
 *
 * 세션 (L4): 세션에 비밀번호 해시의 지문을 묶어 두어, 비밀번호를 바꾸면 기존 세션은 모두 무효.
 */
export class AdminAuth {
  private readonly credFp: string;

  constructor(
    private readonly db: Db,
    private readonly creds: AdminCredentials | null,
    private readonly clock: { now(): Date } = { now: () => new Date() },
  ) {
    this.credFp = creds ? createHash("sha256").update(`${creds.username}\n${creds.passwordHash}`).digest("hex") : "";
  }

  async login(username: string, password: string, source: string): Promise<LoginResult> {
    if (!this.creds) return { ok: false, reason: "DISABLED" };
    const now = this.clock.now();
    const keys = [this.key("s", source), this.key("su", `${source}\n${username}`)];
    // L-r2-3: 하루 넘게 조용한(잠금도 끝난) 기록은 지운다. 잠금은 최대 60분이라 하루 지난 행은 항상 풀려 있다.
    await this.db.query("delete from login_attempts where updated_at < $1 and (locked_until is null or locked_until < $2)", [
      new Date(now.getTime() - FORGET_AFTER_MS),
      now,
    ]);

    const locked = await this.db.query<{ locked_until: Date }>(
      "select locked_until from login_attempts where key = any($1) and locked_until > $2 order by locked_until desc limit 1",
      [keys, now],
    );
    if (locked.length) return { ok: false, reason: "LOCKED", retryAfterMs: locked[0].locked_until.getTime() - now.getTime() };

    const okUser = sameString(username, this.creds.username);
    const okPass = verifyPassword(password, this.creds.passwordHash);
    if (!okUser || !okPass) {
      await this.recordFailure(keys[0], PER_SOURCE, now);
      await this.recordFailure(keys[1], PER_SOURCE_USER, now);
      return { ok: false, reason: "INVALID" };
    }

    await this.db.query("delete from login_attempts where key = any($1)", [keys]);
    const token = newToken();
    const expiresAt = new Date(now.getTime() + SESSION_MS);
    await this.db.query("delete from admin_sessions where expires_at < $1", [now]);
    await this.db.query(
      "insert into admin_sessions (token_hash, username, created_at, expires_at, cred_fp) values ($1, $2, $3, $4, $5)",
      [hashToken(token), this.creds.username, now, expiresAt, this.credFp],
    );
    return { ok: true, token, expiresAt };
  }

  /** 유효한 세션이면 대표 정보, 아니면 null */
  async check(token: string | undefined): Promise<{ username: string } | null> {
    if (!this.creds || !looksLikeToken(token)) return null;
    const [row] = await this.db.query<{ username: string }>(
      "select username from admin_sessions where token_hash = $1 and expires_at > $2 and cred_fp = $3",
      [hashToken(token), this.clock.now(), this.credFp],
    );
    return row ? { username: row.username } : null;
  }

  /** 세션 토큰이 유효하지 않으면 AuthError */
  async requireAdmin(token: string | undefined): Promise<{ username: string }> {
    const who = await this.check(token);
    if (!who) throw new AuthError();
    return who;
  }

  async logout(token: string | undefined): Promise<void> {
    if (!looksLikeToken(token)) return;
    await this.db.query("delete from admin_sessions where token_hash = $1", [hashToken(token)]);
  }

  /** 보낸 곳·아이디는 해시해서 저장 (IP 원문을 남기지 않음) */
  private key(kind: string, raw: string) {
    return `${kind}:${hashToken(`login:${raw}`)}`;
  }

  private async recordFailure(key: string, threshold: number, now: Date) {
    await this.db.transaction(async (tx) => {
      const [row] = await tx.query<{ failures: number; lock_count: number }>(
        "select failures, lock_count from login_attempts where key = $1 for update",
        [key],
      );
      const failures = (row?.failures ?? 0) + 1;
      let lockCount = row?.lock_count ?? 0;
      let lockedUntil: Date | null = null;
      if (failures >= threshold) {
        // 잠금이 풀린 뒤 또 틀리면 바로 다시, 더 길게 잠근다
        lockedUntil = new Date(now.getTime() + Math.min(LOCK_BASE_MS * 2 ** lockCount, LOCK_MAX_MS));
        lockCount++;
      }
      await tx.query(
        `insert into login_attempts (key, failures, lock_count, locked_until, updated_at) values ($1, $2, $3, $4, $5)
         on conflict (key) do update set failures = $2, lock_count = $3, locked_until = coalesce($4, login_attempts.locked_until), updated_at = $5`,
        [key, failures, lockCount, lockedUntil, now],
      );
    });
  }
}
