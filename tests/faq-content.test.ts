import { afterEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { faqEntries, selectFaqReply, SELECT_MARKER } from "../src/lib/ai/faq-select";
import { allowedAmounts, faqForPrompt, findDomains, findLinks } from "../src/lib/ai/knowledge";
import { checkAnswer } from "../src/lib/ai/policy";
import { startFakeLlm, type FakeRequest } from "./fake-llm";

/**
 * 저장소의 content/ai/faq-ko.md (실제 요금·서비스. 출처는 REPORT-faq.md).
 * faq-only 에서는 고른 한 줄이 그대로 손님에게 가므로, 한 줄 한 줄이 그대로 내보낼 수 있는 답이어야 한다.
 */
const FAQ = readFileSync(path.resolve(import.meta.dirname, "..", "content/ai/faq-ko.md"), "utf8");
const ENTRIES = faqEntries(FAQ);
const NOTE = "세금 별도이며 지역·층수·옵션에 따라 달라질 수 있고, 최종 금액은 상담으로 확정됩니다.";

describe("faq-ko.md 의 항목 (faq-only 로 그대로 나가는 줄)", () => {
  it("빈칸이 아닌 항목이 충분히 있다", () => {
    expect(ENTRIES.length).toBeGreaterThanOrEqual(40);
  });

  it("신청서 링크·개인 정보 안내 줄 밖의 모든 답이 세금·지역·층수·옵션·상담 확정의 한 문장으로 끝난다", () => {
    const without = ENTRIES.filter((e) => !e.endsWith(NOTE));
    expect(without).toEqual(["주소·연락처 같은 개인 정보는 채팅이 아니라 신청서에 적어 주세요.", "시간 밖에 온 메시지는 다음 답변 시간에 담당자가 확인합니다."]);
  });

  it.each(ENTRIES.map((e) => [e.slice(0, 30), e]))("출구 검사를 그대로 지난다: %s…", (_k, e) => {
    expect(checkAnswer(e, FAQ)).toEqual({ ok: true, text: e });
  });

  it("링크·도메인·전화번호 모양·카페 주소가 없다 (AI 에게 가는 부분)", () => {
    const body = faqForPrompt(FAQ);
    expect(findLinks(body)).toEqual([]);
    expect(findDomains(body)).toEqual([]);
    expect(body).not.toMatch(/\d{2,4}-\d{2,4}-\d{3,4}/);
    expect(body).not.toMatch(/cafe|naver|daum|tistory|kakao/i);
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
  ["가전렌탈 1년 얼마예요?", "가전렌탈 1년 요금은", "45,000엔"],
  ["2년 렌탈은요?", "가전렌탈 2년 요금은", "67,500엔"],
  ["제휴부동산이면 왜 40,000엔이에요?", "5,000엔을 지원", "40,000엔"],
  ["기본가전은 몇 개까지 골라요?", "최대 8개", null],
  ["세탁기 용량 몇 키로예요?", "4.2kg", null],
  ["세탁기 큰 걸로 바꾸면 추가 얼마예요?", "용량 업은", "7,000엔"],
  ["급수호스 추가 돼요?", "급수호스", "1,000엔"],
  ["드라이기 추가하면?", "추가가전은 멀티탭", "2,000엔"],
  ["TV 도 빌릴 수 있어요?", "TV 렌탈은", "17,000엔"],
  ["전등 없는데 빌려요?", "실링라이트", "4,000엔"],
  ["서큘레이터 얼마예요?", "서큘레이터", null],
  ["가구만 빌릴 수 있나요?", "가구만 따로", null],
  ["싱글침대 렌탈 얼마?", "침대 렌탈(1년)", "16,000엔"],
  ["책상이랑 의자는요?", "책상 렌탈", "8,000엔"],
  ["커튼 있어요?", "커튼 5,000엔", "5,000엔"],
  ["코타츠 렌탈해요?", "코타츠", "14,000엔"],
  ["바닥 보호 카펫 8조는?", "바닥보호카펫", "14,000엔"],
  ["자전거 렌탈 있나요?", "자전거", "15,000엔"],
  ["중고 가전 세트 사고 싶어요", "3종 세트 판매(", "25,000엔"],
  ["에어컨 청소 얼마예요?", "에어컨 청소는", "10,000엔"],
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
  ["고장 나면 어떻게 해요?", "렌탈 보증은", null],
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
