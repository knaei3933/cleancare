import { afterEach, describe, expect, it } from "vitest";
import { FIXED_NOW, DEFAULT_CONSENT, sampleForm, setup } from "./helpers";
import { handleKakaoAccount, type AccountDeps, type SkillResponse } from "../src/lib/kakao-account";
import { BOT_FIRST_REPLY_TEXT, handleKakaoSkill, resetBotFirstSeen, type KakaoDeps } from "../src/lib/ai/kakao";
import { AI_FIRST_NOTE } from "../src/lib/ai/reply";
import { RateLimiter } from "../src/lib/ai/rate-limit";
import { issueLinkCode, kakaoUserHash } from "../src/lib/kakao-link";
import { draftForAdmin } from "../src/lib/ai/draft";
import { startFakeLlm, type FakeRequest } from "./fake-llm";
import { HANDOFF_TEXT, JUDGE_MARKER } from "../src/lib/ai/policy";
import { SELECT_MARKER } from "../src/lib/ai/faq-select";

const LINK_KEY = "test-link-key-0123456789abcdef";
const SKILL_SECRET = "test-only-skill-secret-0123456789";
const FAQ = "## 요금\n- 기본 청소는 15,000엔입니다.\n";
const BOT_ID = "!test-bot";

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  resetBotFirstSeen();
  for (const close of closers.splice(0)) await close();
});

function accountBody(userId: string, over: { utterance?: string; params?: Record<string, unknown>; extra?: Record<string, unknown> } = {}) {
  return JSON.stringify({
    bot: { id: BOT_ID },
    userRequest: { utterance: over.utterance ?? "", user: { id: userId } },
    action: { params: over.params ?? {}, clientExtra: over.extra ?? {} },
  });
}

function assertNoOperatorReply(json: SkillResponse): void {
  const serialized = JSON.stringify(json);
  expect(serialized).not.toContain("상담원 연결");
  for (const quick of json.template.quickReplies ?? []) expect(quick.action).not.toBe("operator");
  const cards = json.template.outputs.flatMap((output) => ("textCard" in output ? [output.textCard] : "carousel" in output ? output.carousel.items : []));
  for (const card of cards) for (const button of card.buttons ?? []) expect(button.action).not.toBe("operator");
}

async function accountDeps(existing?: Awaited<ReturnType<typeof setup>>) {
  const w = existing ?? await setup(FIXED_NOW, { requireEstimate: true });
  const deps: AccountDeps = {
    config: { enabled: true, secret: SKILL_SECRET, callbackHosts: ["bot-api.kakao.com"] },
    linkKey: LINK_KEY,
    svc: w.svc,
    db: w.db,
    origin: "https://apply.example.jp",
    limiter: new RateLimiter(100, 60_000),
    linkFailUser: new RateLimiter(10, 600_000),
    linkFailTotal: new RateLimiter(100, 600_000),
    privacyVersion: DEFAULT_CONSENT.privacy.version,
    now: () => FIXED_NOW,
  };
  return { w, deps };
}

async function linkedApp(w: Awaited<ReturnType<typeof setup>>, deps: AccountDeps, userId: string) {
  const submitted = await w.svc.submit(sampleForm());
  if (!submitted.ok) throw new Error(submitted.message);
  const { code } = await issueLinkCode(w.db, submitted.id, FIXED_NOW);
  const linked = await handleKakaoAccount(accountBody(userId, { params: { code } }), "link", deps);
  expect(linked.status).toBe(200);
  return submitted;
}

describe("카카오 답의 버튼: bot first", () => {
  it("account 의 주요 답에 operator 버튼과 '상담원 연결' 이 하나도 없다", async () => {
    const { w, deps } = await accountDeps();
    const call = async (userId: string, op: Parameters<typeof handleKakaoAccount>[1], body: string) => {
      const result = await handleKakaoAccount(body, op, deps);
      expect(result.status).toBe(200);
      expect(result.json).toBeDefined();
      assertNoOperatorReply(result.json!);
      return result.json!;
    };

    for (const op of ["apply", "my", "estimate", "link", "agree", null] as const) {
      await call(`fresh-${op ?? "fallback"}`, op, accountBody(`fresh-${op ?? "fallback"}`));
    }

    const linked = await linkedApp(w, deps, "user-a");
    await call("user-a", "my", accountBody("user-a"));
    await call("user-a", "estimate", accountBody("user-a"));
    await call("user-a", "agree", accountBody("user-a", { utterance: "동의합니다" }));
    await call("user-a", "agree", accountBody("user-a", { extra: { ref: linked.refNo, ev: 999 } }));
    await call("user-a", "link", accountBody("user-a", { utterance: "123456" }));
    await call("user-a", "drop-table", accountBody("user-a"));
  });
});

async function skillDeps(w: Awaited<ReturnType<typeof setup>>, baseUrl: string, notices: Promise<boolean>[]): Promise<KakaoDeps> {
  return {
    config: { enabled: true, secret: SKILL_SECRET, callbackHosts: ["bot-api.kakao.com"] },
    reply: { llm: { baseUrl, model: "test-model", apiKey: null, timeoutMs: 2_000 }, faq: () => FAQ },
    limiter: new RateLimiter(20, 60_000),
    deadlineMs: 1_000,
    postCallback: async () => {},
    onHumanRequested: async (userId) => {
      const notice = w.svc.notifyHumanRequestedForKakaoUser(kakaoUserHash(LINK_KEY, String(userId)));
      notices.push(notice);
      await notice;
    },
  };
}

const skillBody = (utterance: string, userId: string) =>
  JSON.stringify({ userRequest: { utterance, user: { id: userId } }, bot: { id: "test-bot" } });

describe("사람을 찾아도 AI 먼저", () => {
  it.each([
    ["영업시간이 언제인데 상담원 연결해줘", "user-a"],
    ["가구 렌탈 얼마인지 상담원 연결해줘", "user-b"],
    ["대표님 바꿔줘, 기본 청소는 얼마예요?", "user-c"],
  ])("「%s」 → AI 답 앞에 안내 한마디 + 대표 새 소식", async (utterance, userId) => {
    const w = await setup(FIXED_NOW, { requireEstimate: true });
    const app = await w.svc.submit(sampleForm());
    if (!app.ok) throw new Error(app.message);
    const { code } = await issueLinkCode(w.db, app.id, FIXED_NOW);
    const linkDeps = (await accountDeps(w)).deps;
    const linked = await handleKakaoAccount(accountBody(userId, { params: { code } }), "link", linkDeps);
    expect(linked.status).toBe(200);

    const fake = await startFakeLlm((request: FakeRequest) => {
      const system = String(request.body?.messages?.[0]?.content ?? "");
      if (system.startsWith(SELECT_MARKER)) return { content: "0" };
      if (system.startsWith(JUDGE_MARKER)) return { content: "아니요" };
      return { content: "기본 청소는 15,000엔입니다." };
    });
    closers.push(fake.close);
    const notices: Promise<boolean>[] = [];
    const result = await handleKakaoSkill({ secretHeader: SKILL_SECRET, body: skillBody(utterance, userId) }, await skillDeps(w, fake.baseUrl, notices));
    expect(result.status).toBe(200);
    const text = (result.json as { template: { outputs: { simpleText: { text: string } }[] } }).template.outputs[0].simpleText.text;
    expect(text.startsWith(`${AI_FIRST_NOTE} `)).toBe(true);
    expect(text).toContain("기본 청소는 15,000엔입니다.");
    expect(notices).toHaveLength(1);
    expect(await notices[0]).toBe(true);
    const view = await w.svc.getForAdmin(app.id);
    expect(view?.adminAttention).toBe(true);
    expect((await w.svc.history(app.id)).some((entry) => entry.action === "kakao_human_requested")).toBe(true);
  });

  it("횟수 제한에 걸린 사람 찾는 글은 소식을 남기지 않는다", async () => {
    const w = await setup(FIXED_NOW, { requireEstimate: true });
    const fake = await startFakeLlm(() => ({ content: "기본 청소는 15,000엔입니다." }));
    closers.push(fake.close);
    const notices: Promise<boolean>[] = [];
    const deps = { ...(await skillDeps(w, fake.baseUrl, notices)), limiter: new RateLimiter(0, 60_000) };
    const result = await handleKakaoSkill({ secretHeader: SKILL_SECRET, body: skillBody("상담원 연결해줘", "user-limited") }, deps);
    expect(result.status).toBe(200);
    expect(notices).toHaveLength(0);
  });

  it("관리 화면 초안도 사람 찾는 글을 AI 로 답하고 정해진 한 줄을 보여 준다", async () => {
    const fake = await startFakeLlm(() => ({ content: "기본 청소는 15,000엔입니다." }));
    closers.push(fake.close);
    const state = await draftForAdmin("admin", "영업시간인데 사람 바꿔줘", {
      reply: { llm: { baseUrl: fake.baseUrl, model: "test-model", apiKey: null, timeoutMs: 2_000 }, faq: () => FAQ },
      limiter: new RateLimiter(10, 60_000),
    });
    expect(state).toMatchObject({ ok: true, note: "손님이 사람을 찾고 있습니다" });
    if (state.ok) expect(state.draft.startsWith(`${AI_FIRST_NOTE} `)).toBe(true);
  });
});

describe("내용 없이 사람만 찾으면 봇이 먼저", () => {
  it.each([
    ["상담연결해주세요", "pure-a"],
    ["상담원 연결", "pure-b"],
    ["사람이랑 얘기하고 싶어요", "pure-c"],
    ["대표님 바꿔주세요", "pure-d"],
    ["영업시간인데 상담원 연결해", "pure-e"],
    ["영업시간이니까 상담원 연결해", "pure-f"],
    ["상담원 연결 부탁드립니다", "pure-g"],
    ["상담원이랑 통화하고 싶어요", "pure-h"],
  ])("「%s」 → 봇 안내 + 바로연결 + 대표 새 소식", async (utterance, userId) => {
    const fake = await startFakeLlm(() => ({ content: HANDOFF_TEXT }));
    closers.push(fake.close);
    const notices: string[] = [];
    const deps: KakaoDeps = {
      config: { enabled: true, secret: SKILL_SECRET, callbackHosts: ["bot-api.kakao.com"] },
      reply: { llm: { baseUrl: fake.baseUrl, model: "test-model", apiKey: null, timeoutMs: 2_000 }, faq: () => FAQ },
      limiter: new RateLimiter(10, 60_000),
      deadlineMs: 1_000,
      postCallback: async () => {},
      onHumanRequested: async (userId) => {
        notices.push(String(userId));
      },
    };
    const result = await handleKakaoSkill({ secretHeader: SKILL_SECRET, body: skillBody(utterance, userId) }, deps);
    expect(result.status).toBe(200);
    const json = result.json as SkillResponse;
    assertNoOperatorReply(json);
    expect(json.template.outputs).toEqual([{ simpleText: { text: BOT_FIRST_REPLY_TEXT } }]);
    expect(json.template.quickReplies?.map((q) => q.label)).toEqual(["신청하기", "내 신청"]);
    expect(JSON.stringify(json)).not.toContain(HANDOFF_TEXT);
    expect(fake.requests).toHaveLength(0);
    expect(notices).toEqual([userId]);
  });

  it("질문 내용이 함께 있으면 봇 전용 답으로 바꾸지 않는다", async () => {
    const fake = await startFakeLlm((request: FakeRequest) =>
      String(request.body?.messages?.[0]?.content ?? "").startsWith(SELECT_MARKER) ? { content: "1" } : { content: HANDOFF_TEXT },
    );
    closers.push(fake.close);
    const notices: string[] = [];
    const deps: KakaoDeps = {
      config: { enabled: true, secret: SKILL_SECRET, callbackHosts: ["bot-api.kakao.com"] },
      reply: { llm: { baseUrl: fake.baseUrl, model: "test-model", apiKey: null, timeoutMs: 2_000 }, faq: () => FAQ },
      limiter: new RateLimiter(10, 60_000),
      deadlineMs: 1_000,
      postCallback: async () => {},
      onHumanRequested: async (userId) => {
        notices.push(String(userId));
      },
    };
    const result = await handleKakaoSkill(
      { secretHeader: SKILL_SECRET, body: skillBody("가구 렌탈 얼마인지 상담원 연결해 주세요", "mixed-user") },
      deps,
    );
    const json = result.json as SkillResponse;
    const output = json.template.outputs[0];
    if (!("simpleText" in output)) throw new Error("simpleText 이 없습니다");
    expect(output.simpleText.text).toBe(`${AI_FIRST_NOTE} 기본 청소는 15,000엔입니다.`);
    expect(output.simpleText.text).not.toBe(BOT_FIRST_REPLY_TEXT);
    expect(notices).toEqual(["mixed-user"]);
    expect(fake.requests.length).toBeGreaterThan(0);
  });
});
