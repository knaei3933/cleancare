import { describe, expect, it, vi } from "vitest";
import { adminCookieOptions, validateCookieEnv } from "../src/lib/cookie";

/**
 * ADMIN_COOKIE_SECURE: 社内 http (http://10.10.10.3:3330) のときだけ false にする。公開するときは true にもどす。
 * 'true' / 'false' だけ受け、ほかの値は起動を止める (validateAiEnv と同じ形)。
 */
const exp = new Date("2026-12-01T01:00:00Z");

describe("管理画面ログイン cookie の secure (ADMIN_COOKIE_SECURE)", () => {
  it("既定は secure (本番で値なし)", () => {
    expect(adminCookieOptions({ NODE_ENV: "production" }, exp).secure).toBe(true);
    expect(adminCookieOptions({ NODE_ENV: "production", ADMIN_COOKIE_SECURE: "" }, exp).secure).toBe(true);
    expect(adminCookieOptions({ NODE_ENV: "production", ADMIN_COOKIE_SECURE: "true" }, exp).secure).toBe(true);
  });

  it("false のときだけ secure なし。httpOnly・sameSite・path・expires は変わらない", () => {
    const on = adminCookieOptions({ NODE_ENV: "production" }, exp);
    const off = adminCookieOptions({ NODE_ENV: "production", ADMIN_COOKIE_SECURE: "false" }, exp);
    expect(off.secure).toBe(false);
    for (const o of [on, off]) {
      expect(o.httpOnly).toBe(true);
      expect(o.sameSite).toBe("lax");
      expect(o.path).toBe("/");
      expect(o.expires).toBe(exp);
    }
  });

  it("開発 (NODE_ENV が production でない) で値なしは今までどおり secure なし。'true' なら secure", () => {
    expect(adminCookieOptions({ NODE_ENV: "development" }, exp).secure).toBe(false);
    expect(adminCookieOptions({ NODE_ENV: "development", ADMIN_COOKIE_SECURE: "true" }, exp).secure).toBe(true);
  });

  it("へんな値で起動が止まる (値そのものはメッセージに出さない)", () => {
    for (const bad of ["no", "0", "1", "FALSE", "True", " false", "yes-secret-777"]) {
      expect(() => validateCookieEnv({ NODE_ENV: "production", ADMIN_COOKIE_SECURE: bad }), bad).toThrow(/ADMIN_COOKIE_SECURE/);
    }
    expect(() => validateCookieEnv({ ADMIN_COOKIE_SECURE: "yes-secret-777" })).toThrow(
      expect.objectContaining({ message: expect.not.stringContaining("yes-secret-777") }),
    );
  });

  it("false のときは起動時に警告を 1 行だけ出す。true・値なしでは出さない", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      validateCookieEnv({ NODE_ENV: "production", ADMIN_COOKIE_SECURE: "false" });
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toMatch(/ADMIN_COOKIE_SECURE=false/);
      expect(String(warn.mock.calls[0][0])).not.toContain("\n");
      // REVIEW-public L3: 공개한 뒤에도 false 그대로 (관리 화면은 밖에서 404, 사내 http 에서만). "true 로 되돌리라" 고 하지 않는다
      expect(String(warn.mock.calls[0][0])).not.toMatch(/true 로 되돌리/);
      expect(String(warn.mock.calls[0][0])).toMatch(/사내/);
      expect(String(warn.mock.calls[0][0])).toMatch(/공개한 뒤에도 false/);
      warn.mockClear();
      validateCookieEnv({ NODE_ENV: "production", ADMIN_COOKIE_SECURE: "true" });
      validateCookieEnv({ NODE_ENV: "production" });
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
});
