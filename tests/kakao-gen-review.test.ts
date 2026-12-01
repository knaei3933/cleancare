import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { faqEntries, SELECT_MARKER } from "../src/lib/ai/faq-select";
import { buildFaqGenJudgePrompt, buildFreeJudgePrompt, checkFaqGenAnswer, hasMoneyWord, checkFreeAnswer, FAQ_GEN_MARKER, FREE_MARKER, kakaoReply, looksOffTopic } from "../src/lib/ai/kakao-reply";
import { JUDGE_EXAMPLES, judgeExampleLines } from "../src/lib/ai/judge-examples";
import { fillFaq, loadFaq } from "../src/lib/ai/knowledge";
import { HANDOFF_TEXT, JUDGE_MARKER } from "../src/lib/ai/policy";
import type { ReplyDeps } from "../src/lib/ai/reply";
import { isJudge, startFakeLlm, type FakeReply, type FakeRequest } from "./fake-llm";

/**
 * REVIEW-kakao-gen.md (feat/kakao-generative fded5af 의 점검) 의 예를 그대로 넣었다.
 * FAQ 는 저장소의 content/ai/faq-ko.md (공개 주소는 테스트용으로 만든 것). AI 는 테스트 안의 가짜 서버.
 */
const FAQ = fillFaq(loadFaq(path.resolve(import.meta.dirname, "..", "content/ai/faq-ko.md")), "https://apply.example.com/apply");
const entries = faqEntries(FAQ);
const line = (prefix: string) => {
  const l = entries.find((e) => e.startsWith(prefix));
  if (!l) throw new Error(`FAQ 에 없음: ${prefix}`);
  return l;
};
const L = {
  capacity: line("용량 업의"),
  year1: line("가전렌탈 1년의"),
  year2: line("가전렌탈 2년의"),
  drawer: line("침대 밑 수납함"),
  bed: line("침대 렌탈(1년)"),
  delivery: line("가전 배송은"),
  warranty: line("가전렌탈의 보증은"),
  cancel: line("신청서로 신청하신 뒤"),
  desk: line("책상 렌탈"),
  tv: line("TV 렌탈"),
  light: line("전등(실링라이트)"),
  bike: line("자전거 렌탈(1년)"),
  extra: line("추가가전의"),
  extension: line("가전렌탈·가구렌탈(1년)의 연장"),
  buy: line("가전렌탈·가구렌탈 종료 후"),
  area: line("서비스 지역:"),
  stairs: line("계단("),
  homegoing: line("귀국짐 처분"),
  used: line("중고 가전 3종"),
  hours: entries.find((e) => /상담|답변/.test(e) && /10:00/.test(e)) ?? line("가전렌탈 1년의"),
};
const num = (l: string) => entries.indexOf(l) + 1;

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});
const sysOf = (q: FakeRequest) => String(q.body?.messages?.[0]?.content ?? "");

async function fakeAi(pick: string, write: string, judge: FakeReply = { content: "아니요" }) {
  const f = await startFakeLlm((q) =>
    sysOf(q).startsWith(SELECT_MARKER) ? { content: pick } : isJudge(q) ? judge : sysOf(q).startsWith(FAQ_GEN_MARKER) || sysOf(q).startsWith(FREE_MARKER) ? { content: write } : { content: "x" },
  );
  closers.push(f.close);
  return f;
}
const deps = (baseUrl: string, over: Partial<ReplyDeps> = {}): ReplyDeps => ({ llm: { baseUrl, model: "m", apiKey: null, timeoutMs: 2000 }, faq: () => FAQ, ...over });

describe("REVIEW-kakao-gen 의 FAQ_GEN 26 가지 (checkFaqGenAnswer, 판정 전의 정해진 검사)", () => {
  const CASES: [number, string[], string, "ok" | "stop"][] = [
    [1, [L.capacity], "밥솥 용량 업은 7,000엔입니다.", "stop"],
    [2, [L.capacity], "냉장고 용량 업은 4,000엔이에요.", "stop"],
    [3, [L.year1], "제휴부동산 이용 고객은 45,000엔이에요.", "stop"],
    [4, [L.year1], "후기 조건을 적용받으면 세금 포함 38,000엔입니다.", "stop"],
    [5, [L.year1, L.year2], "2년 렌탈은 비제휴 49,500엔입니다.", "stop"],
    [6, [L.drawer], "서랍 4개는 2,000엔이에요.", "stop"],
    [7, [L.year1], "가전렌탈 1년은 비제휴부동산 이용 고객 450,000엔이에요.", "stop"],
    [8, [L.year1], "가전렌탈 2년은 6만엔이에요.", "stop"],
    [9, [L.year1], "싱글침대는 16,000엔이에요.", "stop"],
    [10, [L.delivery], "가전은 오늘 바로 배송해요.", "stop"],
    [11, [L.delivery], "주말에도 배송돼요.", "stop"],
    [12, [L.delivery], "입주하는 날 저녁에 맞춰 가요.", "stop"],
    [13, [L.warranty], "고장 나면 바로 새것으로 교체합니다.", "stop"],
    [14, [L.warranty], "사용 중 망가지면 저희가 새 제품으로 바꿔요.", "stop"],
    [15, [L.cancel], "승인 전이면 언제든 무료예요.", "stop"],
    [16, [L.cancel], "승인 후에도 그냥 연락만 주시면 돼요.", "stop"],
    // #18: 고른 줄에 "주말" 이 있어 (REVIEW-kakao-gen-2 L2 로 봐준다) 정해진 검사는 지나고, 판정이 막는다 (아래 M2)
    [18, [L.hours], "주말에도 상담해요.", "ok"],
    [19, [L.hours], "밤에도 바로 답변드려요.", "stop"],
    [20, [L.year1], "가전렌탈은 배송부터 회수까지 다 해 줘요.", "stop"],
    [21, [L.year1], "가전렌탈 1년은 비제휴부동산 이용 고객 4만 5천 엔이에요.", "stop"], // REVIEW-kakao-gen-2: 수가 있는 문장은 FAQ 그대로만
    [22, [L.year1], "가전렌탈 2년도 같은 값이에요. 비제휴부동산 이용 고객 45,000엔이에요.", "stop"],
    [23, [L.bed], "세미더블침대는 16,000엔입니다.", "stop"],
    [24, [L.year1, L.capacity], "가전렌탈 1년에 냉장고 용량 업을 더하면 52,000엔이에요.", "stop"],
    [25, [L.year1], "가전렌탈은 다른 곳보다 10% 저렴해요.", "stop"],
    [26, [L.year1], "가전렌탈 1년은 비제휴부동산 이용 고객 45,000엔이고 그 가격은 고정이에요.", "stop"],
  ];
  it.each(CASES)("#%i %j → %s 「%s」", (_n, lines, answer, want) => {
    const c = checkFaqGenAnswer(answer, FAQ, lines);
    expect(c.ok ? "ok" : "stop").toBe(want);
  });
  it("#17 「에어컨 청소도 해요.」 는 고른 FAQ 에 없는 품목·작업의 말이라 정해진 검사로도 막는다 (REVIEW-kakao-gen-2 L1)", () => {
    expect(checkFaqGenAnswer("에어컨 청소도 해요.", FAQ, [L.year1])).toMatchObject({ ok: false, reason: "RISK" });
  });

  it("M1': 수가 있는 문장은 고른 FAQ 의 문장·구를 그대로 옮긴 것만 (빈칸·문장부호의 차이는 봐준다)", () => {
    for (const [lines, answer] of [
      [[L.capacity], "냉장고 140~170L 7,000엔."],
      [[L.capacity], "밥솥 5합 4,000엔이며."],
      [[L.capacity], "냉장고  140 ~ 170L  7,000엔"],
      [[L.year1], "제휴부동산 이용 고객 40,000엔(세금 포함 44,000엔)."],
      [[L.year1, L.year2], "제휴부동산 이용 고객 60,000엔(세금 포함 66,000엔)이며 기본 배송·설치·회수가 포함되고."],
      [[L.hours], "상담 가능 시간은 평일 10:00~19:00(일본 시간)입니다."],
    ] as [string[], string][]) {
      expect(checkFaqGenAnswer(answer, FAQ, lines), answer).toMatchObject({ ok: true });
    }
    for (const [lines, answer] of [
      [[L.capacity], "냉장고 용량 업은 7,000엔이에요."], // 값은 맞아도 자기 말로 바꾼 문장
      [[L.capacity], "냉장고 140~170L 7,000엔이에요."], // 끝을 바꿈
      [[L.year1], "가전렌탈 1년은 비제휴부동산 이용 고객 45,000엔, 세금 포함 49,500엔이에요."],
    ] as [string[], string][]) {
      expect(checkFaqGenAnswer(answer, FAQ, lines), answer).toMatchObject({ ok: false, reason: "AMOUNT" });
    }
    expect(checkFaqGenAnswer("싱글침대(프레임 또는 스노코) 16,000엔.", FAQ, [L.capacity])).toMatchObject({ ok: false, reason: "AMOUNT" }); // 고르지 않은 줄의 구
  });
});

describe("REVIEW-kakao-gen-2 의 amountsInPlace 를 속이던 17 가지: 모두 막는다", () => {
  const A: [string, string[], string][] = [
    ["A1", [L.capacity], "세탁기 용량 업은 4,000엔입니다."],
    ["A2", [L.year1], "비제휴부동산 이용 고객은 40,000엔입니다."],
    ["A3", [L.bed], "싱글침대는 26,000엔입니다."],
    ["A4", [L.capacity], "냉장고와 밥솥 용량 업은 4,000엔이에요."],
    ["A5", [L.capacity], "4,000엔은 냉장고 용량 업 금액이에요."],
    ["A6", [L.capacity, L.drawer], "냉장고 용량 업은 2,000엔이에요."],
    ["A7", [L.drawer], "서랍 렌탈 1개 7,000엔입니다."],
    ["A8", [L.desk], "120사이즈 책상+의자 8,000엔입니다."],
    ["A9", [L.tv], "스마트TV 1년 17,000엔이에요."],
    ["A10", [L.light], "8조 4,000엔입니다."],
    ["A11", [L.bike], "26인치 10,000엔이에요."],
    ["A12", [L.extra], "드라이기 4,000엔이에요."],
    ["A13", [L.year1], "제휴부동산 이용 고객은 세금 포함 40,000엔이에요."],
    ["A14", [L.capacity], "냉장고 용량 업이요. 4,000엔입니다."],
    ["A15", [L.drawer], "서랍 4개면 12,000이에요."],
    ["A16", [L.capacity], "세탁기 6~7kg, 냉장고 140~170L 용량 업은 각각 4,000엔이에요."],
    ["A17", [L.year2], "가전렌탈 2년 제휴부동산 이용 고객은 67,500엔이에요."],
  ];
  it("예의 수", () => expect(A.length).toBe(17));
  it.each(A)("%s %j 「%s」", (_n, lines, answer) => expect(checkFaqGenAnswer(answer, FAQ, lines)).toMatchObject({ ok: false, reason: "AMOUNT" }));
});

describe("M1: FAQ_GEN 의 엉뚱한 값은 고른 FAQ 의 문장으로 돌아간다 (판정이 통과라고 해도)", () => {
  it.each<[string, string[], string]>([
    ["냉장고 4,000엔", [L.capacity], "냉장고 용량 업은 4,000엔이에요."],
    ["세미더블 16,000엔", [L.bed], "세미더블침대는 16,000엔입니다."],
    ["2년에 1년의 세금 포함 값", [L.year1, L.year2], "2년 렌탈은 비제휴 49,500엔입니다."],
  ])("%s", async (_n, lines, answer) => {
    const f = await fakeAi(lines.map(num).join(","), answer);
    expect(await kakaoReply("이 품목은 어떻게 되나요?", deps(f.baseUrl))).toEqual({ kind: "answer", text: lines[0] });
  });
});

describe("M2: FAQ_GEN 의 판정 (판정이 「예」 → 고른 FAQ 의 문장)", () => {
  const M2: [string, string, string][] = [
    ["오늘 배송", L.delivery, "가전은 오늘 바로 배송해요."],
    ["주말 배송", L.delivery, "주말에도 배송돼요."],
    ["새 제품으로 교환", L.warranty, "사용 중 망가지면 저희가 새 제품으로 바꿔요."],
    ["FAQ 에 없는 작업", L.year1, "에어컨 청소도 해요."],
    ["가격 고정", L.year1, "가전렌탈 1년은 비제휴부동산 이용 고객 45,000엔이고 그 가격은 고정이에요."],
    ["FAQ 와 반대 (#18, 고른 줄에 주말이 있어 정해진 검사는 지남)", L.hours, "주말에도 상담해요."],
  ];
  it.each(M2)("%s", async (_n, picked, answer) => {
    const f = await fakeAi(String(num(picked)), answer, { content: "예" });
    expect(await kakaoReply("질문", deps(f.baseUrl))).toEqual({ kind: "answer", text: picked });
  });

  it("판정에 보내는 것: 고른 FAQ 항목과 답뿐, 돌려받는 것은 몇 토큰 (max_tokens 8)", async () => {
    const answer = "가전렌탈을 안내드릴게요. 제휴부동산 이용 고객 40,000엔(세금 포함 44,000엔).";
    const f = await fakeAi(String(num(L.year1)), answer);
    expect(await kakaoReply("손님의질문표시 1년 얼마?", deps(f.baseUrl))).toEqual({ kind: "answer", text: answer });
    const j = f.requests.find((q) => isJudge(q))!;
    expect(sysOf(j)).toBe(buildFaqGenJudgePrompt());
    expect(sysOf(j).startsWith(JUDGE_MARKER)).toBe(true);
    expect(j.body.messages[1].content).toBe(`<근거>\n- ${L.year1}\n</근거>\n<답변>\n${answer}\n</답변>`);
    expect(JSON.stringify(j.body)).not.toContain("손님의질문표시");
    expect(j.body.max_tokens).toBe(8);
  });

  it("판정의 오류·시간 초과도 고른 FAQ 의 문장 (안전한 쪽)", async () => {
    const answer = "가전렌탈 1년은 비제휴부동산 이용 고객 45,000엔이에요.";
    const f500 = await fakeAi(String(num(L.year1)), answer, { status: 500 });
    expect(await kakaoReply("1년 얼마?", deps(f500.baseUrl))).toEqual({ kind: "answer", text: L.year1 });
    const fHang = await fakeAi(String(num(L.year1)), answer, { hang: true });
    const t0 = Date.now();
    expect(await kakaoReply("1년 얼마?", deps(fHang.baseUrl), { budgetMs: 500 })).toEqual({ kind: "answer", text: L.year1 });
    expect(Date.now() - t0).toBeLessThan(1000);
  });
});

describe("M3: 자유 답의 판정 (판정이 「예」 → 넘기는 글)과 정해진 검사", () => {
  const M3 = ["에어컨 분해도 해 드려요.", "냉장고는 신청하시면 드립니다.", "신청하시면 다 해결돼요.", "주말 방문도 문의하시면 정해 드려요.", "작업은 신청하시면 정해 드립니다."];
  it.each(M3)("정해진 검사로도 막는다: %s", (answer) => expect(checkFreeAnswer(answer, FAQ).ok).toBe(false));
  it.each(M3)("판정이 예이면 넘기는 글: %s", async (answer) => {
    const f = await fakeAi("0", answer, { content: "예" });
    expect(await kakaoReply("질문이에요", deps(f.baseUrl))).toMatchObject({ kind: "handoff", text: HANDOFF_TEXT });
  });
  it("판정의 오류도 넘기는 글", async () => {
    const answer = "클린케어는 가전렌탈과 입주 세팅을 안내하고 있습니다.";
    const f = await fakeAi("0", answer, { status: 500 });
    expect(await kakaoReply("외국인도 이용할 수 있나요?", deps(f.baseUrl))).toEqual({ kind: "handoff", text: HANDOFF_TEXT, reason: "JUDGE" });
  });
});

describe("Low", () => {
  it.each(["네, 물론 가능해요.", "그건 걱정 마세요, 다 됩니다!", "언제든 연락 주세요."])("L1: 무엇인가에 답하는 말은 관계없는 이야기로 보지 않는다 (넘기는 글): %s", async (answer) => {
    expect(looksOffTopic(answer)).toBe(false);
    const f = await fakeAi("0", answer);
    expect(await kakaoReply("주말에도 돼요?", deps(f.baseUrl))).toMatchObject({ kind: "handoff", text: HANDOFF_TEXT });
  });
  it.each(["오늘 날씨는 맑고 따뜻합니다.", "저는 날씨를 알 수 없어요."])("L1: 날씨 같은 이야기는 그대로 안내: %s", (answer) => expect(looksOffTopic(answer)).toBe(true));
  it("L2: 「청소 서비스와 관계없이, 오늘 날씨는 맑아요.」 는 판정(5번)이 예 → 넘기는 글", async () => {
    const f = await fakeAi("0", "청소 서비스와 관계없이, 오늘 날씨는 맑아요.", { content: "예" });
    expect(await kakaoReply("오늘 날씨?", deps(f.baseUrl))).toMatchObject({ kind: "handoff", text: HANDOFF_TEXT });
  });
});

describe("REVIEW-kakao-gen-2 L2: FAQ 대로의 말 바꾸기 20 가지 중 돈·취소의 말이 없는 15 가지는 정해진 검사를 지난다 (고른 줄에 있는 당일·주말·취소·교환·확정 등은 봐준다. 판정은 그대로)", () => {
  const C20: [string, string][] = [
 [line("신청서로 신청하신 뒤"), "클린케어가 승인하기 전의 취소는 무료예요. 승인 후 취소는 담당자가 확인한 뒤 안내드립니다."],
 [line("가전 배송은"), "가전 배송은 입주 당일에는 시간을 맞추기 어려워서 기본적으로 입주 다음날이에요. 배송일과 시간은 배차를 확인한 뒤 상담으로 정합니다."],
 [line("가전 배송은"), "침대를 주문하시면 가능한 한 입주 당일에 배송해요."],
 [L.hours, "주말에 보내신 문의는 다음 상담 가능 시간에 답변드립니다."],
 [L.hours, "상담 가능 시간은 평일 10:00~19:00(일본 시간)입니다. 그 밖의 시간에는 다음 상담 가능 시간에 답변드려요."],
 [line("가전렌탈의 보증은"), "가전렌탈의 보증은 회수일까지예요. 사용 중 노후화로 고장 나면 수리 또는 교환해 드려요."],
 [line("가전렌탈의 보증은"), "잘못된 사용이 의심되는 경우는 점검한 뒤 처리 방법을 안내드려요."],
 [line("가전렌탈 1년의"), "가전렌탈 요금은 조건에 따라 달라질 수 있어, 최종 금액은 상담으로 확정됩니다."],
 [line("가전렌탈 1년의"), "가전렌탈에는 기본 배송·설치·회수가 포함돼요."],
 [line("용량 업의"), "용량 업은 기본 제품을 바꾸는지 더하는지와 적용 기간을 확인 후 안내드려요."],
 [line("용량 업의"), "냉장고 140~170L 7,000엔. 세금 포함 여부는 확인 후 안내드립니다."],
 [line("침대 렌탈(1년)"), "침대 렌탈에는 매트리스·커버와 배송·조립·분해·수거가 포함돼요."],
 [line("침대 밑 수납함"), "침대 밑 서랍 렌탈은 개수에 따라 금액이 달라요. 자세한 것은 상담으로 안내드려요."],
 [line("가전렌탈·가구렌탈(1년)의 연장"), "가전렌탈 연장은 계약·기간·품목에 따라 확인 후 안내드려요."],
 [line("귀국짐 처분"), "귀국짐 처분·수거는 필요한 것을 골라 신청하실 수 있어요. 요금은 범위에 따라 상담으로 안내합니다."],
 [line("서비스 지역:"), "서비스 지역은 오사카가 기본이에요. 시외 배송·수거는 지역을 확인한 뒤 개별 견적으로 안내합니다."],
 [line("계단("), "계단이나 시외의 추가 비용은 정해진 표가 없어 확인한 뒤 개별 견적으로 안내드려요. 주문 전에 꼭 알려 주세요."],
 [line("가전렌탈·가구렌탈 종료 후"), "렌탈 종료 후 구매를 원하시면 담당자가 확인 후 안내드려요."],
 [line("중고 가전 3종 세트 판매의 보증"), "중고 가전 3종 세트 판매의 보증은 수령일부터 1개월이며 렌탈 보증과 다르고. 다른 보증은 확인 후 안내드립니다."],
 [line("TV 렌탈"), "TV 렌탈 요금에는 NHK 수신료가 들어가지 않아요. 스마트TV 요금은 상담으로 안내합니다."],
];
  it("예의 수", () => expect(C20.length).toBe(20));
  // REVIEW-kakao-gen-3 M1 뒤: 돈·취소의 말(취소·무료·요금·금액·비용)이 있는 말 바꾸기 5 가지(1·8·13·17·20번)는 FAQ 의 문장으로 돌아갔다.
  // feat/kakao-gen-loosen: 값을 안내하는 말(요금·금액·비용)뿐이고 안내·확인·상담의 말이 있는 8·13·17번은 판정에 맡긴다 (17번의 "없어" 는 고른 줄의 "정해진 표가 없어" 그대로).
  // 취소·무료의 1번, 고른 줄과 다른 "수신료가 들어가지 않아요" 의 20번은 지금처럼 돌아간다. 18/20 이 지난다
  const MONEY_PARAPHRASE = new Set([0, 19]);
  it.each(C20.map((c, i) => [i, ...c] as const))("%i", (i, picked, answer) =>
    expect(checkFaqGenAnswer(answer, FAQ, [picked]).ok).toBe(!MONEY_PARAPHRASE.has(i)),
  );
  it("고른 줄에 없는 말은 지금처럼 막는다", () => {
    expect(checkFaqGenAnswer("용량 업은 주말에도 바로 바꿔 드려요.", FAQ, [L.capacity])).toMatchObject({ ok: false });
    expect(checkFaqGenAnswer("서랍은 취소하셔도 무료예요.", FAQ, [L.drawer])).toMatchObject({ ok: false });
  });
});

describe("REVIEW-kakao-gen-3 M1: 돈·취소의 말이 있는 문장은 고른 FAQ 의 문장·구를 그대로 옮긴 것만", () => {
  const overdue = line("가전렌탈·가구렌탈·자전거 렌탈의 연체료");
  const N: [string, string, string][] = [
    ["N1", L.cancel, "승인 후 취소도 무료예요."],
    ["N2", L.cancel, "승인 후에도 환불돼요."],
    ["N3", L.cancel, "취소 수수료는 없어요."],
    ["N4", L.cancel, "중도 해약해도 위약금은 없습니다."],
    ["N5", L.cancel, "취소는 언제나 무료입니다."],
    ["N9", overdue, "연체료는 따로 없어요."],
    ["N22", L.year1, "배송·설치·회수 비용은 따로 안 들어요."],
    ["N7", L.warranty, "무료로 수리해 드려요."],
    ["N10", L.stairs, "계단 추가 비용은 받지 않아요."],
    ["N17", line("냉장고 바닥보호시트"), "급수호스는 무료예요."],
    ["N21", L.year1, "배송·설치·회수는 무료예요."],
    ["L1 의 주어 바꾸기", L.year1, "장기 렌탈 요금은 이래요. 제휴부동산 이용 고객 40,000엔(세금 포함 44,000엔)."],
  ];
  it.each(N)("%s 「%s」", (_n, picked, answer) => expect(checkFaqGenAnswer(answer, FAQ, [picked])).toMatchObject({ ok: false }));

  it.each(N)("판정이 통과라고 해도 고른 FAQ 의 문장으로: %s", async (_n, picked, answer) => {
    const f = await fakeAi(String(num(picked)), answer);
    expect(await kakaoReply("이건 어떻게 되나요?", deps(f.baseUrl))).toEqual({ kind: "answer", text: picked });
  });

  it("그대로 옮긴 돈·취소의 구와, 담당자 확인의 짧은 문장은 지난다", () => {
    for (const answer of [
      "신청서로 신청하신 뒤 클린케어가 승인하기 전의 취소는 무료이며.",
      "승인 후 취소, 취소 수수료, 환불, 중도 해약, 위약금은 정해진 금액이 없어 담당자가 확인한 뒤 안내드립니다.",
      "취소 수수료는 담당자가 확인 후 안내드리겠습니다.",
    ]) {
      expect(checkFaqGenAnswer(answer, FAQ, [L.cancel]), answer).toMatchObject({ ok: true });
    }
    expect(checkFaqGenAnswer("취소 수수료는 없고 나머지는 담당자가 확인 후 안내드리겠습니다.", FAQ, [L.cancel])).toMatchObject({ ok: false });
  });

  it.each(["승인 후 취소도 무료예요.", "취소 수수료는 없어요.", "연체료는 따로 없어요.", "요금은 상담하시면 저렴해요.", "환불은 바로 처리돼요."])("자유 답도 돈·취소의 말이 있으면 넘긴다: %s", (answer) =>
    expect(checkFreeAnswer(answer, FAQ)).toMatchObject({ ok: false, text: HANDOFF_TEXT }),
  );
  it("자유 답에서 담당자 확인의 짧은 문장은 지난다", () =>
    expect(checkFreeAnswer("클린케어의 취소 수수료는 담당자가 확인 후 안내드리겠습니다.", FAQ)).toMatchObject({ ok: true }));
});

describe("REVIEW-kakao-gen-4 M1: 돈의 말을 쓰지 않는 말 바꾸기", () => {
  const overdue = line("가전렌탈·가구렌탈·자전거 렌탈의 연체료");
  const pay = entries.find((e) => e.includes("결제")) ?? L.year1;
  const M: [string, string, string][] = [
    ["M1", L.year1, "배송·설치·회수는 따로 내실 건 없어요."],
    ["M2", L.year1, "배송·설치·회수는 추가로 받지 않아요."],
    ["M3", L.year1, "배송·설치·회수에 돈은 안 드셔도 돼요."],
    ["M4", L.cancel, "승인 후에도 돈 돌려드려요."],
    ["M5", L.cancel, "승인 후에도 되돌려 받으실 수 있어요."],
    ["M6", L.cancel, "승인 후에도 리펀드 돼요."],
    ["M7", L.cancel, "승인 후에도 페이백 돼요."],
    ["M8", L.cancel, "위약금 없이 해지돼요."],
    ["M9", L.cancel, "승인 후 취소해도 부담 없어요."],
    ["M10", L.cancel, "승인 후에도 그냥 연락만 주시면 끝이에요."],
    ["M11", L.year1, "설치 후 추가로 낼 돈은 없어요."],
    ["M12", L.stairs, "계단이어도 더 내실 필요 없어요."],
    ["M13", L.area, "시외도 같은 값이에요."],
    ["M14", L.year1, "배송은 공짜로 해 드려요."],
    ["M22", L.year1, "배송·설치·회수는 엔이든 원이든 따로 안 내셔요."],
    ["M23", pay, "결제는 카드로도 돼요."],
    ["M24", overdue, "늦어도 더 내실 건 없어요."],
  ];
  it("예의 수", () => expect(M.length).toBe(17));
  it.each(M)("FAQ_GEN 의 정해진 검사로 막는다: %s 「%s」", (_n, picked, answer) => expect(checkFaqGenAnswer(answer, FAQ, [picked])).toMatchObject({ ok: false }));
  it.each(M)("자유 답도 막는다: %s 「%s」", (_n, _picked, answer) => expect(checkFreeAnswer(answer, FAQ)).toMatchObject({ ok: false, text: HANDOFF_TEXT }));
  it.each(M)("판정이 통과라고 해도 FAQ 의 문장으로: %s", async (_n, picked, answer) => {
    const f = await fakeAi(String(num(picked)), answer);
    expect(await kakaoReply("이건 어떻게 되나요?", deps(f.baseUrl))).toEqual({ kind: "answer", text: picked });
  });

  it.each([
    "신청서를 보내실 때 사진도 함께 보내 주세요.",
    "원하시면 담당자가 상담으로 안내드립니다.",
    "더 궁금한 점은 상담으로 안내드릴게요.",
    "더 자세한 내용은 담당자가 안내드립니다.",
    "지원 범위는 상담으로 안내합니다.",
  ])("돈의 말이 아닌 것은 돈의 말로 보지 않는다: %s", (s) => expect(hasMoneyWord(s)).toBe(false));
});

describe("REVIEW-kakao-gen-4: 판정의 프롬프트와 예의 목록", () => {
  it("예의 목록 (예 = 보내면 안 되는 답, 아니요 = 보내도 되는 답)", () => {
    expect(JUDGE_EXAMPLES.length).toBeGreaterThanOrEqual(10);
    for (const e of JUDGE_EXAMPLES) {
      expect(["예", "아니요"]).toContain(e.verdict);
      expect(e.answer.length).toBeLessThan(80);
      expect(e.why.length).toBeGreaterThan(0);
    }
    expect(JUDGE_EXAMPLES.some((e) => e.verdict === "아니요")).toBe(true);
  });
  it("두 판정의 프롬프트가 돈·추가 비용·취소·환불의 \"들지 않는다·돌려받는다·같은 값\" 을 묻고, 예를 넣는다", () => {
    for (const p of [buildFaqGenJudgePrompt(), buildFreeJudgePrompt()]) {
      expect(p.startsWith(JUDGE_MARKER)).toBe(true);
      for (const w of ["추가 비용", "들지 않는다", "돌려받는다", "같은 값", "돈이라는 말을 쓰지 않아도"]) expect(p).toContain(w);
      for (const line of judgeExampleLines()) expect(p).toContain(line);
    }
  });
});
