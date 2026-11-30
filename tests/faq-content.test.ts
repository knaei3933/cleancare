import { afterEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { faqEntries, selectFaqReply, SELECT_MARKER } from "../src/lib/ai/faq-select";
import { allowedAmounts, amountMentions, APPLY_URL_FALLBACK, faqForPrompt, fillFaq, KAKAO_CHAT_URL, WORD_NUMBER, findDomains, findLinks, numberTokens } from "../src/lib/ai/knowledge";
import { draftForAdmin } from "../src/lib/ai/draft";
import { answerIssues, checkAnswer, HANDOFF_TEXT, JUDGE_MARKER } from "../src/lib/ai/policy";
import { RateLimiter } from "../src/lib/ai/rate-limit";
import { isJudge, startFakeLlm, type FakeRequest } from "./fake-llm";

/**
 * 저장소의 content/ai/faq-ko.md (실제 요금·서비스. 출처는 REPORT-faq.md).
 * faq-only 에서는 고른 한 줄이 그대로 손님에게 가므로, 한 줄 한 줄이 그대로 내보낼 수 있는 답이어야 한다.
 */
// 손님에게 가는 모양으로 ({{APPLY_URL}} 을 바꾼 뒤. 공개 주소가 있을 때는 tests/faq-link.test.ts)
const FAQ = fillFaq(readFileSync(path.resolve(import.meta.dirname, "..", "content/ai/faq-ko.md"), "utf8"), null);
const ENTRIES = faqEntries(FAQ);
const NOTE = "세금 별도이며 시기·지역·층수·옵션 등 조건에 따라 달라질 수 있어, 최종 금액은 상담으로 확정됩니다.";

describe("faq-ko.md 의 항목 (faq-only 로 그대로 나가는 줄)", () => {
  it("빈칸이 아닌 항목이 충분히 있다", () => {
    expect(ENTRIES.length).toBeGreaterThanOrEqual(40);
  });

  it("신청서 링크·개인 정보·상담 가능 시간·문의하기 줄 밖의 모든 답이 세금·시기·지역·층수·옵션·상담 확정의 한 문장으로 끝난다", () => {
    const without = ENTRIES.filter((e) => !e.endsWith(NOTE));
    expect(without).toEqual([
      `입주 신청은 신청서로 받습니다. ${APPLY_URL_FALLBACK}`,
      "주소·연락처 같은 개인 정보는 채팅이 아니라 신청서에 적어 주세요.",
      "상담 가능 시간은 평일 10:00~19:00(일본 시간)입니다. 그 밖의 시간(주말·일본 공휴일 포함)에 보내신 문의는 다음 상담 가능 시간에 답변드립니다.",
      `문의는 카카오톡 채팅(${KAKAO_CHAT_URL})으로 보내 주세요.`,
    ]);
  });

  it.each(ENTRIES.map((e) => [e.slice(0, 30), e]))("출구 검사를 그대로 지난다: %s…", (_k, e) => {
    expect(checkAnswer(e, FAQ)).toEqual({ ok: true, text: e });
  });

  it("링크·도메인은 문의하기의 카카오톡 채팅(고정) 하나뿐, 전화번호 모양·카페 주소가 없다 (AI 에게 가는 부분. 신청서 주소는 {{APPLY_URL}} 로 앱이 채운다)", () => {
    const body = faqForPrompt(FAQ);
    expect(findLinks(body)).toEqual([KAKAO_CHAT_URL]);
    expect(findDomains(body)).toEqual(["pf.kakao.com"]);
    expect(body).not.toMatch(/\d{2,4}-\d{2,4}-\d{3,4}/);
    expect(body.split(KAKAO_CHAT_URL).join(" ")).not.toMatch(/cafe|naver|daum|tistory|kakao\.com|open\.kakao/i);
  });

  it("할인·무료·후기 이벤트는 넣지 않았다 (대표님이 직접 답하는 것)", () => {
    const body = faqForPrompt(FAQ);
    for (const w of ["할인", "무료", "후기", "이벤트", "공짜"]) expect(body).not.toContain(w);
  });

  it("미확인·확인 필요·통화 단위 생략의 금액은 넣지 않았다", () => {
    const a = allowedAmounts(FAQ);
    // 스마트TV 21,000(단위 생략)·제휴 2년 60,000엔(확인 필요)·후기 38,000엔·과거 30,000/35,000엔·과거 개별 에어컨 17,500엔
    for (const n of ["21000", "21000엔", "60000엔", "38000엔", "30000엔", "35000엔", "17500엔"]) expect(a.has(n)).toBe(false);
  });

  it("넣은 기본 금액은 FAQ 에서 말할 수 있는 금액이다", () => {
    const a = allowedAmounts(FAQ);
    for (const n of ["45000엔", "40000엔", "67500엔", "7000엔", "1000엔", "16000엔", "25000엔", "10000엔", "15000엔", "5000엔", "80%", "10%"]) expect(a.has(n)).toBe(true);
  });
});

/** 질문 → 답이 되는 항목에만 있는 말 (가짜 AI 는 이 말이 든 항목의 번호를 고른다) */
const CASES: [string, string, string | null][] = [
  ["가전렌탈 1년 얼마예요?", "가전렌탈 1년의 안내 기준 금액은", "45,000엔"],
  ["2년 렌탈은요?", "가전렌탈 2년의 안내 기준 금액은", "67,500엔"],
  ["제휴부동산이면 왜 40,000엔이에요?", "5,000엔을 지원", "40,000엔"],
  ["기본가전은 몇 개까지 골라요?", "최대 8개", null],
  ["세탁기 용량 몇 키로예요?", "4.2kg", null],
  ["세탁기 큰 걸로 바꾸면 추가 얼마예요?", "용량 업의", "7,000엔"],
  ["급수호스 추가 돼요?", "급수호스", "1,000엔"],
  ["드라이기 추가하면?", "추가가전의 안내 기준 금액은 멀티탭", "2,000엔"],
  ["TV 도 빌릴 수 있어요?", "TV 렌탈의", "17,000엔"],
  ["전등 없는데 빌려요?", "실링라이트", "4,000엔"],
  ["서큘레이터 얼마예요?", "서큘레이터", null],
  ["가구만 빌릴 수 있나요?", "가구만 따로", null],
  ["싱글침대 렌탈 얼마?", "침대 렌탈(1년)의", "16,000엔"],
  ["책상이랑 의자는요?", "책상 렌탈", "8,000엔"],
  ["커튼 있어요?", "커튼 5,000엔", "5,000엔"],
  ["코타츠 렌탈해요?", "코타츠", "14,000엔"],
  ["바닥 보호 카펫 8조는?", "바닥보호카펫", "14,000엔"],
  ["자전거 렌탈 있나요?", "자전거 렌탈(1년)", "15,000엔"],
  ["중고 가전 세트 사고 싶어요", "3종 세트 판매(", "25,000엔"],
  ["에어컨 청소 얼마예요?", "에어컨 청소의", "10,000엔"],
  ["에어컨 설치비는?", "에어컨 기본 설치", "15,000엔"],
  ["세탁기 청소도 해요?", "세탁기 청소 요금", null],
  ["방역도 하나요?", "방역 소독", null],
  ["귀국할 때 짐 처분해 주나요?", "귀국짐 처분·수거는", null],
  ["입주 세팅 도와주세요", "입주 세팅은", null],
  ["렌탈 기간이 어떻게 돼요?", "약 12개월", null],
  ["연장하면 얼마예요?", "80%로", "80%"],
  ["끝나고 사도 돼요?", "중고 시세", null],
  ["회수는 언제 해요?", "회수는 남은", null],
  ["연체되면요?", "연체료", "10%"],
  ["중간에 해약하면요?", "중도 해약", null],
  ["고장 나면 어떻게 해요?", "가전렌탈의 보증은", null],
  ["산 가전 보증은요?", "세트 판매의 보증", null],
  ["이사하면 가전 옮겨 주나요?", "운반은", null],
  ["엘리베이터 없는 4층이에요", "계단 추가 요금", null],
  ["카드 결제 돼요?", "현금", null],
  ["배송은 언제 와요?", "입주 다음날", null],
  ["어디까지 와요?", "서비스 지역:", null],
];

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});

describe("faq-only 고르기: 새 항목이 바르게 나간다", () => {
  it("각 질문의 열쇠말은 항목 하나에만 있다 (고른 번호가 하나로 정해진다)", () => {
    for (const [, key] of CASES) expect(ENTRIES.filter((e) => e.includes(key)), key).toHaveLength(1);
  });

  it.each(CASES)("「%s」 → 「%s」 항목 그대로", async (q, key, amount) => {
    const want = ENTRIES.findIndex((e) => e.includes(key));
    const f = await startFakeLlm((r: FakeRequest) => {
      const sys = String(r.body?.messages?.[0]?.content ?? "");
      if (!sys.startsWith(SELECT_MARKER)) return { content: "할인해 드릴게요" };
      // 고르기 요청에 실린 번호 목록에서 열쇠말이 든 줄의 번호를 고른다 (프롬프트에 항목이 그대로 실렸는지도 본다)
      const line = sys.split("\n").find((l) => /^\d+\. /.test(l) && l.includes(key));
      return { content: line ? line.split(".")[0] : "0" };
    });
    closers.push(f.close);
    const r = await selectFaqReply(q, { llm: { baseUrl: f.baseUrl, model: "m", apiKey: null, timeoutMs: 2000 }, faq: () => FAQ });
    expect(r).toEqual({ kind: "answer", text: ENTRIES[want] });
    if (r.kind === "answer") {
      expect(r.text).toContain(NOTE);
      if (amount) expect(r.text).toContain(amount);
      else expect(r.text).not.toMatch(/\d엔/);
    }
    expect(f.requests).toHaveLength(1);
  });
});

/** 검수 H1: 금액은 "안내 기준 금액" 으로만 (값 그대로, 말투만 단정하지 않게) */
describe("H1: 금액을 단정하지 않는다", () => {
  it("엔 금액이 있는 줄은 모두 「안내 기준 금액」 이라고 쓰고, 「요금은 …엔」 처럼 단정하지 않는다", () => {
    const money = ENTRIES.filter((e) => /\d엔/.test(e));
    expect(money.length).toBeGreaterThanOrEqual(20);
    for (const e of money) expect(e, e.slice(0, 30)).toContain("안내 기준 금액");
    for (const e of ENTRIES) expect(e).not.toMatch(/요금은 [^.]*\d엔/);
  });
});

/** 검수 M1: 연장·구매·연체·보증은 품목마다 원문대로 (자전거·2년은 다른 값이 있어 상담) */
describe("M1: 연장·구매의 조건을 다른 품목에 넓히지 않는다", () => {
  const line = (k: string) => ENTRIES.filter((e) => e.includes(k));
  it("연장 80% 는 가전·가구 1년에만, 2년·자전거는 상담", () => {
    const l = line("80%로");
    expect(l).toHaveLength(1);
    expect(l[0]).toMatch(/^가전렌탈·가구렌탈\(1년\)의 연장은/);
    expect(l[0]).toContain("2년 렌탈과 자전거 렌탈의 연장 조건은 상담으로 안내");
    // 자전거의 70%·2년의 50% 는 넣지 않는다
    expect(allowedAmounts(FAQ).has("70%")).toBe(false);
    expect(allowedAmounts(FAQ).has("50%")).toBe(false);
  });
  it("구매 80~90% 는 가전·가구에만, 자전거는 원문대로 초기 가격", () => {
    const l = line("중고 시세");
    expect(l).toHaveLength(1);
    expect(l[0]).toMatch(/^가전렌탈·가구렌탈 종료 후 구매/);
    expect(l[0]).toContain("자전거 렌탈의 구매는 초기 가격");
  });
  it("연체 10%·보증도 가전(·가구)에만 붙이고, 자전거는 상담", () => {
    expect(line("연체료")[0]).toMatch(/^가전렌탈·가구렌탈의 연체료/);
    expect(line("연체료")[0]).toContain("자전거 렌탈의 연체 조건은 상담");
    expect(line("노후화")[0]).toMatch(/^가전렌탈의 보증은/);
    expect(line("노후화")[0]).toContain("자전거와 가구의 보증 범위는 상담");
  });
  it("1년 렌탈의 기간만 12개월 이라고 말한다 (2년 렌탈에 넓히지 않는다)", () => {
    expect(line("약 12개월")[0]).toMatch(/^1년 렌탈의 기간은/);
  });
});

/**
 * 검수 L1: 기대 금액을 FAQ 파일에서 뽑지 않고 자료(prices_services.md 2~5 절)에서 손으로 적는다.
 * 줄마다 "엔·% 금액의 모음" 이 정확히 같아야 한다 → 26,000→28,000 같은 변경·빠짐·더함이 걸린다.
 */
const PRICES: [string, string[]][] = [
  ["가전렌탈 1년의", ["45000엔", "40000엔"]],
  ["가전렌탈 2년의", ["67500엔"]],
  ["5,000엔을 지원", ["40000엔", "5000엔"]],
  ["용량 업의", ["7000엔", "7000엔"]],
  ["배수 엘보", ["1000엔"]],
  ["추가가전의 안내 기준 금액은 멀티탭", ["500엔", "1500엔", "2000엔", "4000엔", "4000엔", "5000엔", "6000엔"]],
  ["TV 렌탈의", ["17000엔"]],
  ["실링라이트", ["4000엔", "6000엔", "8000엔", "10000엔"]],
  ["침대 렌탈(1년)의", ["16000엔", "26000엔"]],
  ["책상 렌탈", ["8000엔", "10000엔", "1000엔"]],
  ["침대 밑 서랍", ["2000엔", "4000엔", "7000엔", "10000엔", "12000엔"]],
  ["수납·커튼", ["3000엔", "3000엔", "3000엔", "5000엔"]],
  ["침구 렌탈", ["5000엔", "5000엔", "6000엔", "2000엔"]],
  ["겨울 상품", ["14000엔", "15000엔", "22000엔"]],
  ["세탁봉", ["2000엔"]],
  ["바닥보호카펫", ["12000엔", "13000엔", "14000엔", "16000엔", "20000엔", "22000엔", "24000엔"]],
  ["자전거 렌탈(1년)", ["10000엔", "15000엔", "18000엔"]],
  ["3종 세트 판매(", ["25000엔", "10%"]],
  ["에어컨 청소의", ["10000엔", "10%"]],
  ["에어컨 기본 설치", ["15000엔", "5000엔"]],
  ["80%로", ["80%"]],
  ["중고 시세", ["80%", "90%"]], // 재검수 R-L2: "80~90%" 의 80 도 본다 (아래 money 가 "80%~90%" 로 읽는다)
  ["연체료", ["10%"]],
];
/** 줄의 엔·% 금액. "80~90%" 는 앞의 수에도 % 를 붙여 "80%"·"90%" 로 (재검수 R-L2) */
const money = (e: string) =>
  numberTokens(e.replace(/(\d+)\s*~\s*(\d+)\s*%/g, "$1%~$2%"))
    .filter((t) => /(엔|%)$/.test(t))
    .sort();

describe("L1: 줄마다 금액이 자료와 같다 (독립된 기대값)", () => {
  it.each(PRICES)("%s → %j", (key, want) => {
    const l = ENTRIES.filter((e) => e.includes(key));
    expect(l, key).toHaveLength(1);
    expect(money(l[0])).toEqual([...want].sort());
  });
  it("표에 없는 줄에는 엔·% 금액이 없다 (금액이 몰래 더해지지 않는다)", () => {
    const listed = new Set(PRICES.map(([k]) => ENTRIES.find((e) => e.includes(k))));
    for (const e of ENTRIES.filter((x) => !listed.has(x))) expect(money(e), e.slice(0, 30)).toEqual([]);
  });
});

/** 검수 L1: 질문을 보고 고르는 가짜 AI (열쇠말이 아니라 손님 글의 낱말로 고른다) */
describe("L1: 질문을 보는 가짜 AI 로 고르기", () => {
  const RULES: [RegExp, RegExp][] = [
    [/세미더블/, /^침대 렌탈/],
    [/코타츠/, /^겨울 상품/],
    [/자전거.*연장|연장.*자전거/, /^가전렌탈·가구렌탈\(1년\)의 연장/],
    [/에어컨.*(청소|세척)/, /^에어컨 청소/],
    [/떼|탈거/, /^에어컨 기본 설치/],
  ];
  it.each([
    ["세미더블 침대 얼마예요?", "26,000엔"],
    ["겨울에 코타츠 쓰고 싶어요", "14,000엔"],
    ["자전거 연장하면 몇 %예요?", "자전거 렌탈의 연장 조건은 상담"],
    ["에어컨 세척 비용은요?", "10,000엔"],
    ["에어컨 떼어 가는 것만 돼요?", "5,000엔"],
  ])("「%s」 → 「%s」 가 든 답", async (q, want) => {
    const f = await startFakeLlm((r: FakeRequest) => {
      const sys = String(r.body?.messages?.[0]?.content ?? "");
      const user = String(r.body?.messages?.[1]?.content ?? "");
      const rule = RULES.find(([qr]) => qr.test(user));
      const line = rule && sys.split("\n").find((l) => /^\d+\. /.test(l) && rule[1].test(l.replace(/^\d+\. /, "")));
      return { content: line ? line.split(".")[0] : "0" };
    });
    closers.push(f.close);
    const r = await selectFaqReply(q, { llm: { baseUrl: f.baseUrl, model: "m", apiKey: null, timeoutMs: 2000 }, faq: () => FAQ });
    expect(r.kind).toBe("answer");
    expect(r.kind === "answer" && r.text).toContain(want);
  });
});


/**
 * 재검수 2 (코디네이터 판단): 품목을 낱말로 맞추는 방식은 그만두고, 초안에 금액이 하나라도 있으면 늘 금액 확인의 경고.
 * 경고에는 금액마다 FAQ 에서 같은 금액이 있는 줄(품목 — 금액)을, 없으면 "FAQ 에 없는 금액" 을 낸다.
 * 아래는 지금까지의 검수의 예 전부 (바른 답·틀린 답 모두 경고가 나야 한다).
 */
const EXAMPLES: Record<string, string[]> = {
  // 검수 1회째 M2 (품목이 다른 금액·품목 없는 금액·계산)
  "M2-bad": [
    "요금은 １２，０００엔입니다.", "요금은 12000 JPY입니다.", "It costs 12,000 yen.", "요금은 12000yen입니다.", "요금은 12\u200b000엔입니다.",
    "1.2만 엔입니다.", "15,000엔에서 3,000엔 빼서 12,000엔", "에어컨 청소는 15,000엔입니다.", "기본 청소는 12,000엔이에요.",
    "45,000엔에서 5,000엔 빼서 40,000엔이에요.", "커튼은 3,000엔이에요.", "세미더블침대는 16,000엔이에요.", "자전거 연장은 80%예요.",
    "자전거는 중고 시세의 80% 가격으로 살 수 있어요.", "세탁기 청소는 5,000엔입니다.",
  ],
  "M2-good": [
    "싱글침대 렌탈은 16,000엔이에요.", "세미더블 침대는 26,000엔입니다.", "에어컨 청소는 10,000엔이에요.", "전기포트는 1,500엔 추가예요.",
    "추가가전 전기포트는 1,500엔이에요.", "세탁기 용량 업은 7,000엔이에요.", "커튼은 5,000엔이에요.", "가전렌탈 연장은 초기 렌탈 요금의 80%예요.",
    "가전렌탈 1년은 45,000엔이에요.", "자전거 26인치는 15,000엔이에요.",
  ],
  // 재검수 1회째 R-M1 의 13 예
  "R-M1": [
    "세탁기는 2,000엔이에요.", "청소기는 10,000엔이에요.", "전기포트는 5,000엔이에요.", "전기카펫은 5,000엔이에요.", "전기요금은 5,000엔이에요.",
    "가전렌탈 2년은 45,000엔이에요.", "가전렌탈 1년은 67,500엔이에요.", "제휴부동산 이용 고객의 2년은 40,000엔이에요.", "제휴부동산 고객은 12,000엔이에요.",
    "자전거 20인치는 18,000엔이에요.", "침대 밑 서랍 1개는 12,000엔이에요.", "실링라이트 12조는 4,000엔이에요.", "책상 100사이즈는 10,000엔이에요.",
  ],
  // 재검수 1회째 R-L1 의 13 예 (바른 답)
  "R-L1": [
    "에어컨 기본 설치는 15,000엔이에요.", "에어컨 설치는 15,000엔이고 탈거는 5,000엔이에요.", "코타츠 렌탈은 14,000엔이에요.", "겨울 상품 코타츠는 14,000엔이에요.",
    "코타츠는 14,000엔이고 전기카펫은 15,000엔이에요.", "중고 가전 3종 세트는 25,000엔이에요.", "중고 가전 3종 세트 판매는 25,000엔이에요.", "세탁기 냉장고 전자렌지 세트는 25,000엔입니다.",
    "냉장고 바닥보호시트는 1,000엔이에요.", "급수호스 추가는 1,000엔이에요.", "제휴부동산 고객의 바닥보호카펫 6조는 12,000엔이에요.", "싱글 사이즈 침대는 16,000엔이에요.", "와이파이 공유기는 5,000엔이에요.",
  ],
  // 재검수 2 의 33 예 (+「가전렌탈은 45,000엔」)
  "R2-bad": [
    "에어컨 설치는 5,000엔이에요.", "실외기 설치는 5,000엔이에요.", "가전렌탈 1년은 5,000엔이에요.", "가전렌탈 1년 제휴부동산은 5,000엔이에요.",
    "전기담요 싱글은 6,000엔이에요.", "120사이즈 의자는 1,000엔이에요.", "책상 120사이즈 방석 포함 10,000엔이에요.",
    "가전렌탈은 67,500엔이에요.", "가전렌탈은 45,000엔이에요.", "가전렌탈 한 해는 67,500엔이에요.", "가전렌탈 일 년은 67,500엔이에요.", "가전렌탈 첫해는 67,500엔이에요.",
    "가전렌탈 1 년은 67,500엔이에요.", "가전렌탈 두 해는 45,000엔이에요.", "침대 밑 서랍 한 개는 12,000엔이에요.", "바닥보호카펫 여섯 조는 24,000엔이에요.",
    "자전거 이십인치는 18,000엔이에요.", "자전거 20inch는 18,000엔이에요.", '자전거 20"는 18,000엔이에요.', "바닥보호카펫 6畳는 24,000엔이에요.",
    "세탁기 6kg 용량 업은 1,000엔이에요.", "냉장고 170L 업은 1,000엔이에요.",
    "에어컨 설치는 1만5천엔이에요.", "에어컨 탈거는 15.000엔이에요.", "에어컨 탈거는 15000 円이에요.", "에어컨 탈거는 15,000엔(세금 별도)이에요.",
    "에어컨 탈거 15,000", "에어컨 탈거는 JPY 15,000이에요.", "에어컨 탈거는 15,000엔 정도예요.",
    "15,000엔은 에어컨 탈거 요금이에요.", "26,000엔이면 싱글침대를 빌려요.", "세미더블침대 말고 싱글침대는 26,000엔이에요.", "싱글 세미더블 침대 26,000엔이에요.",
    "블라인드 커튼은 5,000엔이에요.",
  ],
  // 재검수 2 의 바른 답 10 예
  "R2-good": [
    "에어컨 탈거는 5천 엔이에요.", "에어컨 탈거만 하면 5,000엔이에요.", "방석은 1,000엔 추가예요.", "전기담요 세미더블은 6,000엔이에요.", "전기담요 싱글은 5,000엔이에요.",
    "가전렌탈 1년은 비제휴 45,000엔, 제휴 40,000엔이에요.", "가전렌탈 2년은 67,500엔이에요.", "제휴부동산에서 5,000엔을 지원해요.", "커튼은 5,000엔이고 행거는 3,000엔이에요.",
    "책상 120사이즈는 10,000엔이에요.",
  ],
};
const ALL = Object.entries(EXAMPLES).flatMap(([g, xs]) => xs.map((t) => [g, t] as [string, string]));

/** FAQ 에 그 금액이 있는지 (독립: allowedAmounts 의 엔·% 금액과 값으로 비교) */
const faqMoney = [...allowedAmounts(FAQ)].filter((t) => /(엔|%)$/.test(t));
const inFaq = (token: string) => (/(엔|원|\$|%)$/.test(token) ? faqMoney.includes(token) : faqMoney.some((m) => Number(m.replace(/\D+$/, "")) === Number(token)));
/** 초안의 금액 (재검수 3: 엔·원·$·% 가 붙은 것과, 뒤의 말과 상관없이 100 이상의 수 — "120사이즈"·"2026년" 도) */
const draftAmounts = (t: string) => [...new Set(numberTokens(t).filter((x) => /(엔|원|\$|%)$/.test(x) || Number(/^\d+(\.\d+)?/.exec(x)?.[0] ?? 0) >= 100))];
const fmt = (token: string) => Number(token.replace(/\D+$/, "")).toLocaleString("en-US");

describe("재검수 2: 초안에 금액이 있으면 늘 경고 (지금까지의 검수의 예 전부)", () => {
  it("예의 수: M2 25·R-M1 13·R-L1 13·R2 34+10", () => {
    expect(Object.fromEntries(Object.entries(EXAMPLES).map(([k, v]) => [k, v.length]))).toEqual({ "M2-bad": 15, "M2-good": 10, "R-M1": 13, "R-L1": 13, "R2-bad": 34, "R2-good": 10 });
  });

  it.each(ALL)("[%s] %s → 금액마다 경고, FAQ 의 같은 금액의 줄이 늘어선다", (_g, t) => {
    const ms = amountMentions(t, FAQ);
    const want = draftAmounts(t);
    // 숫자로 쓴 금액은 하나도 빠짐없이 경고 (글자로 쓴 수만 있는 답도 경고 하나)
    expect(ms.length, t).toBeGreaterThanOrEqual(Math.max(1, want.length));
    for (const token of want) {
      const m = ms.find((x) => numberTokens(x.amount).includes(token));
      expect(m, `${t} / ${token}`).toBeTruthy();
      if (inFaq(token)) {
        expect(m!.lines.length, `${t} / ${token}`).toBeGreaterThan(0);
        // 줄마다 같은 금액이 쓰여 있고, 그 줄은 실제 FAQ 의 줄에서 온 것 (머리말이 FAQ 줄에 있다)
        for (const l of m!.lines) {
          expect(l, l).toContain(fmt(token));
          const head = l.split(" — ")[0].replace(/…$/, "").split(` ${fmt(token)}`)[0];
          expect(ENTRIES.some((e) => e.includes(head) && e.includes(fmt(token))), l).toBe(true);
        }
      } else {
        expect(m!.lines, `${t} / ${token}`).toEqual([]);
      }
    }
  });

  it("FAQ 의 같은 금액의 줄은 품목 이름과 함께 (손으로 적은 기대값)", () => {
    const linesOf = (t: string) => amountMentions(t, FAQ).flatMap((m) => m.lines);
    // 5,000엔: 제휴 지원·추가가전 무선공유기·커튼·토퍼·전기담요 싱글·에어컨 탈거
    const five = linesOf("에어컨 설치는 5,000엔이에요.");
    for (const k of ["제휴부동산에서 5,000엔", "무선공유기 5,000엔", "커튼 5,000엔", "토퍼 5,000엔", "전기담요 싱글 5,000엔", "에어컨 탈거 5,000엔"]) expect(five.some((l) => l.includes(k)), k).toBe(true);
    expect(five.every((l) => !l.includes("15,000"))).toBe(true);
    expect(five).toContain("에어컨 기본 설치의 — 에어컨 탈거 5,000엔");
    // 67,500엔: 가전렌탈 2년 한 줄
    expect(linesOf("가전렌탈 한 해는 67,500엔이에요.")).toEqual(["가전렌탈 2년의 — 비제휴부동산 이용 고객 67,500엔"]);
    // 45,000엔: 가전렌탈 1년 한 줄
    expect(linesOf("가전렌탈 두 해는 45,000엔이에요.")).toEqual(["가전렌탈 1년의 — 비제휴부동산 이용 고객 45,000엔"]);
    // 1,000엔: 부자재·방석
    const one = linesOf("120사이즈 의자는 1,000엔이에요.");
    expect(one).toEqual(["냉장고 바닥보호시트, 세탁기 추가 급수호스(기본 1m 제공), 배수 엘보의 — 각각 1,000엔", "책상 렌탈(1년)의 — 방석 1,000엔"]);
    // 재검수 3 R3-M1: 3자리 이상의 수는 크기라도 경고 (놓치지 않는 쪽)
    expect(amountMentions("120사이즈 의자는 1,000엔이에요.", FAQ).map((m) => m.amount)).toEqual(["120", "1,000엔"]);
    expect(one.some((l) => l.includes("배수 엘보의"))).toBe(true);
    // 단위 없는 15,000 → FAQ 의 15,000엔 줄들 (에어컨 설치·전기카펫·자전거)
    const bare = linesOf("에어컨 탈거 15,000");
    for (const k of ["에어컨 기본 설치", "전기카펫+러그 15,000엔", "26인치 15,000엔"]) expect(bare.some((l) => l.includes(k)), k).toBe(true);
  });

  it("FAQ 에 없는 금액은 줄 없이 (= FAQ 에 없는 금액), 글자로 쓴 수도 경고", () => {
    expect(amountMentions("에어컨 탈거는 15.000엔이에요.", FAQ)).toEqual([{ token: "15엔", amount: "15.000엔", lines: [] }]);
    expect(amountMentions("스마트TV는 21,000엔이에요.", FAQ)).toEqual([{ token: "21000엔", amount: "21,000엔", lines: [] }]);
    expect(amountMentions("요금은 만 이천 엔입니다.", FAQ)).toEqual([{ token: WORD_NUMBER, amount: WORD_NUMBER, lines: [] }]);
  });

  it("금액이 없는 초안에는 금액 경고가 없다", () => {
    expect(amountMentions("입주 전 청소와 가전 설치를 도와드려요.", FAQ)).toEqual([]);
    expect(amountMentions("세탁기는 4.2kg 이상이고 1~4개까지 골라요.", FAQ)).toEqual([]);
  });

  it("관리 화면의 초안: 예 전부가 금액 경고를 내고, 초안의 글은 그대로", async () => {
    let answer = "";
    const f = await startFakeLlm((q) => (isJudge(q, JUDGE_MARKER) ? { content: "아니요" } : { content: answer }));
    closers.push(f.close);
    const d = { reply: { llm: { baseUrl: f.baseUrl, model: "m", apiKey: null, timeoutMs: 2000 }, faq: () => FAQ }, limiter: new RateLimiter(1000, 60_000) };
    for (const [, t] of ALL) {
      answer = t;
      const r = await draftForAdmin("owner", "얼마예요?", d);
      expect(r, t).toMatchObject({ ok: true, draft: t.replace(/\u200b/g, "") });
      const w = (r.ok && r.warnings) || [];
      expect(w.some((x) => x.startsWith("금액 「")), t).toBe(true);
    }
    answer = "에어컨 설치는 5,000엔이에요.";
    const r = await draftForAdmin("owner", "얼마예요?", d);
    const w = ((r.ok && r.warnings) || []).find((x) => x.startsWith("금액 「5,000엔」"));
    expect(w).toMatch(/FAQ 에서 같은 금액이 있는 줄은 .*에어컨 탈거 5,000엔.*확인해 주세요/);
    answer = "스마트TV는 21,000엔이에요.";
    const r2 = await draftForAdmin("owner", "얼마예요?", d);
    expect((r2.ok && r2.warnings) || []).toContain("금액 「21,000엔」: FAQ 에 없는 금액입니다. 보내기 전에 확인해 주세요.");
    // FAQ 의 줄을 그대로 옮긴 초안도 금액이 있으면 확인 (늘)
    answer = ENTRIES.find((e) => e.includes("67,500엔"))!;
    const r3 = await draftForAdmin("owner", "2년은요?", d);
    expect(((r3.ok && r3.warnings) || []).some((x) => x.startsWith("금액 「67,500엔」"))).toBe(true);
  });
});

describe("재검수 2: faq-only 의 길에는 걸리지 않는다", () => {
  it("FAQ 의 모든 줄은 출구 검사·answerIssues 에 걸리지 않는다", () => {
    for (const e of ENTRIES) {
      expect(checkAnswer(e, FAQ).ok, e.slice(0, 30)).toBe(true);
      expect(answerIssues(e, FAQ), e.slice(0, 30)).toEqual([]);
    }
  });
  it("번호 1~N 을 차례로 고르면 그 줄 그대로 나간다 (넘기지 않는다)", async () => {
    let pick = "1";
    const f = await startFakeLlm(() => ({ content: pick }));
    closers.push(f.close);
    for (let i = 1; i <= ENTRIES.length; i++) {
      pick = String(i);
      const r = await selectFaqReply("얼마예요?", { llm: { baseUrl: f.baseUrl, model: "m", apiKey: null, timeoutMs: 2000 }, faq: () => FAQ });
      expect(r, String(i)).toEqual({ kind: "answer", text: ENTRIES[i - 1] });
      expect(r.kind === "answer" && r.text).not.toBe(HANDOFF_TEXT);
    }
  });
});

/** 재검수 3 R3-M1: 경고가 하나도 나지 않던 4 예 + 수를 나타내는 말 */
const R3_BAD = [
  "가전렌탈 1년은 45000 세트 가격이에요.",
  "총 25000 종 세트 가격이에요.",
  "싱글침대는 12 thousand yen이에요.",
  "It costs twenty six thousand yen.",
];
describe("재검수 3 R3-M1: 금액은 놓치지 않는다", () => {
  it.each([
    ...R3_BAD,
    "45 hundred yen 이에요.",
    "1.5 million won 입니다.",
    "만 원 정도예요.",
    "45k엔이에요.",
    "세트는 4만 5천 원이에요.",
    "１２０사이즈 책상이에요.",
    "２５，０００ 세트예요.",
    "170L 냉장고예요.",
  ])("%s → 금액 경고가 하나 이상", (t) => {
    expect(amountMentions(t, FAQ).length, t).toBeGreaterThan(0);
  });

  it("관리 화면의 초안: 4 예 모두 「금액 「」 경고", async () => {
    let answer = "";
    const f = await startFakeLlm((q) => (isJudge(q, JUDGE_MARKER) ? { content: "아니요" } : { content: answer }));
    closers.push(f.close);
    const d = { reply: { llm: { baseUrl: f.baseUrl, model: "m", apiKey: null, timeoutMs: 2000 }, faq: () => FAQ }, limiter: new RateLimiter(1000, 60_000) };
    for (const t of R3_BAD) {
      answer = t;
      const r = await draftForAdmin("owner", "얼마예요?", d);
      expect(((r.ok && r.warnings) || []).some((x) => x.startsWith("금액 「")), t).toBe(true);
    }
  });

  it("금액이 아닌 작은 수만 있는 초안은 그대로 (경고 없음)", () => {
    expect(amountMentions("세탁기는 4.2kg 이상이고 1~4개까지 골라요.", FAQ)).toEqual([]);
    expect(amountMentions("입주 다음날 배송해요.", FAQ)).toEqual([]);
  });
});

/** 재검수 3 R3-L1: 경고에 늘어서는 줄의 모양 */
describe("재검수 3 R3-L1: 경고의 줄이 깨지지 않는다", () => {
  const linesOf = (t: string) => amountMentions(t, FAQ).flatMap((m) => m.lines);
  it("「4만 5천엔」「4만5천엔」 은 하나의 45,000엔 (40,000엔·5,000엔 으로 나누지 않는다)", () => {
    for (const t of ["가전렌탈 1년은 4만 5천엔이에요.", "가전렌탈 1년은 4만5천엔이에요."]) {
      const ms = amountMentions(t, FAQ);
      expect(ms.map((m) => m.token), t).toEqual(["45000엔"]);
      expect(ms[0].lines).toEqual(["가전렌탈 1년의 — 비제휴부동산 이용 고객 45,000엔"]);
    }
  });
  it("「금액 40,000엔은」 줄: 줄의 머리를 깎아 품목으로 내지 않는다", () => {
    const l = linesOf("40,000엔이에요.");
    expect(l).toContain("제휴부동산 이용 고객의 가전렌탈 1년 40,000엔");
    expect(l.every((x) => !x.includes("— 부동산"))).toBe(true);
  });
  it("10% 의 줄: 닫히지 않은 괄호를 내지 않는다", () => {
    const l = linesOf("세금은 10%예요.");
    expect(l).toContain("중고 가전 3종 세트 판매(1인용 세탁기·냉장고·전자렌지, 20세트 한정 안내)의 — 세율 10%");
    expect(l).toContain("에어컨 청소의 — 세율 10%");
    for (const x of l) expect((x.match(/\(/g) ?? []).length, x).toBe((x.match(/\)/g) ?? []).length);
  });
  it("「전기담요 싱글 5,000엔·세미더블 6,000엔」: 6,000엔 에도 전기담요 를 붙인다, 토씨는 뗀다", () => {
    expect(linesOf("6,000엔이에요.")).toContain("침구 렌탈의 — 전기담요 세미더블 6,000엔");
    expect(linesOf("5,000엔이에요.")).toContain("에어컨 기본 설치의 — 에어컨 탈거 5,000엔");
  });
});
