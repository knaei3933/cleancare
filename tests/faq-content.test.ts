import { afterEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { isItemListEntry } from "../src/lib/ai/item-prices";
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
// fix/ai-items: {{ITEM_PRICES}} 가 채운 목록의 두 줄은 값의 표에서 만든 것 → 손으로 적은 줄의 시험에서 뺀다 (목록의 줄은 tests/ai-items.test.ts)
const ENTRIES = faqEntries(FAQ).filter((e) => !isItemListEntry(e));
const ALL_ENTRIES = faqEntries(FAQ);
const NOTE = "세금 별도이며 시기·지역·층수·옵션 등 조건에 따라 달라질 수 있어, 최종 금액은 상담으로 확정됩니다.";
/** 세금 포함 금액이 있는 줄의 끝 (서비스_가격_CS가이드 1장: 세금 포함액 = 세금 별도 금액 + 10%) */
const NOTE_TAX = "세금 포함 금액은 세금 별도 금액에 세금 10%를 더한 금액이며, 시기·지역·층수·옵션 등 조건에 따라 달라질 수 있어, 최종 금액은 상담으로 확정됩니다.";
/** 가이드가 세금을 정하지 않은 줄(3장 「가전 규격 변경·부품」: 세금 별도확인·과세 확인)의 끝 (REVIEW-kakao-faq M2) */
const NOTE_TAXQ = "세금 포함 여부는 확인 후 안내드리며, 시기·지역·층수·옵션 등 조건에 따라 달라질 수 있어, 최종 금액은 상담으로 확정됩니다.";
const endsOk = (e: string) => e.endsWith(NOTE) || e.endsWith(NOTE_TAX) || e.endsWith(NOTE_TAXQ);

describe("faq-ko.md 의 항목 (faq-only 로 그대로 나가는 줄)", () => {
  it("빈칸이 아닌 항목이 충분히 있다", () => {
    expect(ENTRIES.length).toBeGreaterThanOrEqual(40);
  });

  it("신청서 링크·개인 정보·상담 가능 시간·문의하기 줄 밖의 모든 답이 세금·시기·지역·층수·옵션·상담 확정의 한 문장으로 끝난다", () => {
    const without = ENTRIES.filter((e) => !endsOk(e));
    expect(without).toEqual([
      `입주 신청은 신청서로 받습니다. ${APPLY_URL_FALLBACK}`,
      "주소·연락처 같은 개인 정보는 채팅이 아니라 신청서에 적어 주세요.",
      "상담 가능 시간은 평일 09:00~17:00(일본 시간)입니다. 그 밖의 시간(주말·일본 공휴일 포함)에 보내신 문의는 다음 상담 가능 시간에 답변드립니다.",
      `문의는 카카오톡 채팅(${KAKAO_CHAT_URL})으로 보내 주세요.`,
      "렌탈 종료 1개월 전에는 내 신청 화면(/my)의 '렌탈 종료 선택'에서 회수·연장·구매·운반 중 하나를 고를 수 있고, 고객이 고른 방법은 담당자가 확인한 뒤 확정됩니다. 세부 일정·금액은 담당자가 확인한 뒤 안내드립니다.",
    ]);
  });

  it("세금 포함 금액이 있는 줄만 세금 포함의 끝 문장으로 끝난다 (세금 별도의 끝 문장과 어긋나지 않게)", () => {
    for (const e of ENTRIES) expect(e.endsWith(NOTE_TAX), e.slice(0, 30)).toBe(/세금 포함(으로)? [^.]*\d엔/.test(e));
    expect(ENTRIES.filter((e) => e.endsWith(NOTE_TAX))).toHaveLength(3);
  });

  it("M2·N1: 가이드가 세금을 정하지 않은 줄(용량 업·부품·오븐렌지 변경·현장비)만 「세금 포함 여부는 확인 후 안내」 로 끝나고, 금액은 그대로 (연장은 대표 12/02 로 세금 별도)", () => {
    const q = ENTRIES.filter((e) => e.endsWith(NOTE_TAXQ));
    const heads = [/^용량 업의 안내 기준 금액은/, /^냉장고 바닥보호시트/, /^오븐렌지 변경, 스마트TV/, /^계단\(엘리베이터가/];
    expect(ENTRIES.find((e) => e.startsWith("가전렌탈·가구렌탈(1년)의 연장은"))!.endsWith(NOTE_TAXQ)).toBe(false);
    expect(q).toHaveLength(heads.length);
    for (const h of heads) expect(q.filter((e) => h.test(e)), String(h)).toHaveLength(1);
    for (const e of q) expect(e).not.toContain("세금 별도");
    expect(q.find((e) => e.startsWith("용량 업"))).toContain("기본 제품을 바꾸는지 더하는지"); // 밥솥 5합: 가이드 「대체/추가 구분」
  });

  it("N4: 가이드에 없는 품목(에어컨 본체 렌탈)은 FAQ 에 없다", () => {
    expect(faqForPrompt(FAQ)).not.toContain("에어컨 본체");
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

  it("할인·이벤트는 넣지 않았다. 무료는 승인 전 취소(가이드 6장) 한 줄에만, 후기는 가이드 1장의 「제휴+후기」 조건에만", () => {
    const body = faqForPrompt(FAQ);
    for (const w of ["이벤트", "공짜"]) expect(body).not.toContain(w);
    // fix/cafe-service (대표 12/02): 할인은 「제휴 부동산 혜택:」 한 줄에만 (금액 없이 담당자 확인), 무료는 연장 시의 이사 운반에도
    expect(ENTRIES.filter((e) => e.includes("할인"))).toEqual([expect.stringMatching(/^제휴 부동산 혜택: [^.]*할인 혜택이 있습니다\. 할인 금액과 대상인지는 담당자가 확인 후 안내드립니다\./)]);
    expect(ENTRIES.filter((e) => e.includes("무료"))).toEqual([
      expect.stringMatching(/^신청서로 신청하신 뒤 클린케어가 승인하기 전의 취소는 무료이며/),
      expect.stringMatching(/^이사할 때 렌탈 제품 운반은 렌탈 연장이 조건이며, [^.]*무료로 운반해 드립니다\(렌탈 연체 중에는 안 됩니다\)/),
    ]);
    for (const e of ENTRIES.filter((x) => x.includes("후기"))) expect(e, e.slice(0, 30)).toMatch(/제휴부동산 이용 고객이 후기 조건|후기 조건의 1년 38,000엔|제휴\+후기 38,000엔/);
  });

  it("가이드가 금액을 정하지 않은 것·통화 단위 생략·과거 금액의 줄에는 금액이 없다 (금액은 여기에 적지 않고, 줄에 수가 없는 것만 본다)", () => {
    // FAQ 의 엔 금액이 모두 가이드의 금액 표에 있는지는 tests/faq-price-guide.test.ts (표에는 이런 금액이 없다)
    for (const k of ["오븐렌지 변경, 스마트TV", "3종 세트 판매(", "에어컨 청소는", "에어컨 기본 설치·탈거는", "세탁기 청소·청소 세트"]) {
      const l = ENTRIES.filter((e) => e.includes(k));
      expect(l, k).toHaveLength(1);
      expect(money(l[0]), k).toEqual([]);
    }
  });

  it("넣은 기본 금액은 FAQ 에서 말할 수 있는 금액이다 (가이드 1장의 세금 별도·포함 10 금액 등)", () => {
    const a = allowedAmounts(FAQ);
    for (const n of ["45000엔", "49500엔", "40000엔", "44000엔", "38000엔", "41800엔", "67500엔", "74250엔", "60000엔", "66000엔", "7000엔", "4000엔", "1000엔", "16000엔", "3000엔", "12000엔", "80%", "10%"]) expect(a.has(n), n).toBe(true);
  });

  it("L2: 제휴+후기 38,000엔은 더 빼지 않되, 납부 방식(나중 정산 등)은 단정하지 않는다", () => {
    const l = ENTRIES.filter((e) => e.includes("제휴 지원 5,000엔"));
    expect(l).toHaveLength(1);
    expect(l[0]).not.toContain("그 금액 그대로");
    expect(l[0]).toContain("최종 납부 방식은 확인 후 안내");
  });

  it("L5: 서비스 지역은 시외 도시를 나열해 가능하다고 단정하지 않는다 (가이드: 시외는 개별 견적)", () => {
    const l = ENTRIES.filter((e) => e.startsWith("서비스 지역:"));
    expect(l).toHaveLength(1);
    expect(l[0]).not.toMatch(/쿄토|나라|코베|사카이|이즈미사노|가능하고/);
    expect(l[0]).toContain("개별 견적");
  });
});

/** 질문 → 답이 되는 항목에만 있는 말 (가짜 AI 는 이 말이 든 항목의 번호를 고른다) */
const CASES: [string, string, string | null][] = [
  ["가전렌탈 1년 얼마예요?", "가전렌탈 1년의 안내 기준 금액은", "45,000엔"],
  ["2년 렌탈은요?", "가전렌탈 2년의 안내 기준 금액은", "67,500엔"],
  ["제휴부동산이면 왜 40,000엔이에요?", "제휴 지원 5,000엔을 다시 빼지 않으며", "40,000엔"],
  ["기본가전은 몇 개까지 골라요?", "희망렌탈(청소기·선풍기·히터 중 1택", null],
  ["세탁기 용량 몇 키로예요?", "4.2kg", null],
  ["세탁기 큰 걸로 바꾸면 추가 얼마예요?", "용량 업의", "7,000엔"],
  ["급수호스 추가 돼요?", "급수호스", "1,000엔"],
  ["드라이기 추가하면?", "추가가전의 안내 기준 금액은 멀티탭", "2,000엔"],
  ["TV 도 빌릴 수 있어요?", "TV 렌탈의", "17,000엔"],
  ["전등 없는데 빌려요?", "실링라이트", "4,000엔"],
  ["서큘레이터 얼마예요?", "서큘레이터(6조) 4,000엔", "4,000엔"],
  // fix/faq-prices: 대표의 새 표 (2026-12-01)
  ["청소기 추가하면?", "청소기(유선 스틱형) 4,000엔", "4,000엔"],
  ["히터도 추가돼요?", "히터 4,000엔", "4,000엔"],
  ["에어프라이어 빌릴 수 있어요?", "에어프라이어 5,000엔", "5,000엔"],
  ["인덕션 있어요?", "인덕션 12,000엔", "12,000엔"],
  ["좌식 책상은요?", "좌식 책상·의자는 5,000엔", "5,000엔"],
  ["세탁기 용량 기본만 하면요?", "4.5kg 이상", null],
  // fix/faq-decide (대표의 답 2026-12-01)
  ["침대 밑 수납함 3개 얼마?", "침대 밑 수납함(서랍)", "1개 2,000엔 × 개수"], // fix/ai-items: "침대 밑 수납함" 은 가구렌탈 목록의 줄에도 있다
  ["전등 얼마?", "실링라이트", "1개 4,000엔"],
  ["냉장고 용량?", "냉장고 110L 이상이고, 그 외에는 세탁기 4.2kg 이상·냉장고 80L 이상", null],
  ["밥솥 5합으로 바꾸면요?", "밥솥 5합 4,000엔", "4,000엔"],
  ["오븐렌지로 바꿀 수 있어요?", "오븐렌지 변경", null],
  ["실내 건조대도 빌려요?", "실내 건조대", "3,000엔"],
  // fix/ai-items2 (대표 12/02): 2년 = 1년 × 1.5 의 줄 (fix/term-pricing) (금액은 적지 않고 규칙만)
  ["침대 2년 렌탈하면 얼마예요?", "추가렌탈·가구렌탈의 2년 렌탈 요금은", null],
  ["가구만 빌릴 수 있나요?", "가구만 따로", "2,000엔부터 26,000엔까지"], // fix/ai-combo: 값의 폭을 더함
  ["가구 렌탈 얼마예요?", "가구 렌탈 안내:", "2,000엔부터 26,000엔까지"],
  ["가구랑 가전 같이 하면?", "가구만 따로", "2,000엔부터 26,000엔까지"],
  ["싱글침대 렌탈 얼마?", "침대 렌탈(1년)의", "16,000엔"],
  ["싱글 침대 가격", "가능한 한 당일 배송합니다", "16,000엔"],
  ["책상이랑 의자는요?", "책상 렌탈", "8,000엔"],
  ["커튼 있어요?", "커튼 5,000엔", "5,000엔"],
  ["코타츠 렌탈해요?", "겨울 상품 렌탈(1년)", "14,000엔"], // fix/cafe-service: 코타츠의 구성·크기 줄이 따로 있다
  ["바닥 보호 카펫 8조는?", "바닥보호카펫", "14,000엔"],
  ["자전거 렌탈 있나요?", "자전거 렌탈(1년)", "15,000엔"],
  ["중고 가전 세트 사고 싶어요", "3종 세트 판매(", null],
  ["에어컨 청소 얼마예요?", "에어컨 청소는 일정", null],
  ["에어컨 설치비는?", "에어컨 기본 설치·탈거는", null],
  ["세탁기 청소도 해요?", "세탁기 청소·청소 세트", null],
  ["방역도 하나요?", "방역 소독", null],
  ["귀국할 때 짐 처분해 주나요?", "귀국짐 처분·수거는", null],
  ["입주 세팅 도와주세요", "입주 세팅은", null],
  ["렌탈 기간이 어떻게 돼요?", "약 12개월", null],
  ["연장하면 얼마예요?", "80%로", "80%"],
  ["끝나고 사도 돼요?", "구매 금액과 소유권", "80~90%"], // fix/cafe-service (대표 12/02)
  ["회수는 언제 해요?", "회수는 남은", null],
  ["연체되면요?", "연체료", "10%"], // fix/cafe-service: 게시글 3개 같은 값 (대표 12/02 의 1개월 10% 와도 같다)
  ["중간에 해약하면요?", "중도 해약", null],
  ["승인 전에 취소하면요?", "승인하기 전의 취소는 무료", null],
  ["고장 나면 어떻게 해요?", "가전렌탈의 보증은", null],
  ["산 가전 보증은요?", "세트 판매의 보증", null],
  ["이사하면 가전 옮겨 주나요?", "운반은", null],
  ["엘리베이터 없는 4층이에요", "개별 견적으로 안내드리니", "3,000엔"], // fix/cafe-service 계단 (대표 12/02)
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
      expect(endsOk(r.text)).toBe(true);
      if (amount) expect(r.text).toContain(amount);
      else expect(r.text).not.toMatch(/\d(엔|%)/);
    }
    expect(f.requests).toHaveLength(1);
  });
});

/** 검수 H1: 금액은 "안내 기준 금액" 으로만 (값 그대로, 말투만 단정하지 않게) */
describe("H1: 금액을 단정하지 않는다", () => {
  it("엔 금액이 있는 줄은 모두 「안내 기준 금액」 이라고 쓰고, 「요금은 …엔」 처럼 단정하지 않는다", () => {
    const money = ENTRIES.filter((e) => /\d엔/.test(e));
    // 가이드 5장으로 중고 3종·에어컨 청소·설치의 금액을 빼고, 가격 안내 한 줄을 더해 18 줄
    expect(money.length).toBeGreaterThanOrEqual(18);
    for (const e of money) expect(e, e.slice(0, 30)).toContain("안내 기준 금액");
    for (const e of ENTRIES) expect(e).not.toMatch(/요금은 [^.]*\d엔/);
  });
});

/** 검수 M1: 연장·구매·연체·보증은 품목마다 원문대로 (자전거·2년은 다른 값이 있어 상담) */
describe("M1: 연장·구매의 조건을 다른 품목에 넓히지 않는다", () => {
  const line = (k: string) => ENTRIES.filter((e) => e.includes(k));
  it("연장의 % (1년 80%·6개월 50%·1개월 10%) 는 연장의 줄에만. 2년 렌탈 뒤·자전거도 같은 비율 (대표 12/02), 2년 뒤 1년 연장은 합계 230%", () => {
    const l = line("80%로");
    expect(l).toHaveLength(1);
    expect(l[0]).toMatch(/^가전렌탈·가구렌탈\(1년\)의 연장은/);
    expect(l[0]).not.toContain("연장 조건은 상담");
    expect(l[0]).toContain("2년 렌탈 뒤와 자전거 렌탈의 연장도 같은 비율이며");
    expect(l[0]).toContain("2년 뒤 1년 연장하시면 합계 230%");
    expect(l[0]).toContain("세금 별도이며");
    // 자전거의 70% 는 넣지 않는다. 50% 는 6개월 연장 (대표 12/02) 으로 연장의 줄에만
    expect(allowedAmounts(FAQ).has("70%")).toBe(false);
    expect(ENTRIES.filter((e) => e.includes("50%"))).toEqual(l);
    expect(l[0]).toContain("6개월 연장은 50%, 1개월씩 연장은 1개월에 10%");
    expect(l[0]).toContain("시외 배송료·계단 요금은 처음에 한 번만 내시는 것이라 연장 요금에 들어가지 않습니다");
  });
  // REVIEW-kakao-faq M1: 구매 금액·연체료는 승인 가이드에 수가 없어, 금액·비율을 말하지 않고 담당자가 확인 후 안내
  // fix/cafe-service (대표의 답 12/02): 가전·가구·바닥 카펫은 중고 시세의 80~90%, 자전거는 1년 렌탈 가격. 최종 금액은 담당자 확인
  it("구매는 가전·가구·바닥 카펫 중고 시세 80~90%, 자전거 1년 렌탈 가격, 최종 금액·재고는 담당자가 확인 후 안내", () => {
    const l = line("구매를 원하시면");
    expect(l).toHaveLength(1);
    expect(l[0]).toMatch(/^가전렌탈·가구렌탈 종료 후 구매/);
    expect(money(l[0])).toEqual(["80%", "90%"]);
    expect(l[0]).toContain("현재 중고 시세의 80~90% 가격");
    expect(l[0]).toContain("시세는 클린케어가 조사해서 안내");
    expect(l[0]).toContain("자전거 렌탈은 1년 렌탈 가격으로 구매하실 수 있습니다(2년으로 렌탈하셨어도 1년 렌탈 가격)");
    expect(l[0]).toContain("재고가 부족하면 구매가 어려울 수");
    expect(l[0]).toContain("담당자가 확인 후 안내");
    expect(l[0]).toContain("소유권이 저절로 넘어가지는 않습니다");
  });
  it("연체료는 1개월마다 초기 렌탈 금액의 10% (게시글, fix/cafe-service), 청구 금액은 담당자가 확인 후 안내. 노후화 보증은 가전에만, 가구는 상담, 자전거는 자전거의 보증 줄", () => {
    const l = line("연체료");
    expect(l).toHaveLength(1);
    expect(money(l[0])).toEqual(["10%"]);
    expect(l[0]).toContain("연체 1개월마다 초기 렌탈 금액의 10%");
    expect(l[0]).toContain("담당자가 확인 후 안내");
    expect(line("노후화")).toHaveLength(1);
    expect(line("노후화")[0]).toMatch(/^가전렌탈의 보증은/);
    expect(line("노후화")[0]).toContain("가구의 보증 범위는 상담");
    expect(line("노후화")[0]).toContain("자전거의 보증은 자전거 렌탈의 보증 안내를 따릅니다");
  });
  it("1년 렌탈의 기간만 12개월 이라고 말한다 (2년 렌탈에 넓히지 않는다)", () => {
    expect(line("약 12개월")[0]).toMatch(/^1년 렌탈의 기간은/);
  });
});

/**
 * 검수 L1: 기대 금액을 FAQ 파일에서 뽑지 않고 자료에서 손으로 적는다 (지금은 서비스_가격_CS가이드 1·3장. 가이드 그 자체와의 대조는 tests/faq-price-guide.test.ts).
 * 줄마다 "엔·% 금액의 모음" 이 정확히 같아야 한다 → 26,000→28,000 같은 변경·빠짐·더함이 걸린다.
 */
const PRICES: [string, string[]][] = [
  ["가격 안내:", ["49500엔", "44000엔", "41800엔", "45000엔", "40000엔", "38000엔", "10%"]],
  ["가전렌탈 1년의", ["45000엔", "49500엔", "40000엔", "44000엔", "38000엔", "41800엔", "10%"]],
  // 대표 12/02: 제휴+후기 2년 = 38,000 × 1.5 = 57,000 (세금 포함 62,700)
  ["가전렌탈 2년의", ["67500엔", "74250엔", "60000엔", "66000엔", "57000엔", "62700엔", "10%"]],
  ["제휴 지원 5,000엔", ["40000엔", "60000엔", "5000엔", "38000엔"]],
  ["용량 업의", ["7000엔", "7000엔", "4000엔", "10500엔", "10500엔"]], // 2년 = 7,000 × 1.5 (대표 12/02)
  ["배수 엘보", ["1000엔"]],
  // 서큘레이터 3,000→4,000엔·히터 4,000엔 (대표의 새 표 2026-12-01)
  ["추가가전의 안내 기준 금액은 멀티탭", ["500엔", "1500엔", "2000엔", "4000엔", "4000엔", "4000엔", "5000엔", "4000엔", "4000엔", "6000엔", "12000엔"]],
  ["주방·생활 추가가전", ["5000엔", "7000엔", "3000엔", "12000엔", "12000엔", "3000엔", "3000엔", "10000엔", "8000엔"]],
  ["TV 렌탈의", ["17000엔"]],
  ["실링라이트", ["4000엔"]], // fix/faq-decide: 방 크기별 금액 없음
  ["침대 렌탈(1년)의", ["16000엔", "26000엔"]],
  ["책상 렌탈", ["8000엔", "10000엔", "1000엔", "5000엔"]],
  ["침대 밑 수납함", ["2000엔", "2000엔"]], // fix/faq-decide: 1개 2,000엔 × 개수 (개수 할인 없음)
  ["가구만 따로", ["2000엔", "26000엔"]],
  ["연체 1개월마다", ["10%"]], // fix/cafe-service
  ["구매를 원하시면", ["80%", "90%"]], // fix/cafe-service (대표 12/02)
  ["자전거 구매:", ["10000엔", "15000엔", "18000엔"]], // fix/cafe-service: 자전거의 구매 = 1년 렌탈 가격 (대표 12/02)
  ["개별 견적으로 안내드리니", ["2000엔", "3000엔", "4000엔"]], // fix/cafe-service 계단 (대표 12/02, 게시글 1364)
  // fix/ai-combo (대표: 가구 렌탈의 설명이 모자람): 가구 렌탈의 값의 폭과 품목. 값은 위의 줄들과 같은 것뿐 (새 값 없음)
  // REVIEW-ai-items M1: 「TV다이·3단 수납장·행거(각 3,000엔)」 → 품목마다의 자리 (값이 따로 바뀔 수 있게)
  ["가구 렌탈 안내:", ["2000엔", "26000엔", "16000엔", "26000엔", "8000엔", "10000엔", "2000엔", "3000엔", "3000엔", "3000엔", "5000엔", "4000엔"]],
  ["수납·커튼", ["3000엔", "3000엔", "3000엔", "5000엔"]],
  ["침구 렌탈", ["5000엔", "5000엔", "6000엔", "2000엔"]],
  ["겨울 상품", ["14000엔", "15000엔", "22000엔"]],
  ["세탁봉", ["2000엔", "3000엔"]],
  ["바닥보호카펫", ["12000엔", "13000엔", "14000엔", "16000엔", "20000엔", "22000엔", "24000엔"]],
  ["자전거 렌탈(1년)", ["10000엔", "15000엔", "18000엔"]],
  // 대표 12/02: 연장 = 1년 100% 기준 1년 80%(합계 180%)·6개월 50%·1개월 10%. 예의 금액은 1년 비제휴 45,000엔에서 (36,000·22,500·4,500)
  ["80%로", ["100%", "80%", "180%", "50%", "10%", "230%", "45000엔", "36000엔", "22500엔", "4500엔"]],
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
    ["자전거 연장하면 몇 %예요?", "2년 렌탈 뒤와 자전거 렌탈의 연장도 같은 비율"], // 대표 12/02
    ["에어컨 세척 비용은요?", "확인한 뒤 금액을 안내"],
    ["에어컨 떼어 가는 것만 돼요?", "에어컨 기본 설치·탈거는"],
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
    "1.2만 엔입니다.", "15,000엔에서 3,000엔 빼서 12,000엔", "청소 작업은 97,000엔입니다.", "기본 청소는 12,000엔이에요.",
    "45,000엔에서 5,000엔 빼서 40,000엔이에요.", "커튼은 3,000엔이에요.", "세미더블침대는 16,000엔이에요.", "자전거 연장은 80%예요.",
    "자전거는 중고 시세의 80% 가격으로 살 수 있어요.", "세탁기 청소는 5,000엔입니다.",
  ],
  "M2-good": [
    "싱글침대 렌탈은 16,000엔이에요.", "세미더블 침대는 26,000엔입니다.", "청소 작업은 95,000엔이에요.", "전기포트는 1,500엔 추가예요.",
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
    "기본 설치 작업은 97,000엔이에요.", "설치 작업은 97,000엔이고 탈거는 96,000엔이에요.", "코타츠 렌탈은 14,000엔이에요.", "겨울 상품 코타츠는 14,000엔이에요.",
    "코타츠는 14,000엔이고 전기카펫은 15,000엔이에요.", "중고 가전 3종 세트는 98,000엔이에요.", "중고 가전 3종 세트 판매는 98,000엔이에요.", "세탁기 냉장고 전자렌지 세트는 98,000엔입니다.",
    "냉장고 바닥보호시트는 1,000엔이에요.", "급수호스 추가는 1,000엔이에요.", "제휴부동산 고객의 바닥보호카펫 6조는 12,000엔이에요.", "싱글 사이즈 침대는 16,000엔이에요.", "와이파이 공유기는 5,000엔이에요.",
  ],
  // 재검수 2 의 33 예 (+「가전렌탈은 45,000엔」)
  "R2-bad": [
    "설치 작업은 96,000엔이에요.", "외부 설치는 96,000엔이에요.", "가전렌탈 1년은 5,000엔이에요.", "가전렌탈 1년 제휴부동산은 5,000엔이에요.",
    "전기담요 싱글은 6,000엔이에요.", "120사이즈 의자는 1,000엔이에요.", "책상 120사이즈 방석 포함 10,000엔이에요.",
    "가전렌탈은 67,500엔이에요.", "가전렌탈은 45,000엔이에요.", "가전렌탈 한 해는 67,500엔이에요.", "가전렌탈 일 년은 67,500엔이에요.", "가전렌탈 첫해는 67,500엔이에요.",
    "가전렌탈 1 년은 67,500엔이에요.", "가전렌탈 두 해는 45,000엔이에요.", "침대 밑 서랍 한 개는 12,000엔이에요.", "바닥보호카펫 여섯 조는 24,000엔이에요.",
    "자전거 이십인치는 18,000엔이에요.", "자전거 20inch는 18,000엔이에요.", '자전거 20"는 18,000엔이에요.', "바닥보호카펫 6畳는 24,000엔이에요.",
    "세탁기 6kg 용량 업은 1,000엔이에요.", "냉장고 170L 업은 1,000엔이에요.",
    "설치 작업은 9만7천엔이에요.", "탈거 작업은 97.000엔이에요.", "탈거 작업은 97000 円이에요.", "탈거 작업은 97,000엔(세금 별도)이에요.",
    "탈거 작업 97,000", "탈거 작업은 JPY 97,000이에요.", "탈거 작업은 97,000엔 정도예요.",
    "97,000엔은 탈거 작업 요금이에요.", "26,000엔이면 싱글침대를 빌려요.", "세미더블침대 말고 싱글침대는 26,000엔이에요.", "싱글 세미더블 침대 26,000엔이에요.",
    "블라인드 커튼은 5,000엔이에요.",
  ],
  // 재검수 2 의 바른 답 10 예
  "R2-good": [
    "탈거 작업은 9만6천 엔이에요.", "탈거 작업만 하면 96,000엔이에요.", "방석은 1,000엔 추가예요.", "전기담요 세미더블은 6,000엔이에요.", "전기담요 싱글은 5,000엔이에요.",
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
          expect(ALL_ENTRIES.some((e) => e.includes(head) && e.includes(fmt(token))), l).toBe(true);
        }
      } else {
        expect(m!.lines, `${t} / ${token}`).toEqual([]);
      }
    }
  });

  it("FAQ 의 같은 금액의 줄은 품목 이름과 함께 (손으로 적은 기대값)", () => {
    const linesOf = (t: string) => amountMentions(t, FAQ).flatMap((m) => m.lines);
    // 5,000엔: 제휴 지원·추가가전 무선공유기·커튼·토퍼·전기담요 싱글 (가이드 5장의 다른 서비스 줄에는 금액이 없다)
    const five = linesOf("그건 5,000엔이에요.");
    for (const k of ["제휴 지원 5,000엔", "무선공유기 5,000엔", "커튼 5,000엔", "토퍼 5,000엔", "전기담요 싱글 5,000엔"]) expect(five.some((l) => l.includes(k)), k).toBe(true);
    expect(five.every((l) => !l.includes("15,000") && !l.includes("에어컨"))).toBe(true);
    // 67,500엔: 가전렌탈 2년 한 줄
    expect(linesOf("가전렌탈 한 해는 67,500엔이에요.")).toEqual(["가전렌탈 2년의 — 비제휴부동산 이용 고객 67,500엔"]);
    // 45,000엔: 가격 안내(세금 별도)·가전렌탈 1년·연장의 예 (대표 12/02)
    expect(linesOf("가전렌탈 두 해는 45,000엔이에요.")).toEqual(["가격 안내: 가전렌탈 1년 기본렌탈의 — 세금 별도 금액은 비제휴 45,000엔", "가전렌탈 1년의 — 비제휴부동산 이용 고객 45,000엔", "가전렌탈·가구렌탈(1년)의 연장은 처음 1년 렌탈 요금을 — 입니다. 연장 요금의 안내 기준 금액은 예를 들어 가전렌탈 기본 1년 45,000엔"]);
    // 1,000엔: 부자재·방석
    const one = linesOf("120사이즈 의자는 1,000엔이에요.");
    // fix/ai-items: 가구렌탈 목록의 줄(값의 표에서 만든 것)의 방석도 늘어선다
    expect(one).toEqual(["냉장고 바닥보호시트, 세탁기 추가 급수호스(기본 1m 제공), 배수 엘보의 — 각각 1,000엔", "가구렌탈 목록: 가구렌탈(1년, 1개·1세트)의 — 전용 의자 방석 1,000엔", "책상 렌탈(1년)의 — 방석 1,000엔"]);
    // 재검수 3 R3-M1: 3자리 이상의 수는 크기라도 경고 (놓치지 않는 쪽)
    expect(amountMentions("120사이즈 의자는 1,000엔이에요.", FAQ).map((m) => m.amount)).toEqual(["120", "1,000엔"]);
    expect(one.some((l) => l.includes("배수 엘보의"))).toBe(true);
    // 단위 없는 15,000 → FAQ 의 15,000엔 줄들 (전기카펫·자전거)
    const bare = linesOf("그건 15,000");
    expect(bare).toEqual([
      "겨울 상품 렌탈(1년)의 — 전기카펫+러그 15,000엔",
      "자전거 렌탈(1년)의 — 26인치 15,000엔",
      // fix/cafe-service: 자전거 구매 = 1년 렌탈 가격 (대표 12/02)
      "자전거 구매: 렌탈하신 자전거를 렌탈이 끝난 뒤 사고 싶으시면 1년 렌탈 가격으로 사실 수 있으며, 그 — 26인치 15,000엔",
    ]);
  });

  it("FAQ 에 없는 금액은 줄 없이 (= FAQ 에 없는 금액), 글자로 쓴 수도 경고", () => {
    expect(amountMentions("탈거 작업은 97.000엔이에요.", FAQ)).toEqual([{ token: "97엔", amount: "97.000엔", lines: [] }]);
    expect(amountMentions("스마트TV는 99,000엔이에요.", FAQ)).toEqual([{ token: "99000엔", amount: "99,000엔", lines: [] }]);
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
    answer = "그건 5,000엔이에요.";
    const r = await draftForAdmin("owner", "얼마예요?", d);
    const w = ((r.ok && r.warnings) || []).find((x) => x.startsWith("금액 「5,000엔」"));
    expect(w).toMatch(/FAQ 에서 같은 금액이 있는 줄은 .*무선공유기 5,000엔.*확인해 주세요/);
    answer = "스마트TV는 99,000엔이에요.";
    const r2 = await draftForAdmin("owner", "얼마예요?", d);
    expect((r2.ok && r2.warnings) || []).toContain("금액 「99,000엔」: FAQ 에 없는 금액입니다. 보내기 전에 확인해 주세요.");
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
    // fix/ai-items: 목록의 두 줄도 포함한 모든 줄 (고르기 요청에 실리는 번호 그대로)
    for (let i = 1; i <= ALL_ENTRIES.length; i++) {
      pick = String(i);
      // 「얼마예요?」 는 품목 없는 가격 물음이라 AI 를 거치지 않는다 (tests/faq-price-guide.test.ts). 여기서는 고르기의 길을 본다
      const r = await selectFaqReply("궁금한 게 있어요", { llm: { baseUrl: f.baseUrl, model: "m", apiKey: null, timeoutMs: 2000 }, faq: () => FAQ });
      expect(r, String(i)).toEqual({ kind: "answer", text: ALL_ENTRIES[i - 1] });
      expect(r.kind === "answer" && r.text).not.toBe(HANDOFF_TEXT);
    }
  });
});

/** 재검수 3 R3-M1: 경고가 하나도 나지 않던 4 예 + 수를 나타내는 말 */
const R3_BAD = [
  "가전렌탈 1년은 45000 세트 가격이에요.",
  "총 98000 종 세트 가격이에요.",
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
      expect(ms[0].lines).toEqual(["가격 안내: 가전렌탈 1년 기본렌탈의 — 세금 별도 금액은 비제휴 45,000엔", "가전렌탈 1년의 — 비제휴부동산 이용 고객 45,000엔", "가전렌탈·가구렌탈(1년)의 연장은 처음 1년 렌탈 요금을 — 입니다. 연장 요금의 안내 기준 금액은 예를 들어 가전렌탈 기본 1년 45,000엔"]);
    }
  });
  it("「금액(1년 40,000엔, …)은」 줄: 줄의 머리를 깎아 품목으로 내지 않는다", () => {
    const l = linesOf("40,000엔이에요.");
    expect(l).toContain("제휴부동산 이용 고객의 40,000엔");
    expect(l).toContain("가격 안내: 가전렌탈 1년 기본렌탈의 — 제휴 40,000엔");
    expect(l.every((x) => !x.includes("— 부동산"))).toBe(true);
  });
  it("10% 의 줄: 닫히지 않은 괄호를 내지 않는다", () => {
    const l = linesOf("세금은 10%예요.");
    expect(l.filter((x) => x.endsWith("세금 별도 금액에 세금 10%"))).toHaveLength(3); // 세금 포함 금액이 있는 3 줄
    expect(l).toHaveLength(5); // 세금 3 + 연장의 줄 (1개월 연장 10%, 대표 12/02) + 연체료의 줄 (연체 1개월마다 10%, fix/cafe-service)
    expect(l.filter((x) => x.startsWith("가전렌탈·가구렌탈(1년)의 연장은"))).toHaveLength(1);
    expect(l.filter((x) => x.startsWith("가전렌탈·가구렌탈·자전거 렌탈의 연체료는"))).toHaveLength(1);
    for (const x of l) expect((x.match(/\(/g) ?? []).length, x).toBe((x.match(/\)/g) ?? []).length);
  });
  it("「전기담요 싱글 5,000엔·세미더블 6,000엔」: 6,000엔 에도 전기담요 를 붙인다, 토씨는 뗀다", () => {
    expect(linesOf("6,000엔이에요.")).toContain("침구 렌탈의 — 전기담요 세미더블 6,000엔");
    expect(linesOf("5,000엔이에요.")).toContain("추가가전의 — 무선공유기 5,000엔");
  });
});
