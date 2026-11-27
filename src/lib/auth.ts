import { timingSafeEqual } from "node:crypto";
import type { Db } from "./db";
import { hashToken, looksLikeToken, newToken } from "./crypto";
import { verifyPassword } from "./password.mjs";

export class AuthError extends Error {
  constructor() {
    super("unauthorized");
  }
}

export type AdminCredentials = { username: string; passwordHash: string };

const SESSION_MS = 12 * 3600 * 1000;
const MAX_FAILURES = 5;
const LOCK_MS = 10 * 60 * 1000;

function sameString(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

/** 대표 1명용 로그인. 비밀번호는 해시(환경 변수 ADMIN_PASSWORD_HASH)로만 갖는다. */
export class AdminAuth {
  private failures = 0;
  private lockedUntil = 0;

  constructor(
    private readonly db: Db,
    private readonly creds: AdminCredentials | null,
    private readonly clock: { now(): Date } = { now: () => new Date() },
  ) {}

  async login(username: string, password: string): Promise<{ token: string; expiresAt: Date } | null> {
    const now = this.clock.now();
    if (!this.creds || now.getTime() < this.lockedUntil) return null;
    const okUser = sameString(username, this.creds.username);
    const okPass = verifyPassword(password, this.creds.passwordHash);
    if (!okUser || !okPass) {
      this.failures++;
      if (this.failures >= MAX_FAILURES) {
        this.lockedUntil = now.getTime() + LOCK_MS;
        this.failures = 0;
      }
      return null;
    }
    this.failures = 0;
    const token = newToken();
    const expiresAt = new Date(now.getTime() + SESSION_MS);
    await this.db.query("delete from admin_sessions where expires_at < $1", [now]);
    await this.db.query("insert into admin_sessions (token_hash, username, created_at, expires_at) values ($1, $2, $3, $4)", [
      hashToken(token),
      this.creds.username,
      now,
      expiresAt,
    ]);
    return { token, expiresAt };
  }

  /** 유효한 세션이면 대표 정보, 아니면 null */
  async check(token: string | undefined): Promise<{ username: string } | null> {
    if (!looksLikeToken(token)) return null;
    const [row] = await this.db.query<{ username: string }>(
      "select username from admin_sessions where token_hash = $1 and expires_at > $2",
      [hashToken(token), this.clock.now()],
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
}
