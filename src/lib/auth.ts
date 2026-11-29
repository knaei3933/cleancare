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
  /** scope: source = 이 곳(기기·회선)만, account = 아이디 전체 (REVIEW-nas R1) */
  | { ok: false; reason: "LOCKED"; scope: "source" | "account"; retryAfterMs: number };

const SESSION_MS = 12 * 3600 * 1000;
/** 같은 곳 + 같은 아이디로 이만큼 틀리면 잠금 */
const PER_SOURCE_USER = 5;
/** 같은 곳에서 (아이디 상관없이) 이만큼 틀리면 잠금 */
const PER_SOURCE = 10;
const LOCK_BASE_MS = 60 * 1000;
const LOCK_MAX_MS = 60 * 60 * 1000;
/** 아이디 전체 (REVIEW-nas R1): 이 시간 안에 이만큼 틀리면 그 아이디를 잠근다 (곳을 바꿔 가며 하는 시도) */
const PER_ACCOUNT = 20;
const ACCOUNT_WINDOW_MS = 15 * 60 * 1000;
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
 * 총당 시도 막기 (M2): 보낸 곳(source)별로 센다. 잠금 시간은 1분부터 두 배씩(최대 60분) 늘고,
 * 기록은 DB 에 있어 재시작으로 지워지지 않는다. 성공하면 그 곳의 기록은 지운다.
 * 마지막 실패에서 하루가 지나면 기록을 지운다 (횟수·잠금 배수가 처음으로, 표가 끝없이 커지지 않게).
 * 아이디 전체 (REVIEW-nas R1): IPv6 /48 처럼 곳을 많이 가진 사람이 곳을 바꿔 가며 시도하지 못하게,
 * 같은 아이디가 15분 안에 20번 틀리면 그 아이디를 잠근다 (가장 오래된 실패가 15분을 넘기면 풀림, 최대 15분).
 * 잠긴 동안의 시도는 세지 않으므로 15분마다 최대 20번. 대표도 그 동안 못 들어가는 것은 받아들인 비용
 * (풀기: README-ko "로그인이 잠겼을 때").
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
    const creds = this.creds;
    const now = this.clock.now();
    const keys = [this.key("s", source), this.key("su", `${source}\n${username}`)];
    const accountKey = this.key("u", username);
    // REVIEW-pg L-r2-1: 같은 곳의 로그인은 한 줄로 세운다. 잠금 확인 → 비밀번호 검사 → 실패 기록이 한 트랜잭션 안에서
    // 곳별 advisory lock 을 잡은 채 돌므로, 동시에 와도 기준(곳+아이디 5번, 곳 10번)을 넘겨 시도할 수 없다.
    return this.db.transaction(async (tx): Promise<LoginResult> => {
      await tx.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [keys[0]]);
      // L-r2-3: 하루 넘게 조용한(잠금도 끝난) 기록은 지운다. 잠금은 최대 60분이라 하루 지난 행은 항상 풀려 있다.
      await tx.query("delete from login_attempts where updated_at < $1 and (locked_until is null or locked_until < $2)", [
        new Date(now.getTime() - FORGET_AFTER_MS),
        now,
      ]);

      const locked = await tx.query<{ locked_until: Date }>(
        "select locked_until from login_attempts where key = any($1) and locked_until > $2 order by locked_until desc limit 1",
        [keys, now],
      );
      if (locked.length) return { ok: false, reason: "LOCKED", scope: "source", retryAfterMs: locked[0].locked_until.getTime() - now.getTime() };

      // 아이디 전체: 최근 15분의 실패가 20번 이상이면, 그중 오래된 쪽이 15분을 넘길 때까지 잠금
      await tx.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [accountKey]);
      const windowStart = new Date(now.getTime() - ACCOUNT_WINDOW_MS);
      await tx.query("delete from login_account_failures where at <= $1", [windowStart]);
      const recent = await tx.query<{ at: Date }>(
        "select at from login_account_failures where key = $1 and at > $2 order by at desc limit $3",
        [accountKey, windowStart, PER_ACCOUNT],
      );
      if (recent.length >= PER_ACCOUNT) {
        const unlockAt = recent[PER_ACCOUNT - 1].at.getTime() + ACCOUNT_WINDOW_MS;
        return { ok: false, reason: "LOCKED", scope: "account", retryAfterMs: Math.max(1, unlockAt - now.getTime()) };
      }

      const okUser = sameString(username, creds.username);
      const okPass = verifyPassword(password, creds.passwordHash);
      if (!okUser || !okPass) {
        await this.recordFailure(tx, keys[0], PER_SOURCE, now);
        await this.recordFailure(tx, keys[1], PER_SOURCE_USER, now);
        await tx.query("insert into login_account_failures (key, at) values ($1, $2)", [accountKey, now]);
        return { ok: false, reason: "INVALID" };
      }

      await tx.query("delete from login_attempts where key = any($1)", [keys]);
      await tx.query("delete from login_account_failures where key = $1", [accountKey]);
      const token = newToken();
      const expiresAt = new Date(now.getTime() + SESSION_MS);
      await tx.query("delete from admin_sessions where expires_at < $1", [now]);
      await tx.query(
        "insert into admin_sessions (token_hash, username, created_at, expires_at, cred_fp) values ($1, $2, $3, $4, $5)",
        [hashToken(token), creds.username, now, expiresAt, this.credFp],
      );
      return { ok: true, token, expiresAt };
    });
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

  /**
   * REVIEW-pg M1: 실패 수는 DB 안에서 한 문장으로 더한다 (읽고 → 계산해 → 쓰는 사이에 다른 요청이 끼면 수를 잃었다).
   * upsert 가 행을 잠그므로, 같은 트랜잭션의 잠금 갱신까지 다른 요청은 기다린다.
   */
  private async recordFailure(db: Db, key: string, threshold: number, now: Date) {
    await db.transaction(async (tx) => {
      const [row] = await tx.query<{ failures: number; lock_count: number }>(
        `insert into login_attempts (key, failures, lock_count, locked_until, updated_at) values ($1, 1, 0, null, $2)
         on conflict (key) do update set failures = login_attempts.failures + 1, updated_at = $2
         returning failures, lock_count`,
        [key, now],
      );
      if (row.failures >= threshold) {
        // 잠금이 풀린 뒤 또 틀리면 바로 다시, 더 길게 잠근다
        const lockedUntil = new Date(now.getTime() + Math.min(LOCK_BASE_MS * 2 ** row.lock_count, LOCK_MAX_MS));
        await tx.query("update login_attempts set locked_until = $2, lock_count = lock_count + 1 where key = $1", [key, lockedUntil]);
      }
    });
  }

}
