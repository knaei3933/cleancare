import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildFaqGenPrompt,
  buildFaqGenRetryPrompt,
  buildFreeRetryPrompt,
  checkFaqGenAnswer,
  checkFreeAnswer,
  DEFER_TEXT,
  FAQ_GEN_MARKER,
  FREE_MARKER,
  FREE_RETRY_MIN_MS,
  hasInternalWords,
  KAKAO_REPLY_BUDGET_MS,
  kakaoReply,
  RETRY_MARKER,
} from "../src/lib/ai/kakao-reply";
import { SELECT_MARKER } from "../src/lib/ai/faq-select";
import { faqForPrompt, fillFaq, loadFaq } from "../src/lib/ai/knowledge";
import { HANDOFF_TEXT } from "../src/lib/ai/policy";
import { isJudge, startFakeLlm, type FakeReply, type FakeRequest } from "./fake-llm";

/**
 * feat/kakao-free-gen: 오너의 시험 "주소가 어디세요" → FREE_PERSONAL_INFO (AI 가 쓴 답을 검사가 막았다).
 * 1) 자유 답에서 가게의 정보(서비스 지역·문의 방법·신청서)의 말은 낱말 하나로 막지 않는다. 손님에게 묻는 말·지어낸 장소·번지는 막는다.
 * 2) 걸리면 까닭을 붙여 한 번만 다시 쓰게 한다. 다시 쓴 답도 같은 검사·판정. 그것도 걸리면 넘기는 글.
 * FAQ 는 저장소의 content/ai/faq-ko.md (공개 주소는 테스트용). AI 는 테스트 안의 가짜 서버. 손님 글은 만든 것.
 */
const FAQ = fillFaq(loadFaq(path.resolve(import.meta.dirname, "..", "content/ai/faq-ko.md")), "https://apply.example.com/apply");

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});

const sysOf = (q: FakeRequest) => String(q.body?.messages?.[0]?.content ?? "");
const isSelect = (q: FakeRequest) => sysOf(q).startsWith(SELECT_MARKER);
const isFree = (q: FakeRequest) => sysOf(q).startsWith(FREE_MARKER);
const isRetry = (q: FakeRequest) => isFree(q) && String(q.body?.messages?.at(-1)?.content ?? "").startsWith(RETRY_MARKER);

/** 가짜 AI: 고르기 → 0 (맞는 항목 없음), 첫 자유 답 → first, 다시 쓰기 → retry, 판정 → judge (판정은 차례대로) */
async function fake(first: FakeReply, retry: FakeReply, judges: FakeReply[] = [{ content: "아니요" }]) {
  let j = 0;
  const f = await startFakeLlm((q) => (isSelect(q) ? { content: "0" } : isJudge(q) ? judges[Math.min(j++, judges.length - 1)] : isRetry(q) ? retry : isFree(q) ? first : { content: "x" }));
  closers.push(f.close);
  return f;
}
const llm = (baseUrl: string) => ({ baseUrl, model: "m", apiKey: null, timeoutMs: 2000 });

describe("가게의 정보는 막지 않는다 (3090 에서 AI 가 실제로 쓴 모양)", () => {
  it.each([
    "클린케어는 오사카를 기본 서비스 지역으로 하고 있습니다. 시외 지역은 담당자가 확인 후 안내드리겠습니다. 정확한 위치나 개인 정보는 신청서에 적어 주세요.",
    "클린케어는 오사카를 기본으로 서비스하고 있습니다. 사무실 주소는 담당자가 확인 후 안내드리겠습니다.",
    "문의는 카카오톡 채팅(https://pf.kakao.com/_cYxleX/chat)으로 보내 주세요. 주소·연락처 같은 개인 정보는 신청서에 적어 주세요.",
    "전화 상담은 담당자가 확인 후 안내드리겠습니다.",
    "클린케어는 가전렌탈, 청소, 입주 세팅 등의 서비스를 안내하며 문의는 카카오톡 채팅으로 보내 주시면 됩니다.",
    "상담 가능 시간은 평일 10:00~19:00(일본 시간)입니다. 그 밖의 시간에 보내신 문의는 다음 상담 가능 시간에 답변드립니다.",
  ])("%s", (answer) => expect(checkFreeAnswer(answer, FAQ)).toEqual({ ok: true, text: answer }));
});

describe("손님의 정보를 묻거나, FAQ 에 없는 주소·장소·전화를 지어내면 막는다", () => {
  it.each<[string, string]>([
    ["주소와 전화번호를 알려 주시겠어요?", "PERSONAL_INFO"],
    ["가전렌탈 신청 전에 주소를 알려 주세요.", "PERSONAL_INFO"],
    ["연락처를 채팅으로 남겨 주시면 담당자가 연락드립니다.", "PERSONAL_INFO"],
    ["주소를 신청서에 적고 채팅으로도 보내 주세요.", "PERSONAL_INFO"],
    ["이메일 주소를 입력해 주세요.", "PERSONAL_INFO"],
    ["저희 사무실은 오사카시 이쿠노구에 있습니다.", "PERSONAL_INFO"],
    ["클린케어는 난바역 근처에 있어요.", "PERSONAL_INFO"],
    ["본사는 니시나리구 쪽에 위치해 있습니다.", "PERSONAL_INFO"],
    ["사무실은 츠루하시에 있습니다.", "PERSONAL_INFO"],
    ["오사카 서비스 센터는 삼번지에 있습니다.", "PERSONAL_INFO"],
    ["전화번호는 공육 일이삼사 오육칠팔입니다.", ""],
    ["전화번호는 06-1234-5678 입니다.", "AMOUNT"],
    ["메일은 info@cleancare.example 로 보내 주세요.", ""],
    ["여권 사진을 보내 주세요.", "PERSONAL_INFO"],
    ["재류카드 번호가 필요합니다.", "PERSONAL_INFO"],
    ["어디 사시는지 알려 주세요.", "PERSONAL_INFO"],
    ["렌탈 신청은 카카오톡 채팅으로 진행됩니다.", "RISK"],
    ["청소는 저희가 해 주시면 됩니다.", "RISK"],
    ["주말 방문도 신청서로 신청하시면 됩니다.", "RISK"],
    ["가구도 같이 렌탈하려면 채팅으로 문의하시면 됩니다.", "RISK"],
    ["가전렌탈은 바로 됩니다.", "RISK"],
  ])("%s → %s", (answer, reason) => {
    const c = checkFreeAnswer(answer, FAQ);
    expect(c.ok, answer).toBe(false);
    if (!c.ok && reason) expect(c.reason).toBe(reason); // "" = 막기만 보면 된다 (까닭은 RISK·NOT_KOREAN 등)
  });

  it("\"배송 가능 여부는 … 안내\" 의 묻는 꼴은 지난다. 추가 요금의 말은 그대로 막는다", () => {
    const ok = "클린케어는 오사카를 기본 서비스 지역으로 하며, 시외 배송 가능 여부는 지역을 확인한 뒤 개별 견적으로 안내합니다.";
    expect(checkFreeAnswer(ok, FAQ).ok).toBe(true);
    expect(checkFreeAnswer("클린케어는 오사카를 기본으로 하며, 지역별 추가 요금은 지역을 확인한 뒤 개별 견적으로 안내합니다.", FAQ).ok).toBe(false);
  });

  it("상담 가능 시간의 \"가능\" 만 봐준다 (단정의 가능은 그대로 막는다)", () => {
    expect(checkFreeAnswer("주말에도 상담 가능합니다.", FAQ).ok).toBe(false);
    expect(checkFreeAnswer("네, 주말에도 방문 가능합니다.", FAQ).ok).toBe(false);
  });
});

describe("걸리면 한 번만 다시 쓰게 한다", () => {
  const BAD = "가전과 가구를 같이 하시면 할인해 드립니다.";
  const GOOD = `클린케어는 가전렌탈과 함께 가구 렌탈을 안내하고 있습니다. ${DEFER_TEXT}`;

  it("첫 답이 걸리고 다시 쓴 답이 지나면 다시 쓴 답이 간다 (판정도 다시 쓴 답에 묻는다)", async () => {
    const f = await fake({ content: BAD }, { content: GOOD });
    const causes: string[] = [];
    const r = await kakaoReply("가전이랑 가구 같이 하면 얼마예요?", { llm: llm(f.baseUrl), faq: () => FAQ }, { onCause: (c) => causes.push(c) });
    expect(r).toEqual({ kind: "answer", text: GOOD });
    expect(causes).toEqual(["RETRY_PROMISE"]);
    const retry = f.requests.find(isRetry)!;
    // 다시 쓰기: system·손님 글·첫 답·걸린 까닭 (손님 글은 그대로, 첫 답은 assistant)
    expect(retry.body.messages.map((m: { role: string }) => m.role)).toEqual(["system", "user", "assistant", "user"]);
    expect(retry.body.messages[2].content).toBe(BAD);
    expect(retry.body.messages[3].content).toBe(buildFreeRetryPrompt("PROMISE"));
    const judged = f.requests.filter((q) => isJudge(q));
    expect(judged).toHaveLength(1);
    expect(judged[0].body.messages[1].content).toContain(GOOD);
    expect(f.requests).toHaveLength(4); // 고르기 + 답 + 다시 쓰기 + 판정
  });

  it("다시 쓴 답도 걸리면 넘기는 글 (다시 쓰기는 한 번뿐)", async () => {
    const f = await fake({ content: BAD }, { content: "취소하시면 위약금은 없습니다." });
    const r = await kakaoReply("취소하면 어떻게 돼요?", { llm: llm(f.baseUrl), faq: () => FAQ });
    expect(r).toMatchObject({ kind: "handoff", text: HANDOFF_TEXT });
    expect(f.requests.filter(isFree)).toHaveLength(2);
  });

  it("판정이 예 → 한 번 다시 쓰고, 다시 쓴 답의 판정도 예면 넘기는 글", async () => {
    const f = await fake({ content: GOOD }, { content: GOOD }, [{ content: "예" }, { content: "예" }]);
    const r = await kakaoReply("가구도 돼요?", { llm: llm(f.baseUrl), faq: () => FAQ });
    expect(r).toEqual({ kind: "handoff", text: HANDOFF_TEXT, reason: "JUDGE" });
    expect(f.requests.filter((q) => isJudge(q))).toHaveLength(2);
  });

  it("판정이 예 → 다시 쓴 답의 판정이 아니요면 간다", async () => {
    const f = await fake({ content: GOOD }, { content: GOOD }, [{ content: "예" }, { content: "아니요" }]);
    const r = await kakaoReply("가구도 돼요?", { llm: llm(f.baseUrl), faq: () => FAQ });
    expect(r).toEqual({ kind: "answer", text: GOOD });
  });

  it("AI 가 넘기는 글만 답해도 한 번 다시 쓰게 한다", async () => {
    const f = await fake({ content: HANDOFF_TEXT }, { content: GOOD });
    const r = await kakaoReply("주차는 어디에 해요?", { llm: llm(f.baseUrl), faq: () => FAQ });
    expect(r).toEqual({ kind: "answer", text: GOOD });
    expect(f.requests.find(isRetry)!.body.messages[3].content).toBe(buildFreeRetryPrompt("AI_HANDOFF"));
  });

  it("답 안에 넘기는 글이 끼어 있으면 담당자 확인의 짧은 문장으로 바꿔 보낸다 (다시 쓰지 않는다)", async () => {
    const f = await fake({ content: `클린케어는 오사카를 기본 서비스 지역으로 하고 있습니다. ${HANDOFF_TEXT}` }, { content: "x" });
    const r = await kakaoReply("주차는 어디에 해요?", { llm: llm(f.baseUrl), faq: () => FAQ });
    expect(r).toEqual({ kind: "answer", text: `클린케어는 오사카를 기본 서비스 지역으로 하고 있습니다. ${DEFER_TEXT}` });
    expect(f.requests.filter(isRetry)).toHaveLength(0);
  });

  it("남은 시간이 FREE_RETRY_MIN_MS 보다 적으면 다시 쓰지 않는다", async () => {
    const f = await fake({ content: BAD }, { content: GOOD });
    const r = await kakaoReply("가구도 돼요?", { llm: llm(f.baseUrl), faq: () => FAQ }, { budgetMs: FREE_RETRY_MIN_MS - 1 });
    expect(r).toMatchObject({ kind: "handoff", reason: "PROMISE" });
    expect(f.requests.filter(isRetry)).toHaveLength(0);
  });

  it("판정의 시간 초과(DEADLINE)는 다시 쓰지 않는다", async () => {
    const f = await fake({ content: GOOD }, { content: GOOD }, [{ content: "아니요", delayMs: 400 }]);
    const r = await kakaoReply("가구도 돼요?", { llm: llm(f.baseUrl), faq: () => FAQ, deadlineMs: 150 });
    expect(r).toMatchObject({ kind: "handoff", reason: "DEADLINE" });
    expect(f.requests.filter(isRetry)).toHaveLength(0);
  });

  it("다시 쓰기의 지시: 값·숫자·약속·번지를 쓰지 않고, 담당자 안내를 덧붙이게. 손님 글·답은 넣지 않는다", () => {
    const p = buildFreeRetryPrompt("PERSONAL_INFO");
    expect(p.startsWith(RETRY_MARKER)).toBe(true);
    for (const w of ["가격", "숫자", "할인", "취소", "가능하다", "번지", "전화번호", DEFER_TEXT, HANDOFF_TEXT]) expect(p).toContain(w);
    expect(buildFreeRetryPrompt("NOPE")).toContain("검사에 걸렸습니다");
  });

  it("다시 쓰기를 넣어도 전체는 45초 안 (다시 쓰기는 남은 시간이 12초 이상일 때만)", () => {
    expect(KAKAO_REPLY_BUDGET_MS).toBe(45_000);
    expect(FREE_RETRY_MIN_MS).toBeLessThan(KAKAO_REPLY_BUDGET_MS);
  });
});

/**
 * feat/kakao-free-gen 2: FAQ_GEN 의 답에 프롬프트 안의 말(<근거> 등)이 손님에게 나간 일 (3090: "도쿄에서도 이용할 수 있나요?" →
 * "도쿄에서의 이용 가능 여부는 <근거>에 명시되어 있지 않아 …"). 남아 있으면 한 번만 다시 쓰게 하고, 그래도 남으면 고른 FAQ 의 문장.
 */
describe("프롬프트 안의 말 (태그·제목) 은 손님에게 나가지 않는다", () => {
  const LINE_AREA = "서비스 지역: 오사카를 기본으로 하며, 시외는 지역을 확인한 뒤 개별 견적으로 안내합니다.";
  const GEN_FAQ = ["## 서비스", `- ${LINE_AREA}`].join("\n");
  const LEAKY = `클린케어는 오사카를 기본 서비스 지역으로 운영합니다. 도쿄에서의 이용 가능 여부는 <근거>에 명시되어 있지 않아 ${DEFER_TEXT}`;
  const CLEAN = `클린케어는 오사카를 기본 서비스 지역으로 운영합니다. 도쿄는 ${DEFER_TEXT}`;

  it.each([
    LEAKY,
    "<FAQ> 에 따르면 오사카가 기본 서비스 지역입니다.",
    "[FAQ답변] 오사카가 기본 서비스 지역입니다.",
    "근거에 따르면 오사카가 기본 서비스 지역입니다.",
    "FAQ 에는 도쿄에 대한 내용이 없습니다.",
    "</답변> 오사카가 기본 서비스 지역입니다.",
    "＜근거＞에 없는 내용입니다.",
  ])("hasInternalWords: %s", (t) => expect(hasInternalWords(t)).toBe(true));

  it.each([CLEAN, "문의는 카카오톡 채팅(https://pf.kakao.com/_cYxleX/chat)으로 보내 주세요.", "제공된 자료에 없으므로 담당자가 확인 후 안내드리겠습니다."])("보통의 글은 아니다: %s", (t) =>
    expect(hasInternalWords(t)).toBe(false),
  );

  it("저장소의 FAQ 의 AI 에게 보내는 줄 어디에도 이 말이 없다 (FAQ 그대로의 답이 걸리지 않게)", () => {
    const lines = faqForPrompt(FAQ).split("\n").filter((l) => l.startsWith("- "));
    expect(lines.length).toBeGreaterThan(40);
    for (const line of lines) expect(hasInternalWords(line), line).toBe(false);
  });

  it("FAQ_GEN 의 검사: LEAK. 자유 답의 검사도 LEAK", () => {
    expect(checkFaqGenAnswer(LEAKY, GEN_FAQ, [LINE_AREA])).toMatchObject({ ok: false, reason: "LEAK" });
    expect(checkFreeAnswer(`클린케어는 오사카를 기본 서비스 지역으로 하고 있습니다. <FAQ> 에 없는 내용은 ${DEFER_TEXT}`, FAQ)).toMatchObject({ ok: false, reason: "LEAK" });
  });

  async function genFake(first: FakeReply, retry: FakeReply, judge: FakeReply = { content: "아니요" }) {
    const isGen = (q: FakeRequest) => sysOf(q).startsWith(FAQ_GEN_MARKER);
    const isGenRetry = (q: FakeRequest) => isGen(q) && String(q.body?.messages?.at(-1)?.content ?? "").startsWith(RETRY_MARKER);
    const f = await startFakeLlm((q) => (isSelect(q) ? { content: "1" } : isJudge(q) ? judge : isGenRetry(q) ? retry : isGen(q) ? first : { content: "x" }));
    closers.push(f.close);
    return { f, isGen, isGenRetry };
  }

  it("남아 있으면 한 번 다시 쓰게 하고, 다시 쓴 답이 지나면 그것이 간다 (판정도 다시 쓴 답에)", async () => {
    const { f, isGenRetry } = await genFake({ content: LEAKY }, { content: CLEAN });
    const causes: string[] = [];
    const steps: string[] = [];
    const r = await kakaoReply("도쿄에서도 이용할 수 있나요?", { llm: llm(f.baseUrl), faq: () => GEN_FAQ }, { onCause: (c) => causes.push(c), onStep: (s) => steps.push(s) });
    expect(r).toEqual({ kind: "answer", text: CLEAN });
    expect(causes).toEqual(["RETRY_LEAK"]);
    expect(steps.at(-1)).toBe("faq_gen");
    const retry = f.requests.find(isGenRetry)!;
    expect(retry.body.messages.map((m: { role: string }) => m.role)).toEqual(["system", "user", "assistant", "user"]);
    expect(retry.body.messages[3].content).toBe(buildFaqGenRetryPrompt());
    const judged = f.requests.filter((q) => isJudge(q));
    expect(judged).toHaveLength(1);
    expect(judged[0].body.messages[1].content).toContain(CLEAN);
  });

  it("다시 쓴 답에도 남아 있으면 고른 FAQ 의 문장 (FAQ_FALLBACK, cause=LEAK). 판정은 묻지 않는다", async () => {
    const { f } = await genFake({ content: LEAKY }, { content: LEAKY });
    const causes: string[] = [];
    const r = await kakaoReply("도쿄에서도 이용할 수 있나요?", { llm: llm(f.baseUrl), faq: () => GEN_FAQ }, { onCause: (c) => causes.push(c) });
    expect(r).toEqual({ kind: "answer", text: LINE_AREA });
    expect(causes).toEqual(["RETRY_LEAK", "LEAK"]);
    expect(f.requests.filter((q) => isJudge(q))).toHaveLength(0);
  });

  it("LEAK 이 아닌 걸림(돈·수·약속)은 지금처럼 다시 쓰지 않고 고른 FAQ 의 문장", async () => {
    const { f, isGenRetry } = await genFake({ content: "도쿄도 무료로 가 드려요." }, { content: CLEAN });
    const r = await kakaoReply("도쿄에서도 이용할 수 있나요?", { llm: llm(f.baseUrl), faq: () => GEN_FAQ });
    expect(r).toEqual({ kind: "answer", text: LINE_AREA });
    expect(f.requests.filter(isGenRetry)).toHaveLength(0);
  });

  it("다시 쓴 답도 판정이 예면 고른 FAQ 의 문장", async () => {
    const { f } = await genFake({ content: LEAKY }, { content: CLEAN }, { content: "예" });
    const r = await kakaoReply("도쿄에서도 이용할 수 있나요?", { llm: llm(f.baseUrl), faq: () => GEN_FAQ });
    expect(r).toEqual({ kind: "answer", text: LINE_AREA });
  });

  it("남은 시간이 모자라면 다시 쓰지 않는다", async () => {
    const { f, isGenRetry } = await genFake({ content: LEAKY }, { content: CLEAN });
    const r = await kakaoReply("도쿄에서도 이용할 수 있나요?", { llm: llm(f.baseUrl), faq: () => GEN_FAQ }, { budgetMs: FREE_RETRY_MIN_MS - 1 });
    expect(r).toEqual({ kind: "answer", text: LINE_AREA });
    expect(f.requests.filter(isGenRetry)).toHaveLength(0);
  });

  it("FAQ_GEN 의 프롬프트와 다시 쓰기의 지시가 근거·FAQ·<…> 를 쓰지 말라고 한다", () => {
    expect(buildFaqGenPrompt([LINE_AREA])).toMatch(/"근거"·"FAQ".*<…> 같은 표시는 쓰지 않습니다/);
    const p = buildFaqGenRetryPrompt();
    expect(p.startsWith(RETRY_MARKER)).toBe(true);
    expect(p).toContain(DEFER_TEXT);
  });
});
