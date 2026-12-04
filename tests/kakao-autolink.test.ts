import { describe, expect, it } from "vitest";
import { DEFAULT_CONSENT, FIXED_NOW, sampleForm, setup } from "./helpers";
import { handleKakaoAccount, statusOrEntryExtras, TEXT, withExtras, type AccountDeps, type SkillResponse } from "../src/lib/kakao-account";
import { ENTRY_TOKEN_RE, issueEntryToken, kakaoUserHash, redeemEntryToken, redeemEntryTokenForApplication, verifyEntryToken } from "../src/lib/kakao-link";
import { RateLimiter } from "../src/lib/ai/rate-limit";
import type { Db } from "../src/lib/db";

const KEY = "test-only-link-key-0123456789abcdef0123";
const BOT = "5f0000000000000000000001";
const NOW = FIXED_NOW;

const deps = (w: { svc: AccountDeps["svc"]; db: Db }): AccountDeps => ({
  config: { enabled: true, secret: "x".repeat(32), callbackHosts: [], botId: BOT },
  linkKey: KEY,
  svc: w.svc,
  db: w.db,
  origin: "https://apply.example.jp",
  limiter: new RateLimiter(100, 60_000),
  linkFailUser: new RateLimiter(5, 600_000),
  linkFailTotal: new RateLimiter(50, 600_000),
  privacyVersion: DEFAULT_CONSENT.privacy.version,
  now: () => NOW,
});

const accountBody = (user: string, utterance = "") =>
  JSON.stringify({
    bot: { id: `${BOT}!` },
    userRequest: { utterance, user: { id: user } },
    action: { params: {}, clientExtra: {} },
  });

async function newApp(w: Awaited<ReturnType<typeof setup>>) {
  const r = await w.svc.submit(sampleForm());
  if (!r.ok) throw new Error(r.message);
  return r as { ok: true; id: string; token: string; refNo: string; kakaoLinked: boolean };
}

describe("카카오 자동연결 서명 토큰", () => {
  it("HMAC 으로 서명하고 URL 에 카카오 id·user_hash 를 넣지 않는다", async () => {
    const w = await setup(NOW);
    const hash = kakaoUserHash(KEY, "kakao-user-A");
    const token = await issueEntryToken(w.db, KEY, hash, NOW);
    expect(token).toMatch(ENTRY_TOKEN_RE);
    expect(token).not.toContain("kakao-user-A");
    expect(token).not.toContain(hash);
    expect(verifyEntryToken(KEY, token, NOW)?.token).toBe(token);
    expect(verifyEntryToken("another-key-0123456789abcdef012345", token, NOW)).toBeNull();
  });

  it("기한이 지나면, 모양이 바뀌면, 다른 키로 서명하면 쓸 수 없다", async () => {
    const w = await setup(NOW);
    const token = await issueEntryToken(w.db, KEY, kakaoUserHash(KEY, "u-expire"), NOW);
    expect(verifyEntryToken(KEY, token, new Date(NOW.getTime() + 31 * 60_000))).toBeNull();
    expect(await redeemEntryToken(w.db, token, KEY, new Date(NOW.getTime() + 31 * 60_000))).toEqual({ ok: false, reason: "EXPIRED" });

    const parts = token.split(".");
    const bad = `${parts[0]}.${parts[1]}.${parts[2]}.${parts[3].slice(0, -1)}${parts[3].endsWith("A") ? "B" : "A"}`;
    expect(await redeemEntryToken(w.db, bad, KEY, NOW)).toEqual({ ok: false, reason: "BAD" });
    expect(await redeemEntryToken(w.db, "../../etc", KEY, NOW)).toEqual({ ok: false, reason: "BAD" });
  });

  it("한 번만 쓴다. 두 번째는 USED 이고 DB 의 user_hash 를 그대로 돌려준다", async () => {
    const w = await setup(NOW);
    const hash = kakaoUserHash(KEY, "u-once");
    const token = await issueEntryToken(w.db, KEY, hash, NOW);
    expect(await redeemEntryToken(w.db, token, KEY, NOW)).toEqual({ ok: true, userHash: hash });
    expect(await redeemEntryToken(w.db, token, KEY, NOW)).toEqual({ ok: false, reason: "USED" });
  });
});

describe("카카오 버튼 → /apply·/my 자동연결", () => {
  it("/apply#e 로 낸 신청은 토큰 발급 카카오 사용자와 잇고, 같은 토큰 두 번째는 잇지 않는다", async () => {
    const w = await setup(NOW);
    const hash = kakaoUserHash(KEY, "u-apply");
    const token = await issueEntryToken(w.db, KEY, hash, NOW);
    const first = (await w.svc.submit(sampleForm(), { kakaoEntryToken: token, kakaoLinkKey: KEY })) as {
      ok: true;
      id: string;
      kakaoLinked: boolean;
    };
    expect(first).toMatchObject({ ok: true, kakaoLinked: true });
    const second = await w.svc.submit(sampleForm(), { kakaoEntryToken: token, kakaoLinkKey: KEY });
    expect(second).toMatchObject({ ok: true, kakaoLinked: false });
    expect((await w.svc.getForAdmin(first.id))!.kakaoLinked).toBe(true);
    expect((await w.svc.history(first.id)).some((h) => h.action === "kakao_linked" && h.detail.via === "signed_entry")).toBe(true);
  });

  it("/my#e 는 원래 링크로 본인 확인한 신청만 잇는다. 토큰 재사용과 남의 연결은 막는다", async () => {
    const w = await setup(NOW);
    const app = await newApp(w);
    const userA = kakaoUserHash(KEY, "u-my-a");
    const token = await issueEntryToken(w.db, KEY, userA, NOW);
    expect(await redeemEntryTokenForApplication(w.db, token, KEY, app.id, DEFAULT_CONSENT.privacy.version, NOW, DEFAULT_CONSENT.privacy.version)).toEqual({
      ok: true,
      applicationId: app.id,
      already: false,
    });
    expect((await w.svc.getForAdmin(app.id))!.kakaoLinked).toBe(true);

    const other = await newApp(w);
    expect(await redeemEntryTokenForApplication(w.db, token, KEY, other.id, DEFAULT_CONSENT.privacy.version, NOW, DEFAULT_CONSENT.privacy.version)).toEqual({
      ok: false,
      reason: "USED",
    });
    expect((await w.svc.getForAdmin(other.id))!.kakaoLinked).toBe(false);

    const userBToken = await issueEntryToken(w.db, KEY, kakaoUserHash(KEY, "u-my-b"), NOW);
    expect(await redeemEntryTokenForApplication(w.db, userBToken, KEY, app.id, DEFAULT_CONSENT.privacy.version, NOW, DEFAULT_CONSENT.privacy.version)).toEqual({
      ok: false,
      reason: "TAKEN",
    });
  });

  it("동의 판이 옛 신청은 NEED_CONSENT 로 토큰을 쓰지 않는다", async () => {
    const w = await setup(NOW);
    const app = await newApp(w);
    await w.db.query("update applications set consent_privacy_version = $1 where id = $2", ["old-privacy", app.id]);
    const token = await issueEntryToken(w.db, KEY, kakaoUserHash(KEY, "u-consent"), NOW);
    expect(await redeemEntryTokenForApplication(w.db, token, KEY, app.id, "old-privacy", NOW, DEFAULT_CONSENT.privacy.version)).toEqual({
      ok: false,
      reason: "NEED_CONSENT",
    });
    expect(await w.db.query("select 1 from kakao_link_codes where used_at is not null and kind = 'entry'")).toHaveLength(0);
  });
});

describe("잘못 입력한 신청 번호와 봇 버튼", () => {
  it("CC56ZNR5 같은 신청 번호에는 6자리 연결 코드임을 알리고 자동연결 [내 신청] 을 낸다", async () => {
    const w = await setup(NOW);
    const r = await handleKakaoAccount(accountBody("u-wrong", "CC56ZNR5"), "link", deps(w));
    expect(r.status).toBe(200);
    const j = r.json! as SkillResponse & { template: { quickReplies: NonNullable<SkillResponse["template"]["quickReplies"]> } };
    const texts = j.template.outputs.flatMap((o) => ("simpleText" in o ? [o.simpleText.text] : []));
    expect(texts.join("\n")).toContain(TEXT.linkWrong.slice(0, 20));
    expect(texts.join("\n")).toContain(TEXT.autoLink.slice(0, 20));
    const my = j.template.quickReplies.find((q) => q.label === "내 신청");
    expect(my?.action).toBe("webLink");
    expect(my?.webLinkUrl).toMatch(/^https:\/\/apply\.example\.jp\/my#e=e\./);
    expect(JSON.stringify(j)).not.toContain("상담원 연결");
    expect(JSON.stringify(j)).not.toContain('"action":"operator"');
  });

  it("AI 답의 같은 이름 message 버튼을 서명 webLink 로 바꾼다", async () => {
    const w = await setup(NOW);
    const d = deps(w);
    const extras = await statusOrEntryExtras("u-extras", { linkKey: KEY, svc: w.svc, db: w.db, origin: d.origin, now: () => NOW });
    expect(extras?.outputs).toEqual([]);
    expect(extras?.quickReplies.map((q) => q.label)).toEqual(["내 신청", "신청하기"]);
    const ai = {
      version: "2.0" as const,
      template: {
        outputs: [{ simpleText: { text: "안내입니다" } }],
        quickReplies: [
          { label: "내 신청", action: "message" as const, messageText: "내 신청" },
          { label: "가격", action: "message" as const, messageText: "가격" },
        ],
      },
    };
    const merged = withExtras(ai, extras) as typeof ai;
    expect(merged.template.quickReplies.find((q) => q.label === "내 신청")?.action).toBe("webLink");
    expect(merged.template.quickReplies.find((q) => q.label === "가격")?.action).toBe("message");
  });
});
