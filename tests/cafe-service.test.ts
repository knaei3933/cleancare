import { afterEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { faqEntries, SELECT_MARKER, type FaqPick } from "../src/lib/ai/faq-select";
import { FAQ_GEN_MARKER, kakaoReply } from "../src/lib/ai/kakao-reply";
import { faqForPrompt, fillFaq, numberTokens } from "../src/lib/ai/knowledge";
import { checkAnswer, HANDOFF_TEXT } from "../src/lib/ai/policy";
import { readCombo } from "../src/lib/ai/combo";
import { isTermPriceAsk, readItemsAsk } from "../src/lib/ai/items";
import { DEFAULT_PRICES, type PriceSettings } from "../src/lib/estimate";
import { isJudge, startFakeLlm, type FakeRequest } from "./fake-llm";

/**
 * fix/cafe-service (대표 12/02 「서비스 내용 URL 반영」): 카페 게시글 5개의 내용을 FAQ(= 챗봇의 지식)에 넣었다.
 * - 대표의 물음 10개가 FAQ 의 고르기 길(AI 가 번호를 고름)로 가고, 고른 줄이 바른 내용으로 손님에게 간다
 * - 값은 /admin/prices 의 값(loadPrices → deps.prices)에서 채운다 (게시글의 값을 손으로 쓰지 않았다)
 * - 게시글의 연락처(카카오 ID·오픈채팅)·예전 연장의 문장은 넣지 않았다 (연장의 % 는 fix/term-pricing 이 정한다: 여기서는 % 를 정해 두지 않고 게시글의 문장만 본다)
 * - 대표의 답(12/02 두 번째): 상담 시간 09:00~17:00, 계단 2층 2,000엔·3~4층 3,000엔·5층 4,000엔, 구매 중고 시세 80~90%·자전거 1년 렌탈 가격
 */
const RAW = readFileSync(path.resolve(import.meta.dirname, "..", "content/ai/faq-ko.md"), "utf8");
const NOTE = "세금 별도이며 시기·지역·층수·옵션 등 조건에 따라 달라질 수 있어, 최종 금액은 상담으로 확정됩니다.";

/** 관리 화면에서 값을 바꾼 경우 (처음 값과 다르게): 답의 값이 이 값을 따라야 한다 */
const PRICES: PriceSettings = structuredClone(DEFAULT_PRICES);
PRICES.terms["1y"].upgradeWasher = 7500;
PRICES.terms["1y"].upgradeFridge = 8000;
PRICES.bicycle = 11000;
PRICES.floorSheet = 12500;
const FAQ = fillFaq(RAW, null, PRICES);
const ENTRIES = faqEntries(FAQ);
const NEW_SECTION = faqForPrompt(RAW).split("## 렌탈 상품 안내")[1] ?? "";
const NEW_LINES = faqEntries(fillFaq(`## x\n${NEW_SECTION}`, null, PRICES));

/** 질문 → 그 질문에 맞는 FAQ 줄 (가짜 AI 가 손님 글을 보고 고른다) · 답에 있어야 하는 말 */
const CASES: { q: string; line: RegExp; want: (string | RegExp)[] }[] = [
  { q: "코타츠 렌탈 있어요?", line: /^겨울 상품 렌탈\(1년\)/, want: ["코타츠(좌식의자·이불 포함, 바닥이불 제외) 14,000엔", "코타츠+전기카펫 세트 22,000엔"] },
  { q: "가구만 렌탈 돼요?", line: /^가구·생활상품 렌탈은/, want: ["가전렌탈과 함께 신청할 때만 가능하며, 가구만 따로 렌탈하는 것은 하고 있지 않습니다"] },
  { q: "자전거 도난되면?", line: /^자전거 렌탈 중의 사고/, want: ["사고·도난·분실·파손의 책임은 렌탈하신 분께 있고", "배상책임보험 가입을 추천", "펑크는 보증되지 않아"] },
  { q: "바닥 카펫 8조 몇 장?", line: /^바닥 보호 카펫 타일\(500mm×500mm\)의 필요한 장수/, want: ["8조 40~49장", "타일을 잘라 빈틈없이 맞추지는 않고", "정확한 장수는 방을 확인한 뒤 안내"] },
  { q: "기본가전 뭐 골라요?", line: /^가전렌탈 기본 요금에는/, want: ["세탁기, 냉장고, 전자렌지 또는 오븐, 밥솥 또는 토스터 중 1~4개", "최대 8개까지 추가 요금 없이", "배송비·설치비·회수비도 기본 요금에 포함"] },
  { q: "세탁기 용량 큰 거 돼요?", line: /^용량 업의/, want: ["세탁기 6~7kg 7,500엔", "냉장고 140~170L 8,000엔"] },
  { q: "제휴 부동산 혜택 있어요?", line: /^제휴 부동산 혜택:/, want: ["에어컨 청소, 세탁기 청소, 배수 막힘·변기 막힘 출동, 출장 가구 조립의 할인 혜택", "할인 금액과 대상인지는 담당자가 확인 후 안내"] },
  { q: "렌탈 끝나면 어떻게 해요?", line: /^1년 렌탈의 기간은/, want: ["수령일부터 약 12개월", "회수·연장·구매·운반 중 하나"] },
  { q: "연체하면?", line: /^가전렌탈·가구렌탈·자전거 렌탈의 연체료/, want: ["연체 1개월마다 초기 렌탈 금액의 10%", "렌탈 종료 1개월 전에 꼭 연락"] },
  { q: "이사하면 옮겨줘요?", line: /^이사할 때 렌탈 제품 운반은/, want: ["연장하시면 렌탈 제품은 무료로 운반해 드립니다(렌탈 연체 중에는 안 됩니다)", "렌탈 제품 밖의 물건 운반은 추가 요금"] },
];

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});

const sysOf = (r: FakeRequest) => String(r.body?.messages?.[0]?.content ?? "");
const userOf = (r: FakeRequest) => String(r.body?.messages?.[r.body?.messages?.length - 1]?.content ?? "");

/** 가짜 AI: 고르기는 질문의 줄 번호, 답 쓰기는 genText (없으면 넘기는 글 → 고른 줄 그대로), 판정은 judge */
async function fake(line: RegExp, genText: string | null, judge = "예") {
  return startFakeLlm((r) => {
    const sys = sysOf(r);
    if (sys.startsWith(SELECT_MARKER)) {
      const hit = sys.split("\n").find((l) => /^\d+\. /.test(l) && line.test(l.replace(/^\d+\. /, "")));
      return { content: hit ? hit.split(".")[0] : "0" };
    }
    if (isJudge(r)) return { content: judge };
    if (sys.startsWith(FAQ_GEN_MARKER)) return { content: genText ?? HANDOFF_TEXT };
    return { content: HANDOFF_TEXT };
  });
}

describe("새 줄 (렌탈 상품 안내)", () => {
  it("14 줄이 있고, 모두 세금·상담 확정의 문장으로 끝나며 출구 검사를 그대로 지난다", () => {
    expect(NEW_LINES).toHaveLength(14);
    for (const e of NEW_LINES) {
      expect(e.endsWith(NOTE), e.slice(0, 30)).toBe(true);
      expect(checkAnswer(e, FAQ)).toEqual({ ok: true, text: e });
      expect(e.length).toBeLessThan(600);
    }
  });

  it("새 줄에는 엔·% 금액이 없다 (값은 /admin/prices 의 값이 든 위의 줄들이 말한다). 자전거 구매만 1년 렌탈 가격 (20인치 = /admin/prices 의 값, 대표 12/02)", () => {
    for (const e of NEW_LINES.filter((x) => !x.startsWith("자전거 구매:"))) expect(numberTokens(e).filter((t) => /(엔|%)$/.test(t)), e.slice(0, 30)).toEqual([]);
    const bike = NEW_LINES.find((x) => x.startsWith("자전거 구매:"))!;
    // 관리 화면의 자전거 값(PRICES.bicycle = 11,000엔)이 들어가고, 26·27인치는 자전거 렌탈 줄과 같은 값
    expect(numberTokens(bike).filter((t) => /(엔|%)$/.test(t)).sort()).toEqual(["11000엔", "15000엔", "18000엔"]);
    const rent = ENTRIES.find((x) => x.startsWith("자전거 렌탈(1년)"))!;
    for (const y of ["20인치 11,000엔", "26인치 15,000엔", "27인치 18,000엔"]) {
      expect(bike).toContain(y);
      expect(rent).toContain(y);
    }
    expect(bike).toContain("2년으로 렌탈하셨어도 구매 가격은 1년 렌탈 가격과 같습니다");
    expect(bike).toContain("본사 재고가 부족하면 어려울 수");
  });

  it("게시글의 연락처·예전 연장의 문장은 넣지 않았다", () => {
    const body = faqForPrompt(RAW);
    // 게시글의 개인 카카오 ID 는 공개 저장소에 값을 적지 않는다 (REVIEW-cafe-service M1). 게시글에서 그 ID 를 부르는 말의 꼴로 본다
    expect(body).not.toMatch(/카카오톡\s*(상담\s*창구|ID|아이디)\s*[:：]|카톡\s*[:：]|아이디\s*검색/);
    expect(RAW).not.toMatch(/[a-z]{4,}\d{2}\s*(으로|로)\s*연락|카톡\s*[:：]\s*[a-z]/i);
    // 게시글의 오픈채팅·카페의 도메인 (저장소에 주소의 꼴로 적지 않게 조각을 이어 만든다)
    const DOMAINS = [["open", "kakao"].join("."), ["cafe", "naver"].join(".")];
    for (const w of ["오픈채팅", ...DOMAINS, "담당자 이름", "3,000엔 [", "4,000엔 ["]) expect(body, w).not.toContain(w);
    // 게시글의 예전 연장의 문장 (REVIEW-cafe-service M2: % 하나만 보면 fix/term-pricing 의 「6개월 연장은 50%」 와 겹친다)
    for (const w of ["초기 2년렌탈", "초기 2년 렌탈은 50%", "초기 렌탈가격의 70%", "초기 렌탈 가격의 70%", "초기 가격에 구매로"]) expect(body, w).not.toContain(w);
    // 메모(<!-- -->)에도 링크를 적지 않았다
    for (const d of DOMAINS) expect(NEW_SECTION).not.toContain(d);
    expect(NEW_SECTION).not.toMatch(/https?:\/\//);
  });

  it("상담 시간은 한 줄, 평일 09:00~17:00 (게시글 1364, 대표의 답 12/02)", () => {
    expect(ENTRIES.filter((e) => /\d{2}:\d{2}/.test(e))).toEqual([expect.stringMatching(/^상담 가능 시간은 평일 09:00~17:00\(일본 시간\)입니다\./)]);
    expect(faqForPrompt(RAW)).not.toMatch(/10:00|19:00/);
  });

  it("결제는 현장 현금으로 단정하지 않는다 (게시글끼리·신청 흐름의 계좌 입금과 다름)", () => {
    const l = ENTRIES.filter((e) => e.includes("현금"));
    expect(l).toHaveLength(1);
    expect(l[0]).toContain("현장 현금 또는 계좌 입금");
    expect(l[0]).toContain("담당자가 확인 후 안내");
  });

  it("계단: 대표의 답(12/02, 게시글 1364 의 표)의 금액은 계단 줄 한 곳에만, 2층부터 엘리베이터면 2층 요금, 실내 계단 상담", () => {
    const l = ENTRIES.filter((e) => e.startsWith("계단(엘리베이터가"));
    expect(l).toHaveLength(1);
    expect(l[0]).toContain("2층 2,000엔, 3~4층 3,000엔, 5층 4,000엔 추가이며 5층까지 들고 올라가고");
    expect(l[0]).toContain("엘리베이터가 2층부터 있는 맨션은 2층 요금이 붙습니다");
    expect(l[0]).toContain("실내 계단은 운반 중 상처가 나기 쉬워 주문 전에 꼭 상담");
    // 층의 금액(「N층 …엔」)은 이 줄에만 (손으로 적은 곳이 하나)
    expect(ENTRIES.filter((e) => /\d층 [\d,]+엔/.test(e))).toEqual(l);
    expect(faqForPrompt(RAW)).not.toMatch(/5층 3,000엔/);
  });

  it("구매: 가전·가구·바닥 카펫 중고 시세 80~90%(시세는 클린케어가 조사), 자전거 1년 렌탈 가격, 재고 부족 시 어려움", () => {
    const l = ENTRIES.filter((e) => e.includes("구매를 원하시면"));
    expect(l).toHaveLength(1);
    expect(numberTokens(l[0]).filter((t) => /엔$/.test(t))).toEqual([]);
    for (const w of ["바닥 보호 카펫 포함", "현재 중고 시세의 80~90% 가격", "시세는 클린케어가 조사해서 안내", "자전거 렌탈은 1년 렌탈 가격으로 구매하실 수 있습니다(2년으로 렌탈하셨어도 1년 렌탈 가격)", "본사 재고가 부족하면 구매가 어려울 수"]) expect(l[0]).toContain(w);
  });
});

/** 대표의 답(12/02 두 번째)의 새 물음 */
const CASES2: { q: string; line: RegExp; want: string[] }[] = [
  { q: "상담 몇 시까지?", line: /^상담 가능 시간은/, want: ["09:00~17:00"] },
  { q: "3층이고 엘리베이터 없어요", line: /^계단\(엘리베이터가/, want: ["3~4층 3,000엔"] },
  { q: "5층 계단 얼마?", line: /^계단\(엘리베이터가/, want: ["5층 4,000엔"] },
  { q: "렌탈 끝나고 사고 싶어요", line: /^가전렌탈·가구렌탈 종료 후 구매/, want: ["현재 중고 시세의 80~90% 가격"] },
  { q: "자전거 사고 싶어요", line: /^자전거 구매:/, want: ["1년 렌탈 가격으로 사실 수 있으며", "20인치 11,000엔", "2년으로 렌탈하셨어도 구매 가격은 1년 렌탈 가격과 같습니다", "렌탈 없이 자전거만 사시는 것은 담당자가 확인"] }, // 3090 이 자전거 값의 줄을 골라 「구매 안내가 없다」 고 써서 줄을 따로 두었다
];

describe("제휴 부동산의 답과 혜택의 답이 어긋나지 않는다 (fix/partner-agents 와 합친 뒤)", () => {
  const partner = () => ENTRIES.find((e) => e.startsWith("제휴 부동산:"));
  const perks = () => ENTRIES.find((e) => e.startsWith("제휴 부동산 혜택:"))!;
  it("혜택의 줄도 가전렌탈 기본 요금이 제휴 가격이라고 말하고, 금액은 말하지 않는다", () => {
    expect(perks()).toContain("가전렌탈 기본 요금이 제휴 가격으로 견적되는 것과 함께");
    expect(numberTokens(perks()).filter((t) => /(엔|%)$/.test(t))).toEqual([]);
    if (partner()) expect(partner()).toContain("가전렌탈 기본 요금은 제휴 가격으로 견적");
  });
  it("「제휴」 를 말하는 줄들은 「제휴 가격·제휴 지원·제휴 혜택·할인 혜택」 만 말하고, 비제휴보다 싸다는 금액 외의 약속(무료 등)은 없다", () => {
    for (const e of ENTRIES.filter((x) => x.includes("제휴 부동산"))) expect(e, e.slice(0, 20)).not.toMatch(/무료|공짜|반값/);
  });
});

describe("2년과 자전거 구매 (대표 12/02: 자전거 구매 = 1년 렌탈 가격, 2년으로 렌탈해도 같음)", () => {
  it.each(["2년 쓰고 자전거 사면 얼마?", "2년 렌탈하고 자전거 사고 싶은데 얼마예요?", "2년 뒤에 자전거 살 수 있어요? 가격은요?"])("「%s」 는 2년 값의 물음이 아니다 (정해진 2년의 글로 가지 않는다)", (q) => {
    expect(isTermPriceAsk(q)).toBe(false);
    expect(readItemsAsk(q, FAQ, null, PRICES)).toBeNull();
  });
  it.each(["2년이면 얼마예요?", "2년 렌탈은 얼마예요?", "자전거 2년 렌탈 얼마?"])("「%s」 는 지금처럼 2년 값의 물음", (q) => {
    expect(isTermPriceAsk(q)).toBe(true);
  });
  it("「2년 쓰고 자전거 사면 얼마?」 → 자전거 구매 줄 (1년 렌탈 가격, AI 의 답이 1.5배를 말하지 않아도 2년의 글로 바꾸지 않는다)", async () => {
    const f = await fake(/^자전거 구매:/, null);
    closers.push(f.close);
    const r = await kakaoReply("2년 쓰고 자전거 사면 얼마?", { llm: { baseUrl: f.baseUrl, model: "m", apiKey: null, timeoutMs: 2000 }, faq: () => FAQ, prices: PRICES });
    expect(r.kind === "answer" && r.text).toMatch(/^자전거 구매: [^]*20인치 11,000엔[^]*2년으로 렌탈하셨어도 구매 가격은 1년 렌탈 가격과 같습니다/);
  });
});

describe("대표의 답의 새 물음 5 개 → 카카오 답 (가짜 AI)", () => {
  it.each(CASES2.map((c) => [c.q, c] as const))("%s", async (_q, c) => {
    expect(readCombo(c.q, FAQ, PRICES)).toBeNull();
    expect(readItemsAsk(c.q, FAQ, null, PRICES)).toBeNull();
    const f = await fake(c.line, null);
    closers.push(f.close);
    const picks: FaqPick[] = [];
    const r = await kakaoReply(c.q, { llm: { baseUrl: f.baseUrl, model: "m", apiKey: null, timeoutMs: 2000 }, faq: () => FAQ, prices: PRICES }, { onPick: (p) => picks.push(p) });
    expect(picks[0]?.shape).toBe("number");
    expect(r.kind).toBe("answer");
    const text = r.kind === "answer" ? r.text : "";
    expect(text).toBe(ENTRIES.find((e) => c.line.test(e)));
    for (const w of c.want) expect(text).toContain(w);
  });
});

describe("대표의 물음 10 개: 서버의 길(조합·품목 값)이 가로채지 않고 FAQ 고르기로 간다", () => {
  it.each(CASES.map((c) => [c.q]))("%s", (q) => {
    expect(readCombo(q, FAQ, PRICES)).toBeNull();
    expect(readItemsAsk(q, FAQ, null, PRICES)).toBeNull();
  });

  it("각 물음의 줄은 FAQ 에 하나씩", () => {
    for (const c of CASES) expect(ENTRIES.filter((e) => c.line.test(e)), String(c.line)).toHaveLength(1);
  });
});

describe("대표의 물음 10 개 → 카카오 답 (가짜 AI)", () => {
  it.each(CASES.map((c) => [c.q, c] as const))("%s — AI 가 넘기면 고른 줄 그대로", async (_q, c) => {
    const f = await fake(c.line, null);
    closers.push(f.close);
    const picks: FaqPick[] = [];
    const r = await kakaoReply(c.q, { llm: { baseUrl: f.baseUrl, model: "m", apiKey: null, timeoutMs: 2000 }, faq: () => FAQ, prices: PRICES }, { onPick: (p) => picks.push(p) });
    expect(picks[0]?.shape).toBe("number");
    expect(r.kind).toBe("answer");
    const text = r.kind === "answer" ? r.text : "";
    expect(text).toBe(ENTRIES.find((e) => c.line.test(e)));
    for (const w of c.want) expect(text).toContain(w);
  });

  it("AI 가 고른 줄을 바탕으로 쓴 답이 판정을 지나면 그 답 (코타츠의 구성 줄 + 값의 줄)", async () => {
    const answer = "네, 코타츠 렌탈이 있습니다. 코타츠(좌식의자·이불 포함, 바닥이불 제외) 14,000엔이에요. " + NOTE;
    const f = await fake(/^코타츠 렌탈은/, answer, "아니요");
    closers.push(f.close);
    const r = await kakaoReply("코타츠 렌탈 있어요?", { llm: { baseUrl: f.baseUrl, model: "m", apiKey: null, timeoutMs: 2000 }, faq: () => FAQ, prices: PRICES });
    // 고른 줄(구성)에 없는 14,000엔은 그 줄 밖의 값이라 검사에 걸리면 고른 줄 그대로. 어느 쪽이든 코타츠의 바른 내용
    expect(r.kind).toBe("answer");
    expect(r.kind === "answer" && r.text).toMatch(/코타츠/);
    expect(r.kind === "answer" && r.text).not.toMatch(/9,?000엔|29,000엔/);
  });

  it("값은 관리 화면의 값을 따른다: 자전거 20인치·바닥 6조를 바꾸면 그 값으로", () => {
    expect(ENTRIES.find((e) => e.startsWith("자전거 렌탈(1년)"))).toContain("20인치 11,000엔");
    expect(ENTRIES.find((e) => e.startsWith("바닥보호카펫 렌탈"))).toContain("6조 12,500엔");
    expect(faqForPrompt(FAQ)).not.toContain("20인치 10,000엔");
  });

  it("손님 글의 「연장」 이 없는 이사 물음에 연장의 값(80% 등)을 붙이지 않는다", async () => {
    const c = CASES.find((x) => x.q === "이사하면 옮겨줘요?")!;
    const f = await fake(c.line, null);
    closers.push(f.close);
    const r = await kakaoReply(c.q, { llm: { baseUrl: f.baseUrl, model: "m", apiKey: null, timeoutMs: 2000 }, faq: () => FAQ, prices: PRICES });
    expect(r.kind === "answer" && r.text).not.toMatch(/\d+%/);
  });
});
