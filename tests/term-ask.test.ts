import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readCombo, TAX_NOTE } from "../src/lib/ai/combo";
import { faqEntries, SELECT_MARKER, type FaqPick } from "../src/lib/ai/faq-select";
import { extensionText, hasTermRule, isTermPriceAsk, readItemsAsk, termText } from "../src/lib/ai/items";
import { FAQ_GEN_MARKER, kakaoReply, type KakaoStep } from "../src/lib/ai/kakao-reply";
import { fillFaq } from "../src/lib/ai/knowledge";
import { HANDOFF_TEXT } from "../src/lib/ai/policy";
import { aiRuntime } from "../src/lib/ai/runtime";
import { DEFAULT_PRICES } from "../src/lib/estimate";
import { isJudge, startFakeLlm, type FakeRequest } from "./fake-llm";

/**
 * 대표 12/02 (2년 = 1년 × 1.5, 150%): 품목을 말하지 않은 2년의 값의 물음은 AI 에게 맡기지 않고 정해진 글.
 * AI 가 답하는 길이어도 답에 「1.5배」(또는 150%) 와 금액이 없으면 정해진 글로 (cause TERM_RULE).
 * FAQ 는 저장소의 content/ai/faq-ko.md, AI 는 127.0.0.1 의 가짜 서버, 바꾼 값은 가짜 값.
 */
const ROOT = path.resolve(import.meta.dirname, "..");
const RAW = readFileSync(path.join(ROOT, "content/ai/faq-ko.md"), "utf8");
const APPLY = "https://cleancare.package-lab.com/apply";
const FAQ = fillFaq(RAW, APPLY);

/** 정해진 2년의 글 (처음 값. 기대값은 대표의 표에서 손으로) */
const FIXED = [
  "가전렌탈 2년 기본 요금의 안내 기준 금액은 비제휴 67,500엔, 제휴 60,000엔, 제휴+후기 57,000엔입니다. 기본 가전렌탈·용량 업·바닥 보호 시트·자전거·추가렌탈·가구렌탈의 2년 금액은 1년 금액의 1.5배입니다.",
  "예: 침대 프레임+매트리스+커버 (싱글) 1년 16,000엔 → 2년 24,000엔, TV (32인치) 1년 17,000엔 → 2년 25,500엔.",
  "에어컨처럼 금액이 상담인 품목은 2년도 상담으로 안내드립니다.",
  `품목마다의 2년 금액은 신청서에서 렌탈 기간을 2년으로 고르시면 보실 수 있습니다. 신청서는 ${APPLY} 에서 적어 주세요.`,
  TAX_NOTE,
].join("\n");

describe("정해진 2년의 글 (readItemsAsk kind=term)", () => {
  it("글 그대로 (처음 값)", () => {
    expect(termText(DEFAULT_PRICES, APPLY)).toBe(FIXED);
  });

  it.each(["2년이면 가구 더 비싸요?", "2년은 얼마예요?", "2년 렌탈하면 얼마예요?", "2년이랑 1년 차이가 얼마예요?", "가전렌탈 2년 얼마예요?", "침대 2년 렌탈하면 얼마예요?", "혹시 2년으로 하면 가격이 어떻게 돼요?", "이년 렌탈 요금 알려주세요"])(
    "%s → 정해진 글 (1.5배·금액·에어컨 상담·신청서·세금)",
    (q) => {
      expect(isTermPriceAsk(q)).toBe(true);
      expect(readItemsAsk(q, FAQ, APPLY)).toEqual({ kind: "term", text: FIXED });
    },
  );

  it.each([
    ["2년 렌탈 가능해요?", null],
    ["2년 연장하면 얼마예요?", null], // 연장의 글은 readExtensionAsk (kakaoReply 가 먼저 본다)
    ["2년 렌탈 중도 해약하면요?", null],
    ["노트북 2년 빌리면 얼마?", "not_listed"],
    ["가구 2년은 얼마예요?", "list"],
    ["TV 2년 렌탈하면 얼마?", "one"],
    ["1년 렌탈은 얼마예요?", null],
  ])("정해진 2년의 글이 아님: %s → %s", (q, kind) => {
    expect(readItemsAsk(q, FAQ, APPLY)?.kind ?? null).toBe(kind);
  });

  it("값은 가격 설정의 1년 값 × 1.5 (가짜 값: 싱글 17,000·1년 비제휴 50,000·제휴+후기 40,000 → 25,500·75,000·60,000)", () => {
    const p = structuredClone(DEFAULT_PRICES);
    p.addons.bed_single = 17000;
    p.terms["1y"].base.non_affiliate = 50000;
    p.terms["1y"].base.affiliate_review = 40000;
    const t = readItemsAsk("2년은 얼마예요?", fillFaq(RAW, APPLY, p), APPLY, p)!.text;
    expect(t).toContain("비제휴 75,000엔, 제휴 60,000엔, 제휴+후기 60,000엔입니다.");
    expect(t).toContain("(싱글) 1년 17,000엔 → 2년 25,500엔");
  });

  it("hasTermRule: 1.5배(150%)의 한마디와 엔 금액이 둘 다 있어야. 예전의 「2배」 는 아님", () => {
    expect(hasTermRule(FIXED)).toBe(true);
    expect(hasTermRule("2년은 1년 금액의 1.5배입니다.")).toBe(false);
    expect(hasTermRule("2년은 24,000엔입니다.")).toBe(false);
    expect(hasTermRule("2년은 1년의 150%로 24,000엔입니다.")).toBe(true);
    expect(hasTermRule("2년은 1년 금액의 2배로 32,000엔입니다.")).toBe(false);
  });
});

// ───────── kakaoReply (가짜 AI) ─────────
const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});
const sysOf = (q: FakeRequest) => String(q.body?.messages?.[0]?.content ?? "");
const entryNo = (head: string) => String(faqEntries(FAQ).findIndex((e) => e.startsWith(head)) + 1);

async function run(q: string, pick: string, gen: string) {
  const f = await startFakeLlm((r) => (sysOf(r).startsWith(SELECT_MARKER) ? { content: pick } : sysOf(r).startsWith(FAQ_GEN_MARKER) ? { content: gen } : isJudge(r) ? { content: "아니요" } : { content: HANDOFF_TEXT }));
  closers.push(f.close);
  const steps: KakaoStep[] = [];
  const causes: string[] = [];
  let shape: FaqPick["shape"] | undefined;
  const reply = aiRuntime({ PUBLIC_BASE_URL: "https://cleancare.package-lab.com" }, ROOT).reply;
  const r = await kakaoReply(q, { ...reply, llm: { baseUrl: f.baseUrl, model: "m", apiKey: null, timeoutMs: 2000 } }, { onStep: (s) => steps.push(s), onCause: (c) => causes.push(c), onPick: (p) => (shape = p.shape) });
  return { r, steps, causes, shape, f };
}

describe("kakaoReply: 2년의 값의 물음", () => {
  it("「2년이면 가구 더 비싸요?」 → AI 를 부르지 않고 정해진 글 (12/02 의 3090 은 비율이 빠졌다)", async () => {
    const { r, f, shape } = await run("2년이면 가구 더 비싸요?", "1", "네, 2년 렌탈 요금은 1년 금액의 1.5배입니다.");
    expect(r).toEqual({ kind: "answer", text: FIXED });
    expect(shape).toBe("items");
    expect(f.requests).toHaveLength(0);
  });

  it("AI 의 길 (품목의 이름이 섞인 물음)이어도 답에 1.5배·금액이 없으면 정해진 글 (TERM_RULE)", async () => {
    const tv = faqEntries(FAQ).find((e) => e.startsWith("TV 렌탈의"))!;
    const { r, causes, steps } = await run("스마트TV 2년 렌탈하면 얼마예요?", entryNo("TV 렌탈의"), tv);
    expect(r).toEqual({ kind: "answer", text: FIXED });
    expect(causes.at(-1)).toBe("TERM_RULE");
    expect(steps.at(-1)).toBe("faq_fallback");
  });

  it("AI 의 답에 1.5배의 한마디와 금액이 있으면 그 답 그대로", async () => {
    const line = faqEntries(FAQ).find((e) => e.startsWith("가구 렌탈 안내:"))!;
    expect(hasTermRule(line)).toBe(true);
    const { r, causes } = await run("스마트TV 2년 렌탈하면 얼마예요?", entryNo("가구 렌탈 안내:"), line);
    expect(r).toEqual({ kind: "answer", text: line });
    expect(causes).not.toContain("TERM_RULE");
  });

  it("2년의 값이 아닌 물음 (「2년 연장하면 얼마예요?」) → 2년 뒤 연장의 정해진 글 (AI 없음, TERM_RULE 아님. 대표 12/02)", async () => {
    const { r, causes, f } = await run("2년 연장하면 얼마예요?", "1", "x");
    expect(r).toEqual({ kind: "answer", text: extensionText(DEFAULT_PRICES, null, { after: "2y" }) });
    expect(causes).not.toContain("TERM_RULE");
    expect(f.requests).toHaveLength(0);
  });

  it("2년의 조합: AI 가 1.5배의 한마디를 빼면 붙인다 (합계는 그대로)", async () => {
    const c = readCombo("TV랑 오븐 2년 빌리면 얼마예요?", FAQ)!;
    const body = "안내 기준 금액(2년)은 TV (32인치) 25,500엔 × 1개 = 25,500엔, 오븐 10,500엔 × 1개 = 10,500엔, 합계 36,000엔입니다.";
    expect(c.text.startsWith(body)).toBe(true);
    const { r } = await run("TV랑 오븐 2년 빌리면 얼마예요?", "1", `${body} ${TAX_NOTE}`);
    const t = (r as { text: string }).text;
    expect(t).toContain("합계 36,000엔");
    expect(t).toContain("2년 렌탈의 추가렌탈·가구렌탈 금액은 1년 금액의 1.5배입니다.");
  });
});
