import { describe, expect, it } from "vitest";
import { DEFAULT_CONSENT, FIXED_NOW, sampleForm, setup } from "./helpers";
import { handleKakaoAccount, TEXT, type AccountDeps, type SkillResponse } from "../src/lib/kakao-account";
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

type Card = { textCard: { title: string; buttons: { label: string; action: string; webLinkUrl?: string }[] } };
const cardsOf = (j: SkillResponse) => j.template.outputs.flatMap((o) => ("textCard" in o ? [o as Card] : []));
const allQuick = (j: SkillResponse) => j.template.quickReplies ?? [];

describe("잘못 입력한 신청 번호와 봇 버튼", () => {
  it("CC56ZNR5 같은 신청 번호에는 6자리 연결 코드임을 알리고 서명 자동연결 카드를 낸다", async () => {
    const w = await setup(NOW);
    const r = await handleKakaoAccount(accountBody("u-wrong", "CC56ZNR5"), "link", deps(w));
    expect(r.status).toBe(200);
    const j = r.json! as SkillResponse;
    const texts = j.template.outputs.flatMap((o) => ("simpleText" in o ? [o.simpleText.text] : []));
    expect(texts.join("\n")).toContain(TEXT.linkWrong.slice(0, 20));
    const [c] = cardsOf(j);
    expect(c.textCard.buttons.map((b) => b.label)).toEqual(["내 신청 연결", "신청서 작성"]);
    expect(c.textCard.buttons[0].webLinkUrl).toMatch(/^https:\/\/apply\.example\.jp\/my#e=e\./);
    expect(c.textCard.buttons[1].webLinkUrl).toMatch(/^https:\/\/apply\.example\.jp\/apply#e=e\./);
    expect(JSON.stringify(j)).not.toContain("u-wrong");
    expect(JSON.stringify(j)).not.toContain("상담원 연결");
    expect(JSON.stringify(j)).not.toContain('"action":"operator"');
  });

  it("바로연결(quickReplies)은 어느 답에서도 message 뿐이다 (카카오는 webLink 바로연결을 받지 않는다)", async () => {
    const w = await setup(NOW);
    const d = deps(w);
    const linked = await newApp(w);
    const tok = await issueEntryToken(w.db, KEY, kakaoUserHash(KEY, "u-linked"), NOW);
    expect((await redeemEntryTokenForApplication(w.db, tok, KEY, linked.id, DEFAULT_CONSENT.privacy.version, NOW, DEFAULT_CONSENT.privacy.version)).ok).toBe(true);
    for (const user of ["u-new", "u-linked"]) {
      for (const [op, utt] of [["my", "내 신청"], ["apply", "신청하기"], ["estimate", "견적 확인"], ["agree", "동의합니다"], ["link", "CC56ZNR5"], ["link", "123456"], ["nope", "?"]] as const) {
        const r = await handleKakaoAccount(accountBody(user, utt), op, d);
        expect(r.status).toBe(200);
        for (const q of allQuick(r.json as SkillResponse)) expect(q.action, `${user} ${op} ${q.label}`).toBe("message");
      }
    }
    const notLinked = (await handleKakaoAccount(accountBody("u-new", "내 신청"), "my", d)).json as SkillResponse;
    expect(cardsOf(notLinked)[0].textCard.buttons[0].webLinkUrl).toMatch(/\/my#e=e\./);
  });
});
