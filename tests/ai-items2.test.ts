import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { TAX_NOTE } from "../src/lib/ai/combo";
import { faqEntries, SELECT_MARKER, type FaqPick } from "../src/lib/ai/faq-select";
import { readItemsAsk } from "../src/lib/ai/items";
import { FAQ_GEN_MARKER, kakaoReply, type KakaoStep } from "../src/lib/ai/kakao-reply";
import { APPLY_URL_FALLBACK, fillFaq, numberTokens } from "../src/lib/ai/knowledge";
import { HANDOFF_TEXT, MAX_ANSWER_CHARS } from "../src/lib/ai/policy";
import { aiRuntime } from "../src/lib/ai/runtime";
import { DEFAULT_PRICES } from "../src/lib/estimate";
import { isJudge, startFakeLlm, type FakeRequest } from "./fake-llm";

/**
 * fix/ai-items2 (대표 12/02): 「가구랑 가전 같이 하면?」 처럼 가구와 가전을 함께 묻는 물음에, 값의 폭만이 아니라 가구의 품목마다의 값도.
 * FAQ 는 저장소의 content/ai/faq-ko.md. AI 는 127.0.0.1 의 가짜 서버. 값을 바꾸는 시험은 가짜 값 (본번 DB 를 읽지 않는다).
 */
const ROOT = path.resolve(import.meta.dirname, "..");
const RAW = readFileSync(path.join(ROOT, "content/ai/faq-ko.md"), "utf8");
const APPLY = "https://cleancare.package-lab.com/apply";
const FAQ = fillFaq(RAW, APPLY);
const RANGE = "2,000엔부터 26,000엔까지";
const LINE = faqEntries(FAQ).find((e) => e.startsWith("가구·생활상품 렌탈은"))!;
const moneyOf = (t: string) => numberTokens(t).filter((x) => x.endsWith("엔"));

describe("readItemsAsk: 가구와 가전을 함께 묻는 물음 (together)", () => {
  it.each([
    "가구랑 가전 같이 하면?",
    "가전이랑 가구 같이 빌리면 얼마예요?",
    "가구하고 가전 함께 신청할 수 있어요?",
    "가구랑 가전 세트로 하면 얼마?",
    "가전렌탈이랑 가구렌탈 같이 하면 가격이 어떻게 돼요?",
    "혹시 가구와 가전 둘다 빌리려면요?",
  ])("%s → 대표의 줄(가전과 함께일 때만·폭·용량) + 품목마다의 값 + 신청서 링크", (q) => {
    const a = readItemsAsk(q, FAQ, APPLY)!;
    expect(a.kind).toBe("together");
    const t = a.text;
    // 1) 대표의 문장 그대로 (세금의 한마디만 끝으로 옮김)
    expect(t.startsWith(LINE.slice(0, -TAX_NOTE.length).trim())).toBe(true);
    expect(t).toContain(RANGE);
    expect(t).toContain("세탁기·냉장고 용량이 더 크게 가며");
    // 2) 품목마다의 값 (폭만으로 끝나지 않는다)
    const items = t.split("\n").filter((l) => l.startsWith("· "));
    expect(items.length).toBeGreaterThanOrEqual(8);
    expect(items.length).toBeLessThanOrEqual(10);
    for (const k of ["(싱글) 16,000엔", "(세미더블) 26,000엔", "(100 사이즈) 8,000엔", "(120 사이즈) 10,000엔", "침대 밑 수납함 2,000엔", "커텐 5,000엔"]) expect(items.some((l) => l.includes(k)), k).toBe(true);
    // 3) 13 품목 중 일부 → 전체 목록은 신청서
    expect(t).toContain(`전체 목록은 신청서에서 확인하실 수 있습니다. 신청서는 ${APPLY} 에서 적어 주세요.`);
    // 4) 세금 별도·상담 확정은 끝에 한 번, "가전렌탈과 함께" 는 되풀이하지 않는다
    expect(t.endsWith(TAX_NOTE)).toBe(true);
    expect(t.split(TAX_NOTE)).toHaveLength(2);
    expect(t.match(/가전렌탈과 함께 신청/g)).toHaveLength(1);
    // 5) 카카오에서 읽을 수 있는 길이
    expect(t.length).toBeLessThanOrEqual(700);
    expect(t.length).toBeLessThan(MAX_ANSWER_CHARS);
    // 6) 금액은 모두 대표의 표의 가구 값 (+ 폭)
    const allowed = new Set(["2000엔", "26000엔", ...Object.values(DEFAULT_PRICES.addons).filter((v): v is number => v !== null).map((v) => `${v}엔`)]);
    for (const m of moneyOf(t)) expect(allowed.has(m), m).toBe(true);
  });

  it.each([
    ["가구만 빌릴 수 있나요?", "가구만 (지금의 길)"],
    ["가구랑 가전 같이 하면 용량은요?", "용량의 물음 (용량의 줄)"],
    ["가구랑 가전 2년 같이 하면 얼마예요?", "2년 (정해지지 않음)"],
    ["가구랑 가전 같이 하면 할인돼요?", "할인 (대표가 답한다)"],
    ["가전렌탈이랑 침대 밑 수납함 같이 하면?", "품목의 이름 (combo·품목의 길)"],
    ["가구", "물음이 아님"],
    ["가전 렌탈 얼마예요?", "가전만"],
  ])("함께의 길이 아님: %s (%s)", (q) => {
    expect(readItemsAsk(q, FAQ, APPLY)?.kind).not.toBe("together");
  });

  it("공개 주소가 없으면 링크 대신 「신청서 링크는 카카오톡 채팅으로 보내 드립니다」", () => {
    const t = readItemsAsk("가구랑 가전 같이 하면?", fillFaq(RAW, null), null)!.text;
    expect(t).toContain(`전체 목록은 신청서에서 확인하실 수 있습니다. ${APPLY_URL_FALLBACK}`);
  });

  it("FAQ 에 「가구·생활상품 렌탈은」 줄이 없으면 답하지 않는다 (지금의 길로)", () => {
    const faq = fillFaq(RAW.split("\n").filter((l) => !l.startsWith("- 가구·생활상품 렌탈은")).join("\n"), APPLY);
    expect(readItemsAsk("가구랑 가전 같이 하면?", faq, APPLY)).toBeNull();
  });

  it("값은 가격 설정에서: /admin/prices 의 값을 바꾸면 (가짜 값) 폭과 품목의 값이 함께 바뀐다", () => {
    const p = structuredClone(DEFAULT_PRICES);
    p.addons.bed_semidouble = 28000;
    p.addons.underbed_storage = 2500;
    const faq = fillFaq(RAW, APPLY, p);
    const t = readItemsAsk("가구랑 가전 같이 하면?", faq, APPLY, p)!.text;
    expect(t).toContain("2,500엔부터 28,000엔까지");
    expect(t).toContain("(세미더블) 28,000엔");
    expect(t).toContain("침대 밑 수납함 2,500엔");
    expect(t).not.toContain("26,000");
  });
});

// ───────── kakaoReply (가짜 AI) ─────────
const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});
const sysOf = (q: FakeRequest) => String(q.body?.messages?.[0]?.content ?? "");

describe("kakaoReply (가짜 AI)", () => {
  async function run(q: string, llmOn = true) {
    const f = await startFakeLlm((r) => (sysOf(r).startsWith(SELECT_MARKER) ? { content: "1" } : sysOf(r).startsWith(FAQ_GEN_MARKER) ? { content: "가구는 대략 2천엔에서 2만6천엔이고 같이 하면 할인돼요." } : isJudge(r) ? { content: "아니요" } : { content: HANDOFF_TEXT }));
    closers.push(f.close);
    const steps: KakaoStep[] = [];
    let pick: FaqPick | undefined;
    const reply = aiRuntime({ PUBLIC_BASE_URL: "https://cleancare.package-lab.com" }, ROOT).reply;
    const r = await kakaoReply(q, { ...reply, llm: llmOn ? { baseUrl: f.baseUrl, model: "m", apiKey: null, timeoutMs: 2000 } : null }, { onStep: (s) => steps.push(s), onPick: (p) => (pick = p) });
    return { r, steps, pick, f };
  }

  it("「가구랑 가전 같이 하면?」 → AI 를 부르지 않고 폭 + 품목마다의 값 (ai=items)", async () => {
    const { r, steps, pick, f } = await run("가구랑 가전 같이 하면?");
    expect(r).toEqual({ kind: "answer", text: readItemsAsk("가구랑 가전 같이 하면?", FAQ, APPLY)!.text });
    expect(steps).toEqual(["faq"]);
    expect(pick).toEqual({ shape: "items" });
    expect(f.requests).toHaveLength(0);
    expect((r as { text: string }).text).not.toContain("할인");
  });

  it("AI 가 꺼져 있어도 답한다", async () => {
    const { r } = await run("가전이랑 가구 같이 빌리면 얼마예요?", false);
    expect((r as { text: string }).text).toContain("(싱글) 16,000엔");
  });

  it("「가구만 빌릴 수 있나요?」 는 지금처럼 고르기의 길 (AI 를 부른다)", async () => {
    const { steps, f } = await run("가구만 빌릴 수 있나요?");
    expect(steps[0]).toBe("faq");
    expect(f.requests.length).toBeGreaterThan(0);
  });
});
