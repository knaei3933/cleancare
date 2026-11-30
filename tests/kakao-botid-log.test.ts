import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { validateAiEnv } from "../src/lib/ai/runtime";
import {
  BOT_ID_INVALID_LOG,
  botIdMatches,
  botIdShape,
  handleKakaoSkill,
  kakaoConfigFromEnv,
  logAuthFailLocked,
  MAX_BOT_ID_CHARS,
  normalizeBotId,
  REJECT_LOG_EVERY_MS,
  logReject,
  resetRejectLog,
  SECRET_HEADER,
  type KakaoDeps,
} from "../src/lib/ai/kakao";
import { faqEntries, selectFaqReply, SELECT_MARKER } from "../src/lib/ai/faq-select";
import { fillFaq } from "../src/lib/ai/knowledge";
import { HANDOFF_TEXT, screenInput } from "../src/lib/ai/policy";
import { RateLimiter } from "../src/lib/ai/rate-limit";
import { startFakeLlm, type FakeReply } from "./fake-llm";

/** 가상의 값만 (실제 카카오의 봇 ID·손님 값이 아님) */
const SECRET = "test-only-skill-secret-0123456789";
const SCREEN_ID = "0123456789abcdef01234567"; // 오픈빌더 화면의 모양 (24자리 16진)
const OTHER_ID = "fedcba9876543210fedcba98";
const USER_KEY = "secret-user-key-4242";
const UTTER = "로그금지발화 요금?";
const FAQ = "## 요금\n- 기본 청소는 15,000엔입니다.\n";

const closers: (() => Promise<void>)[] = [];
beforeEach(() => resetRejectLog());
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

function logs() {
  const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m));
  return () => spies.flatMap((s) => s.mock.calls.map((c) => c.map(String).join(" ")));
}

function body(botId: unknown, utterance: string = UTTER) {
  return JSON.stringify({ userRequest: { utterance, user: { id: USER_KEY } }, bot: { id: botId } });
}

async function deps(over: Partial<KakaoDeps> = {}, reply: () => FakeReply = () => ({ content: "1" })) {
  const fake = await startFakeLlm(() => reply());
  closers.push(fake.close);
  const d: KakaoDeps = {
    config: { enabled: true, secret: SECRET, callbackHosts: ["bot-api.kakao.com"], botId: SCREEN_ID },
    reply: { llm: { baseUrl: fake.baseUrl, model: "m", apiKey: null, timeoutMs: 5000 }, faq: () => FAQ },
    limiter: new RateLimiter(100, 60_000),
    deadlineMs: 3000,
    ...over,
  };
  return { d, fake };
}
const simple = (text: string) => ({ version: "2.0", template: { outputs: [{ simpleText: { text } }] } });

describe("bot.id 의 맞추기 (앞뒤 공백·끝의 ! 를 뗀 뒤 비교)", () => {
  it.each([
    [SCREEN_ID, SCREEN_ID, true],
    [`${SCREEN_ID}!`, SCREEN_ID, true], // 카카오가 끝에 ! 를 붙여 보낸다
    [SCREEN_ID, `${SCREEN_ID}!`, true], // 설정 쪽에 ! 를 붙여 적어도
    [`  ${SCREEN_ID}!  `, ` ${SCREEN_ID} `, true],
    [`${SCREEN_ID}!!`, SCREEN_ID, true],
    [OTHER_ID, SCREEN_ID, false],
    [`${OTHER_ID}!`, SCREEN_ID, false],
    [`${SCREEN_ID}x`, SCREEN_ID, false],
    [SCREEN_ID.toUpperCase(), SCREEN_ID, false], // 대소문자는 그대로 비교 (모양을 맞추는 것은 공백·! 뿐)
    ["!", "!", false], // 남는 것이 없으면 맞지 않는다
    ["", SCREEN_ID, false],
    [undefined, SCREEN_ID, false],
    [123, SCREEN_ID, false],
    [SCREEN_ID, null, false],
  ])("%j vs %j → %s", (given, expected, ok) => {
    expect(botIdMatches(given, expected as string | null)).toBe(ok);
  });

  it("normalizeBotId: 공백·끝의 ! 만 뗀다", () => {
    expect(normalizeBotId(` ${SCREEN_ID}! `)).toBe(SCREEN_ID);
    expect(normalizeBotId(`ab!cd!`)).toBe("ab!cd");
    expect(normalizeBotId("  ")).toBeNull();
    expect(normalizeBotId(5)).toBeNull();
  });

  it("M1: 길이 위(64자)를 넘으면 맞추지 않는다 (끝의 ! 를 떼면 같아지는 값이라도)", () => {
    expect(MAX_BOT_ID_CHARS).toBe(64);
    const padded = SCREEN_ID + "!".repeat(MAX_BOT_ID_CHARS - SCREEN_ID.length); // 딱 64자
    expect(botIdMatches(padded, SCREEN_ID)).toBe(true);
    expect(botIdMatches(`${padded}!`, SCREEN_ID)).toBe(false); // 65자
    expect(normalizeBotId(" ".repeat(MAX_BOT_ID_CHARS + 1))).toBeNull();
  });

  it("M1: 「! 가 65,000개 + x」 도 바로 끝난다 (정규식의 되짚기 없음)", () => {
    const evil = `${"!".repeat(65_000)}x`;
    const t0 = performance.now();
    for (let i = 0; i < 20; i++) {
      expect(normalizeBotId(evil)).toBeNull();
      expect(normalizeBotId(`${"!".repeat(MAX_BOT_ID_CHARS - 1)}x`)).toBe(`${"!".repeat(MAX_BOT_ID_CHARS - 1)}x`);
    }
    expect(performance.now() - t0).toBeLessThan(50);
  });

  it("M1: 그 몸을 handleKakaoSkill 에 보내도 바로 403 (AI 를 부르지 않는다)", async () => {
    const { d, fake } = await deps();
    const evil = body(`${"!".repeat(65_000)}x`, "요금?");
    expect(Buffer.byteLength(evil)).toBeLessThan(64 * 1024);
    const t0 = performance.now();
    for (let i = 0; i < 3; i++) expect(await handleKakaoSkill({ secretHeader: SECRET, body: evil }, d)).toEqual({ status: 403 });
    expect(performance.now() - t0).toBeLessThan(100);
    expect(fake.requests).toHaveLength(0);
  });

  it("KAKAO_BOT_ID 는 같은 모양으로 읽는다 (비우면 확인하지 않는다)", () => {
    const base = { KAKAO_SKILL_ENABLED: "true", KAKAO_SKILL_SECRET: SECRET };
    expect(kakaoConfigFromEnv({ ...base, KAKAO_BOT_ID: ` ${SCREEN_ID}! ` }).botId).toBe(SCREEN_ID);
    expect(kakaoConfigFromEnv({ ...base, KAKAO_BOT_ID: ` ${SCREEN_ID}! ` }).botIdInvalid).toBe(false);
    for (const empty of [undefined, "", "   "]) {
      const c = kakaoConfigFromEnv(empty === undefined ? base : { ...base, KAKAO_BOT_ID: empty });
      expect(c.botId).toBeNull();
      expect(c.botIdInvalid).toBe(false);
    }
  });

  it.each([["!"], ["!!"], [" ! "], [`${SCREEN_ID}${"!".repeat(41)}`]])("L1: KAKAO_BOT_ID=%j (맞춘 뒤에 비거나 너무 김) 은 설정의 잘못: 확인을 끄지 않고 모두 403", async (raw) => {
    const c = kakaoConfigFromEnv({ KAKAO_SKILL_ENABLED: "true", KAKAO_SKILL_SECRET: SECRET, KAKAO_BOT_ID: raw });
    expect(c.botId).toBeNull();
    expect(c.botIdInvalid).toBe(true);
    const read = logs();
    const { d, fake } = await deps({ config: c });
    for (const id of [SCREEN_ID, `${SCREEN_ID}!`, "!", undefined]) {
      expect(await handleKakaoSkill({ secretHeader: SECRET, body: body(id) }, d)).toEqual({ status: 403 });
    }
    expect(fake.requests).toHaveLength(0);
    expect(read()[0]).toBe("kakao skill: rejected bot_id_config_invalid status=403");
  });

  it("L1: 시작할 때 설정의 잘못을 이름만으로 알린다 (값은 남기지 않는다)", () => {
    const warn = vi.spyOn(console, "warn");
    validateAiEnv({ KAKAO_SKILL_ENABLED: "true", KAKAO_SKILL_SECRET: SECRET, KAKAO_BOT_ID: "!" });
    expect(warn.mock.calls).toEqual([[BOT_ID_INVALID_LOG]]);
    warn.mockClear();
    validateAiEnv({ KAKAO_SKILL_ENABLED: "true", KAKAO_SKILL_SECRET: SECRET, KAKAO_BOT_ID: SCREEN_ID });
    expect(warn.mock.calls).toEqual([]);
  });

  it("화면의 ID 를 설정하고 카카오가 끝에 ! 를 붙여 보내도 답한다", async () => {
    const { d } = await deps();
    const r = await handleKakaoSkill({ secretHeader: SECRET, body: body(`${SCREEN_ID}!`) }, d);
    expect(r).toEqual({ status: 200, json: simple("기본 청소는 15,000엔입니다.") });
    const r2 = await handleKakaoSkill({ secretHeader: SECRET, body: body(SCREEN_ID) }, d);
    expect(r2.status).toBe(200);
  });

  it.each([[OTHER_ID], [`${OTHER_ID}!`], [undefined], [42]])("다른 bot.id (%j) 는 이제까지처럼 403 (AI 를 부르지 않는다)", async (id) => {
    const { d, fake } = await deps();
    const r = await handleKakaoSkill({ secretHeader: SECRET, body: body(id) }, d);
    expect(r).toEqual({ status: 403 });
    expect(fake.requests).toHaveLength(0);
  });

  it("KAKAO_BOT_ID 가 없으면 bot.id 를 보지 않는다", async () => {
    const { d } = await deps({ config: { enabled: true, secret: SECRET, callbackHosts: ["bot-api.kakao.com"], botId: null } });
    expect((await handleKakaoSkill({ secretHeader: SECRET, body: body(OTHER_ID) }, d)).status).toBe(200);
  });
});

describe("botIdShape (로그용: 길이와 끝 글자의 종류만)", () => {
  it.each([
    [`${SCREEN_ID}!`, "len=25 last=bang"],
    [SCREEN_ID, "len=24 last=digit"],
    ["abcdef", "len=6 last=hex-letter"],
    ["abcxyz", "len=6 last=letter"],
    ["ab ", "len=3 last=space"],
    ["ab한", "len=3 last=other"],
    ["", "len=0 last=none"],
    [undefined, "missing"],
    [null, "missing"],
    [7, "type=number"],
    [{ id: SCREEN_ID }, "type=object"],
  ])("%j → %s", (v, shape) => {
    expect(botIdShape(v)).toBe(shape);
  });
});

describe("거절의 한 줄 로그 (이유·모양만. 몸·발화·사용자 키·헤더의 값·IP 는 없다)", () => {
  const NEVER = new RegExp([SCREEN_ID, OTHER_ID, USER_KEY, "로그금지발화", SECRET, "203\\.0\\.113"].join("|"));

  it("403 bot.id 가 다름: 한 줄, 모양만", async () => {
    const read = logs();
    const { d } = await deps();
    await handleKakaoSkill({ secretHeader: SECRET, body: body(`${OTHER_ID}!`) }, d);
    const out = read();
    expect(out).toEqual(["kakao skill: rejected bot_id_mismatch status=403 (bot.id len=25 last=bang)"]);
    expect(out.join("\n")).not.toMatch(/KAKAO_BOT_ID|len=24/); // L3: 설정의 ID 의 모양도 남기지 않는다
    expect(out.join("\n")).not.toMatch(NEVER);
  });

  it("400: 읽을 수 없는 몸·발화가 없는 몸", async () => {
    const read = logs();
    const { d } = await deps();
    expect((await handleKakaoSkill({ secretHeader: SECRET, body: `{"userRequest": ${USER_KEY} 로그금지발화` }, d)).status).toBe(400);
    expect((await handleKakaoSkill({ secretHeader: SECRET, body: JSON.stringify({ userRequest: { user: { id: USER_KEY } }, bot: { id: SCREEN_ID } }) }, d)).status).toBe(400);
    const out = read();
    expect(out).toEqual(["kakao skill: rejected bad_json status=400", "kakao skill: rejected no_utterance status=400"]);
    expect(out.join("\n")).not.toMatch(NEVER);
  });

  it("413: 몸이 너무 큼", async () => {
    const read = logs();
    const { d } = await deps();
    const big = JSON.stringify({ userRequest: { utterance: `로그금지발화${"x".repeat(70_000)}`, user: { id: USER_KEY } } });
    expect((await handleKakaoSkill({ secretHeader: SECRET, body: big }, d)).status).toBe(413);
    const out = read();
    expect(out).toEqual(["kakao skill: rejected body_too_large status=413"]);
    expect(out.join("\n")).not.toMatch(NEVER);
  });

  it("횟수 제한 (손님마다·모두 합친 것): 이유만, 사용자 키·그 해시도 없다", async () => {
    const read = logs();
    const { d } = await deps({ limiter: new RateLimiter(1, 60_000), totalLimiter: new RateLimiter(1, 60_000) });
    await handleKakaoSkill({ secretHeader: SECRET, body: body(SCREEN_ID) }, d);
    await handleKakaoSkill({ secretHeader: SECRET, body: body(SCREEN_ID) }, d); // 같은 손님 → 손님마다의 제한
    const other = JSON.stringify({ userRequest: { utterance: UTTER, user: { id: "secret-user-key-other" } }, bot: { id: SCREEN_ID } });
    await handleKakaoSkill({ secretHeader: SECRET, body: other }, d); // 다른 손님 → 모두 합친 제한
    const out = read();
    // 첫 요청은 보통으로 답한다 → 답의 한 줄 (kakao-reply-log.test.ts). 여기서는 거절의 줄만 본다
    expect(out.filter((l) => !l.startsWith("kakao skill: reply "))).toEqual(["kakao skill: rejected rate_limited_user status=200", "kakao skill: rejected rate_limited_total status=200"]);
    expect(out.filter((l) => l.startsWith("kakao skill: reply "))).toHaveLength(1);
    expect(out.join("\n")).not.toMatch(NEVER);
    expect(out.join("\n")).not.toMatch(/[0-9a-f]{64}|secret-user-key/);
  });

  it("429 (비밀을 계속 틀린 곳): 1분에 한 줄까지, 그 사이의 수는 다음 줄에", () => {
    const read = logs();
    logAuthFailLocked(1_000);
    logAuthFailLocked(2_000);
    logAuthFailLocked(3_000);
    logAuthFailLocked(1_000 + REJECT_LOG_EVERY_MS);
    expect(read()).toEqual(["kakao skill: rejected auth_fail_locked status=429", "kakao skill: rejected auth_fail_locked status=429 (2 more since the last line)"]);
  });

  it("L2: 400·403·횟수 제한도 이유마다 1분에 한 줄까지, 이유끼리는 따로", () => {
    const read = logs();
    for (const t of [0, 1_000, 2_000]) {
      logReject("bad_json", 400, undefined, t);
      logReject("bot_id_mismatch", 403, "bot.id len=25 last=bang", t);
      logReject("rate_limited_user", 200, undefined, t);
      logReject("rate_limited_total", 200, undefined, t);
    }
    logReject("rate_limited_user", 200, undefined, REJECT_LOG_EVERY_MS);
    logReject("bot_id_mismatch", 403, "bot.id len=3 last=letter", REJECT_LOG_EVERY_MS);
    expect(read()).toEqual([
      "kakao skill: rejected bad_json status=400",
      "kakao skill: rejected bot_id_mismatch status=403 (bot.id len=25 last=bang)",
      "kakao skill: rejected rate_limited_user status=200",
      "kakao skill: rejected rate_limited_total status=200",
      "kakao skill: rejected rate_limited_user status=200 (2 more since the last line)",
      "kakao skill: rejected bot_id_mismatch status=403 (bot.id len=3 last=letter; 2 more since the last line)",
    ]);
  });

  it("L2: 모두 합친 제한을 넘은 뒤 손님마다 글을 보내도, 로그는 1분에 한 줄", async () => {
    const read = logs();
    const { d } = await deps({ totalLimiter: new RateLimiter(1, 60_000) });
    for (let i = 0; i < 30; i++) {
      const b = JSON.stringify({ userRequest: { utterance: UTTER, user: { id: `secret-user-key-${i}` } }, bot: { id: SCREEN_ID } });
      await handleKakaoSkill({ secretHeader: SECRET, body: b }, d);
    }
    const out = read();
    expect(out.filter((l) => !l.startsWith("kakao skill: reply "))).toEqual(["kakao skill: rejected rate_limited_total status=200"]);
    expect(out.filter((l) => l.startsWith("kakao skill: reply "))).toHaveLength(1); // 처음 한 번만 답했다
  });

  it("route: 429·413 의 줄에 IP·비밀·몸이 없다", async () => {
    const g = globalThis as { __aiLimiters?: unknown };
    delete g.__aiLimiters;
    vi.stubEnv("KAKAO_SKILL_ENABLED", "true");
    vi.stubEnv("KAKAO_SKILL_SECRET", SECRET);
    vi.stubEnv("KAKAO_AUTH_FAIL_PER_10_MINUTES", "1");
    vi.stubEnv("LLM_BASE_URL", "");
    const { POST } = await import("../app/api/kakao/skill/route");
    const wrong = "wrong-secret-value-zzzz-0000";
    const req = (secret: string, extra: Record<string, string> = {}) =>
      new Request("http://127.0.0.1/api/kakao/skill", {
        method: "POST",
        headers: { "content-type": "application/json", [SECRET_HEADER]: secret, "x-intake-client": "203.0.113.9", ...extra },
        body: body(SCREEN_ID),
      });
    const read = logs();
    try {
      expect((await POST(req(wrong))).status).toBe(401);
      expect((await POST(req(wrong))).status).toBe(429);
      expect((await POST(req(SECRET, { "content-length": String(10 * 1024 * 1024) }))).status).toBe(413);
    } finally {
      delete g.__aiLimiters;
    }
    const out = read();
    expect(out).toEqual(["kakao skill: wrong secret", "kakao skill: rejected auth_fail_locked status=429", "kakao skill: rejected body_too_large status=413"]);
    expect(out.join("\n")).not.toMatch(NEVER);
    expect(out.join("\n")).not.toContain(wrong);
  });
});

/**
 * 「가격이 얼마예요?」 의 길 (REPORT-kakao-fix.md 3장 → feat/kakao-faq-price, REPORT-kakao-faq.md).
 * 전에는 품목 없는 가격의 항목이 없어 AI 가 0 을 골라 넘겼다. 지금은 FAQ 의 「가격 안내:」 줄을 AI 를 거치지 않고 그대로 보낸다.
 * 품목이 있는 물음은 지금처럼 AI 가 고르고, 0 이면 넘긴다.
 */
describe("가격의 물음 (faq-only)", () => {
  const REPO_FAQ = fillFaq(readFileSync(path.resolve(import.meta.dirname, "..", "content/ai/faq-ko.md"), "utf8"), null);

  it("거르기(사람·지시 바꾸기)에는 걸리지 않는다", () => {
    for (const q of ["가격이 얼마예요?", "가격 얼마예요", "요금이 어떻게 되나요?", "얼마예요?"]) expect(screenInput(q)).toEqual({ kind: "ok" });
  });

  it("품목 없는 가격 물음은 AI 에게 묻지 않고 「가격 안내:」 줄, 다른 물음은 AI 가 0 이면 넘기고 번호면 그 항목 그대로", async () => {
    let pick = "0";
    const fake = await startFakeLlm((r) => {
      expect(r.body.messages[0].content.startsWith(SELECT_MARKER)).toBe(true);
      return { content: pick };
    });
    closers.push(fake.close);
    const d = { llm: { baseUrl: fake.baseUrl, model: "m", apiKey: null, timeoutMs: 5000 }, faq: () => REPO_FAQ };
    const entries = faqEntries(REPO_FAQ);
    for (const q of ["가격이 얼마예요?", "가격 얼마예요", "요금이 어떻게 되나요?", "얼마예요?"]) {
      expect(await selectFaqReply(q, d), q).toEqual({ kind: "answer", text: entries.find((e) => e.startsWith("가격 안내:")) });
    }
    expect(fake.requests).toHaveLength(0);
    expect(await selectFaqReply("주차장 있어요?", d)).toEqual({ kind: "handoff", text: HANDOFF_TEXT, reason: "NO_MATCH" });
    const i = entries.findIndex((e) => e.startsWith("가전렌탈 1년의 안내 기준 금액은"));
    pick = String(i + 1);
    expect(await selectFaqReply("1년 렌탈 얼마예요?", d)).toEqual({ kind: "answer", text: entries[i] });
    expect(fake.requests).toHaveLength(2);
  });

  it("저장소의 FAQ 에 「품목을 말하지 않은 가격」 에 답하는 「가격 안내:」 줄이 하나 있다", () => {
    expect(faqEntries(REPO_FAQ).filter((e) => e.startsWith("가격 안내:"))).toHaveLength(1);
  });
});
