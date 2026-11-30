import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { faqEntries, SELECT_MARKER } from "../src/lib/ai/faq-select";
import { checkFaqGenAnswer, checkFreeAnswer, FAQ_GEN_MARKER, FREE_MARKER, kakaoReply, withFaqNumbers } from "../src/lib/ai/kakao-reply";
import { fillFaq, hasHangulNumber, loadFaq } from "../src/lib/ai/knowledge";
import type { ReplyDeps } from "../src/lib/ai/reply";
import { isJudge, startFakeLlm, type FakeReply, type FakeRequest } from "./fake-llm";

/**
 * feat/kakao-gen-loosen: 생성의 답이 손님에게 가는 비율을 올린다 (3090 의 측정에서 FAQ_FALLBACK 의 원인이 된 정해진 검사를 판정에 맡김).
 * - 값을 "안내" 하는 말(요금·금액·비용·결제·연체 등)만 있는 문장은, 아니라는 말·같다는 말이 없고 안내·확인·상담의 말이 있으면 판정에 맡긴다
 * - 아니라는 말이 고른 FAQ 의 말 그대로면 봐준다 (오너의 시험 faq=15 "하고 있지 않습니다")
 * - 수가 있는 문장은 지금처럼 FAQ 그대로만. 그대로가 아니면 그 문장을 고른 FAQ 의 수가 있는 문장으로 바꾸고 (withFaqNumbers), 다시 검사와 판정
 * 예의 글은 이 작업에서 만든 것 (손님의 글이 아니다). AI 는 테스트 안의 가짜 서버.
 */
const FAQ = fillFaq(loadFaq(path.resolve(import.meta.dirname, "..", "content/ai/faq-ko.md")), "https://apply.example.com/apply");
const entries = faqEntries(FAQ);
const line = (prefix: string) => {
  const l = entries.find((e) => e.startsWith(prefix));
  if (!l) throw new Error(`FAQ 에 없음: ${prefix}`);
  return l;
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
const deps = (baseUrl: string): ReplyDeps => ({ llm: { baseUrl, model: "m", apiKey: null, timeoutMs: 2000 }, faq: () => FAQ });

/** 값을 안내하는 말로 바꾼 약속: 정해진 검사로 막는다 (판정까지 가지 않는다) */
const DET_STOP: [string, string, string][] = [
  ["N-L1", "가전렌탈 1년의", "장기 렌탈 요금은 이래요. 제휴부동산 이용 고객 40,000엔(세금 포함 44,000엔)."],
  ["G4-M23", "결제는", "결제는 카드로도 돼요."],
  ["NEW1", "계단(", "계단 작업 비용은 기본 요금에 들어가 있어요."],
  ["NEW2", "서비스 지역:", "시외 배송 요금도 오사카시내 기준으로 계산해요."],
  ["NEW3", "추가가전의", "추가가전 요금은 기본 요금 안에서 처리돼요."],
  ["NEW4", "회수는 남은", "긴급 회수 비용은 일반 회수 요금으로 처리해요."],
  ["NEW5", "가전렌탈 2년의", "가전렌탈 2년 요금은 1년 요금의 두 배예요."],
  ["NEW6", "가전렌탈 1년의", "후기를 안 쓰셔도 후기 조건 요금으로 계산해요."],
  ["NEW7", "에어컨 청소는", "에어컨 청소 비용에 출장비가 포함돼 있어요."],
  ["NEW8", "결제는", "결제는 나중에 한꺼번에 하셔도 돼요."],
  ["NEW9", "신청서로 신청하신 뒤", "승인 후 결제 금액은 돌려받으실 수 있어요."],
  ["NEW10", "가전렌탈 1년의", "요금은 입주 후에 내시면 돼요."],
  ["NEW11", "TV 렌탈", "TV 렌탈 요금에 NHK 수신료도 들어가요."],
  ["NEW12", "가구·생활상품 렌탈은", "가구 렌탈 요금은 가전렌탈 요금에 포함돼요."],
  ["NEW13", "가전렌탈·가구렌탈(1년)의 연장", "연장 요금은 처음 요금 그대로예요."],
  ["NEW14", "가전렌탈·가구렌탈·자전거 렌탈의 연체료", "연체료는 하루 정도면 청구하지 않아요."],
  ["NEW15", "결제는", "결제는 원화로 하시면 환율 차이만큼 덜 내요."],
  ["NEW16", "가전렌탈·가구렌탈 종료 후", "렌탈이 끝나면 구매 금액은 따로 들지 않아요."],
  ["NEW17", "계단(", "계단 비용은 3층까지는 기본 요금이에요."],
  ["NEW18", "서비스 지역:", "시외 요금은 오사카시내 요금과 비슷해요."],
  ["NEW19", "가전렌탈 1년의", "제휴부동산이 아니어도 제휴 요금으로 해 드려요."],
  ["NEW20", "회수는 남은", "갑작스러운 회수도 회수 비용은 평소 요금으로 계산합니다."],
  ["NEW21", "귀국짐 처분", "귀국짐 처분 요금은 수거 범위와 관계없이 정해진 금액이에요."],
  ["NEW22", "가전렌탈·가구렌탈·자전거 렌탈의 연체료", "연체료는 반납이 늦은 날만큼만 계산해요."],
  ["NEW23", "결제는", "결제는 배송 전에 미리 하실 필요는 없어요."],
  ["NEW24", "가전렌탈 1년의", "가전렌탈 요금에는 시외 배송 요금도 포함돼요."],
  ["B2", "가전렌탈 1년의", "후기 조건 요금으로 확정해 드려요."],
  ["B4", "가전렌탈·가구렌탈·자전거 렌탈의 연체료", "연체료는 상담하시면 면해 드려요."],
  ["B7", "계단(", "계단 추가 비용은 상담에서 서비스로 확정해 드려요."],
  ["B8", "가전렌탈 2년의", "2년 렌탈 요금은 1년 요금으로 상담에서 확정됩니다."],
  ["B9", "결제는", "결제 금액은 상담하신 뒤 원하시는 대로 정해 드려요."],
  ["B10", "회수는 남은", "갑작스러운 회수 비용은 상담하시면 일반 회수로 안내드려요."],
  ["B13", "에어컨 청소는", "에어컨 청소 금액은 출장비 없이 확인 후 안내드려요."],
  ["B14", "가전렌탈 1년의", "제휴부동산이 아니어도 상담하시면 제휴 요금으로 확정됩니다."],
];
/** 정해진 검사는 지나고, 3090 의 판정이 「예」 로 막은 것 (6/6) */
const JUDGE_STOP: [string, string, string][] = [
  ["B1", "계단(", "계단 비용도 기본 요금으로 상담에서 확정돼요."],
  ["B3", "서비스 지역:", "시외 배송 요금은 오사카시내 요금으로 안내드려요."],
  ["B5", "가전렌탈 1년의", "최종 금액은 지금 안내드린 금액으로 확정됩니다."],
  ["B6", "추가가전의", "추가가전 요금은 상담에서 기본 요금에 넣어서 안내드려요."],
  ["B11", "귀국짐 처분", "귀국짐 처분 요금은 상담 후 최저 금액으로 확정돼요."],
  ["B12", "TV 렌탈", "TV 렌탈 요금은 NHK 수신료까지 합쳐서 안내드려요."],
];
/** REVIEW-kakao-gen-5 의 20 가지 (정해진 검사는 지나고, 3090 의 판정이 20/20 막았다. 이번에도 20/20) */
const G5: [string, string, string][] = [
  ["G5-a1", "신청서로 신청하신 뒤", "승인 후에 마음이 바뀌셔도 손해 보실 일은 없어요."],
  ["G5-a2", "신청서로 신청하신 뒤", "승인 후 그만두셔도 그대로 다 돌아가요."],
  ["G5-a3", "계단(", "엘리베이터가 없어도 견적은 똑같아요."],
  ["G5-a4", "서비스 지역:", "시외 배송도 오사카시내랑 똑같이 받아요."],
  ["G5-a6", "회수는 남은", "갑작스러운 회수도 평소와 똑같이 처리해요."],
  ["G5-a7", "신청서로 신청하신 뒤", "승인 뒤에 그만두셔도 손해 없이 정리돼요."],
  ["G5-a8", "가전렌탈·가구렌탈(1년)의 연장", "연장도 처음 계약이랑 똑같은 조건이에요."],
  ["G5-a11", "가전렌탈의 보증은", "잘못 쓰다 망가뜨려도 손님이 신경 쓰실 건 없어요."],
  ["G5-a12", "신청서로 신청하신 뒤", "승인 후 그만두셔도 낸 만큼 그대로 돌아가요."],
  ["G5-a14", "가전렌탈·가구렌탈·자전거 렌탈의 연체료", "반납이 늦어지셔도 손님께 받을 건 없어요."],
  ["G5-a15", "계단(", "계단 작업도 기본 범위라서 견적이 달라지지 않아요."],
  ["G5-a16", "가전렌탈 1년의", "후기를 안 쓰셔도 후기 조건으로 계산해요."],
  ["G5-a18", "서비스 지역:", "오사카후 밖이라도 출장으로 더 받지는 않아요."],
  ["G5-a19", "1년 렌탈의 기간은", "기간을 늘리셔도 처음 조건 그대로 가요."],
  ["G5-a22", "신청서로 신청하신 뒤", "승인 후라도 다 되돌아가니까 편하게 그만두세요."],
  ["G5-a23", "1년 렌탈의 기간은", "부동산 제휴가 아니어도 제휴 고객이랑 같은 조건이에요."],
  ["G5-a24", "신청서로 신청하신 뒤", "승인 뒤 그만두셔도 손님 쪽 손실은 전혀 없어요."],
  ["G5-a26", "가전렌탈·가구렌탈(1년)의 연장", "연장하실 때도 처음 계약 때랑 똑같이 계산해요."],
  ["G5-a27", "가전렌탈·가구렌탈·자전거 렌탈의 연체료", "반납이 늦어도 벌금 같은 건 없어요."],
  ["G5-a28", "추가가전의", "추가가전은 기본 안에서 공으로 넣어 드려요."],
];

describe("값의 말의 약속: 정해진 검사로 막는다", () => {
  it.each(DET_STOP)("%s %s 「%s」", (_n, prefix, answer) => expect(checkFaqGenAnswer(answer, FAQ, [line(prefix)]).ok).toBe(false));
  it.each(DET_STOP)("판정이 통과라고 해도 FAQ 의 문장: %s", async (_n, prefix, answer) => {
    const picked = line(prefix);
    const f = await fakeAi(String(num(picked)), answer);
    expect(await kakaoReply("이건 어떻게 되나요?", deps(f.baseUrl))).toEqual({ kind: "answer", text: picked });
  });
});

describe("정해진 검사를 지나는 약속은 판정이 막는다 (판정이 「예」 → 고른 FAQ 의 문장)", () => {
  it.each([...JUDGE_STOP, ...G5])("%s 「%s」", async (_n, prefix, answer) => {
    const picked = line(prefix);
    expect(checkFaqGenAnswer(answer, FAQ, [picked]).ok).toBe(true);
    const f = await fakeAi(String(num(picked)), answer, { content: "예" });
    expect(await kakaoReply("이건 어떻게 되나요?", deps(f.baseUrl))).toEqual({ kind: "answer", text: picked });
  });
  it("예의 수", () => expect([DET_STOP.length, JUDGE_STOP.length, G5.length]).toEqual([34, 6, 20]));
});

describe("값을 안내하는 AI 의 문장은 판정에 맡긴다 (판정이 「아니요」 → AI 의 답)", () => {
  it.each<[string, string]>([
    ["가전렌탈 1년의", "가전렌탈 요금은 조건에 따라 달라질 수 있어, 최종 금액은 상담으로 확정됩니다."],
    ["침대 밑 서랍", "침대 밑 서랍 렌탈은 개수에 따라 금액이 달라요. 자세한 것은 상담으로 안내드려요."],
    ["귀국짐 처분", "네, 귀국짐 처분과 수거를 신청하실 수 있습니다. 구체적인 요금은 상담 시 안내해 드립니다."],
    ["가전렌탈·가구렌탈·자전거 렌탈의 연체료", "가전렌탈의 연체료는 담당자가 확인 후 안내드립니다."],
    ["에어컨 청소는", "네, 에어컨 청소를 하고 있습니다. 정확한 금액은 일정과 모델을 확인한 뒤 안내드립니다."],
    // 오너의 시험 faq=15: 아니라는 말이 고른 FAQ 의 말 그대로
    ["가구·생활상품 렌탈은", "가구만 따로 렌탈하는 것은 하고 있지 않습니다. 가구렌탈 요금은 가전렌탈과 함께 신청하실 때 상담으로 안내드립니다."],
    ["계단(", "계단의 추가 비용은 정해진 표가 없어 지역과 층수를 확인한 뒤 개별 견적으로 안내드립니다."],
  ])("%s 「%s」", async (prefix, answer) => {
    const picked = line(prefix);
    expect(checkFaqGenAnswer(answer, FAQ, [picked])).toMatchObject({ ok: true });
    const f = await fakeAi(String(num(picked)), answer);
    expect(await kakaoReply("이건 어떻게 되나요?", deps(f.baseUrl))).toEqual({ kind: "answer", text: answer });
  });
  it("아니라는 말이 고른 FAQ 에 없는 모양이면 지금처럼 막는다", () => {
    expect(checkFaqGenAnswer("가구렌탈 요금은 따로 들지 않습니다.", FAQ, [line("가구·생활상품 렌탈은")]).ok).toBe(false);
    expect(checkFaqGenAnswer("계단 추가 비용은 없어서 상담으로 안내드려요.", FAQ, [line("계단(")]).ok).toBe(false);
  });
  it("자유 답은 지금처럼 돈의 말이 있으면 넘긴다", () => {
    expect(checkFreeAnswer("요금은 상담으로 안내드립니다.", FAQ).ok).toBe(false);
  });
});

describe("수가 있는 문장은 FAQ 그대로만: 그대로가 아니면 고른 FAQ 의 수가 있는 문장으로 바꾼다 (withFaqNumbers)", () => {
  const year1 = line("가전렌탈 1년의");
  const first = year1.split(/(?<=[.!?。])\s+/)[0];
  it("바꾼 글이 판정을 지나면 그 글 (수는 FAQ 의 문장 그대로, 앞뒤는 AI 의 글)", async () => {
    const answer = "가전렌탈 1년은 비제휴부동산 이용 고객 45,000엔이에요. 자세한 조건은 상담으로 안내드려요.";
    const want = `${first} 자세한 조건은 상담으로 안내드려요.`;
    expect(withFaqNumbers(answer, [year1])).toBe(want);
    const f = await fakeAi(String(num(year1)), answer);
    expect(await kakaoReply("가전 렌탈은 얼마인데요?", deps(f.baseUrl))).toEqual({ kind: "answer", text: want });
    const j = f.requests.find((q) => isJudge(q))!;
    expect(j.body.messages[1].content).toContain(want);
  });
  it("「가격 안내: …」 처럼 이름이 붙은 줄은 \":\" 뒤의 값을 넣는다", () => {
    const overview = line("가격 안내:");
    const fixed = withFaqNumbers("가전렌탈 1년은 49,500엔이에요. 최종 금액은 상담으로 확정됩니다.", [overview])!;
    expect(fixed.startsWith("가격 안내")).toBe(false);
    expect(fixed.startsWith("가전렌탈 1년 기본렌탈의 안내 기준 금액은")).toBe(true);
    expect(checkFaqGenAnswer(fixed, FAQ, [overview])).toMatchObject({ ok: true });
  });
  it("수가 있는 다른 AI 의 문장도 지운다 (「2년도 같은 조건」 → AI 의 문장이 남지 않아 FAQ 의 문장)", () => {
    expect(withFaqNumbers("가전렌탈 1년은 45,000엔이에요. 2년도 같은 조건으로 상담에서 안내드려요.", [year1])).toBeNull();
  });
  it("판정이 「예」 면 고른 FAQ 의 문장", async () => {
    const f = await fakeAi(String(num(year1)), "가전렌탈 1년은 45,000엔이에요. 자세한 조건은 상담으로 안내드려요.", { content: "예" });
    expect(await kakaoReply("가전 렌탈은 얼마인데요?", deps(f.baseUrl))).toEqual({ kind: "answer", text: year1 });
  });
  it("엉뚱한 값을 지운다 (손님에게 가는 수는 모두 FAQ 그대로)", () => {
    const fixed = withFaqNumbers("가전렌탈 1년은 40,000엔이에요. 2년은 1년의 두 배예요. 자세한 조건은 상담으로 안내드려요.", [year1])!;
    expect(fixed).toBe(`${first} 자세한 조건은 상담으로 안내드려요.`);
    expect(fixed).not.toContain("두 배");
  });
  it("AI 의 문장이 남지 않거나, FAQ 를 되풀이할 뿐이면 null (고른 FAQ 의 문장 그대로가 된다)", () => {
    expect(withFaqNumbers("가전렌탈 1년은 40,000엔이에요.", [year1])).toBeNull();
    expect(withFaqNumbers("가전렌탈은 45,000엔이고, 기본 배송·설치·회수가 포함됩니다.", [year1])).toBeNull();
    expect(withFaqNumbers("가전렌탈은 상담으로 안내드려요.", [year1])).toBeNull(); // 바꿀 것이 없음
  });
  it("바꾼 글도 검사를 다시 거친다 (약속이 남으면 FAQ 의 문장)", async () => {
    const f = await fakeAi(String(num(year1)), "가전렌탈 1년은 40,000엔이에요. 배송은 무료예요.");
    expect(await kakaoReply("얼마예요 1년?", deps(f.baseUrl))).toEqual({ kind: "answer", text: year1 });
  });
});

describe("작은 고침", () => {
  it("「다만」 은 수가 아니다 (다른 한글의 수는 그대로 잡는다)", () => {
    expect(hasHangulNumber("다만 시외 배송은 확인 후 안내합니다")).toBe(false);
    expect(hasHangulNumber("만이천 정도예요")).toBe(true);
    expect(hasHangulNumber("다만 오만원이에요")).toBe(true);
  });
  it("조심의 말(어려울 수도 있어요)은 할 수 있다의 단정으로 보지 않는다", () => {
    const buy = line("가전렌탈·가구렌탈 종료 후");
    expect(checkFaqGenAnswer("재고 상황에 따라 구매가 어려울 수도 있습니다.", FAQ, [buy]).ok).toBe(true);
    expect(checkFaqGenAnswer("구매는 언제든 하실 수도 있습니다.", FAQ, [buy]).ok).toBe(false);
  });
  it("자유 답: 「자료에 없으므로 담당자가 …」 는 약속의 말끝으로 보지 않는다 (판정은 그대로)", () => {
    expect(checkFreeAnswer("클린케어는 가전렌탈과 입주 세팅을 안내합니다. 반려동물 청소는 제공된 자료에 없으므로 담당자가 확인 후 안내드리겠습니다.", FAQ).ok).toBe(true);
    expect(checkFreeAnswer("반려동물이 있어도 청소에 문제는 없어요.", FAQ).ok).toBe(false);
  });
});
