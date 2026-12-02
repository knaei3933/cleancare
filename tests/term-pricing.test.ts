import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { EXTENSION_RULES, addonPriceForTerm, extensionPrice, percentOfYen, withAddonPrices } from "../src/lib/addons";
import { SELECT_MARKER, type FaqPick } from "../src/lib/ai/faq-select";
import { EXTENSION_TAX_NOTE, askedExtension, extensionConsultText, extensionText, isExtensionAsk, readExtensionAsk, readItemsAsk, termText } from "../src/lib/ai/items";
import { FAQ_GEN_MARKER, kakaoReply } from "../src/lib/ai/kakao-reply";
import { fillFaq } from "../src/lib/ai/knowledge";
import { HANDOFF_TEXT } from "../src/lib/ai/policy";
import { aiRuntime } from "../src/lib/ai/runtime";
import { loadOptions } from "../src/lib/config";
import { DEFAULT_PRICES, draftEstimate, priceFields, termChoicesFor, termNoticeLine, termPrices } from "../src/lib/estimate";
import { isJudge, startFakeLlm, type FakeRequest } from "./fake-llm";
import { savedData } from "./helpers";

/**
 * fix/term-pricing (대표의 결정 2026-12-02, 같은 날 아침의 결정을 바꿈). 1년 값 = 100%:
 * - 처음부터 2년: 150% (1년 × 1.5) — 추가렌탈·가구렌탈 (신청서·견적·관리·/my·챗봇·FAQ)
 * - 1년 뒤 1년 연장: 80% (합계 180%), 6개월 연장: 50%, 1개월씩: 1개월에 10%
 * - 시외 배송료·계단 요금은 처음 한 번만 (연장의 % 에 들어가지 않음)
 * 1엔 미만은 버린다. 기대값은 대표의 표(1년 값)에서 손으로 계산한 것. FAQ 는 저장소의 content/ai/faq-ko.md, AI 는 127.0.0.1 의 가짜 서버.
 */
const opts = loadOptions();
const ROOT = path.resolve(import.meta.dirname, "..");
const RAW = readFileSync(path.join(ROOT, "content/ai/faq-ko.md"), "utf8");
const APPLY = "https://cleancare.package-lab.com/apply";
const FAQ = fillFaq(RAW, APPLY);

describe("값의 계산 (addons.ts)", () => {
  it("1년 = 그대로, 2년 = × 1.5", () => {
    expect(addonPriceForTerm(16000, "1y")).toBe(16000);
    expect(addonPriceForTerm(16000, "2y")).toBe(24000);
    expect(addonPriceForTerm(26000, "2y")).toBe(39000);
    expect(addonPriceForTerm(17000, "2y")).toBe(25500);
    expect(addonPriceForTerm(500, "2y")).toBe(750);
    expect(addonPriceForTerm(1500, "2y")).toBe(2250);
    expect(addonPriceForTerm(null, "2y")).toBeNull();
  });

  it("연장: 1년 80%·6개월 50%·1개월 10% (가전렌탈 1년 비제휴 45,000엔 → 36,000·22,500·4,500)", () => {
    expect(EXTENSION_RULES.map((r) => [r.id, r.percent])).toEqual([["1y", 80], ["6m", 50], ["1m", 10]]);
    expect(extensionPrice(45000, "1y")).toBe(36000);
    expect(extensionPrice(45000, "6m")).toBe(22500);
    expect(extensionPrice(45000, "1m")).toBe(4500);
    expect(extensionPrice(16000, "1y")).toBe(12800);
    expect(extensionPrice(16000, "6m")).toBe(8000);
    expect(extensionPrice(16000, "1m")).toBe(1600);
    expect(extensionPrice(500, "1m")).toBe(50);
    expect(extensionPrice(null, "1y")).toBeNull();
    // 1년 + 1년 연장 = 180%, 처음부터 2년 = 150%
    expect(45000 + extensionPrice(45000, "1y")!).toBe(81000);
    expect(addonPriceForTerm(45000, "2y")).toBe(67500);
  });

  it("1엔 미만은 버린다 (정수의 % 로 계산: 소수의 오차 없음)", () => {
    expect(percentOfYen(1001, 150)).toBe(1501);
    expect(percentOfYen(1005, 10)).toBe(100);
    expect(percentOfYen(1001, 50)).toBe(500);
    expect(percentOfYen(1001, 80)).toBe(800);
    // 소수로 곱하면 틀리는 값 (0.1 × 3 등)도 정수로
    expect(percentOfYen(3, 10)).toBe(0);
    expect(percentOfYen(70, 10)).toBe(7);
  });

  it("지금의 값 (대표의 표)에서는 2년·연장의 값에 1엔 미만이 나오지 않는다", () => {
    const vals = [...Object.values(DEFAULT_PRICES.addons), ...Object.values(DEFAULT_PRICES.terms["1y"].base)].filter((v): v is number => v !== null);
    for (const v of vals) {
      for (const pct of [150, 80, 50, 10]) expect(Number.isInteger((v * pct) / 100), `${v} × ${pct}%`).toBe(true);
    }
  });
});

describe("신청서·관리·견적 (× 1.5)", () => {
  it("신청서의 값: 2년은 1년 × 1.5 (에어컨은 상담)", () => {
    const o = withAddonPrices(opts, DEFAULT_PRICES.addons);
    const item = (id: string) => o.addonGroups.flatMap((g) => g.items).find((x) => x.id === id)!;
    expect(item("bed_semidouble").priceByTerm).toEqual({ "1y": 26000, "2y": 39000 });
    expect(item("kettle").priceByTerm).toEqual({ "1y": 1500, "2y": 2250 });
    expect(item("aircon").priceByTerm).toEqual({ "1y": null, "2y": null });
  });

  it("관리의 값 화면의 칸 이름", () => {
    expect(priceFields(opts).filter((f) => f.key.startsWith("addon.")).every((f) => f.group.endsWith("(1년 값. 2년은 × 1.5)"))).toBe(true);
  });

  it("견적 초안: 1년·2년 (기본 가전렌탈 2년 67,500 은 설정의 값 그대로)", () => {
    const form = { addons: ["bed_semidouble", "power_strip"], addonQty_power_strip: "3" };
    const pick = (t: string) => draftEstimate(savedData({ ...form, rentalTerm: t, wantsDiscount: "no" }), opts, DEFAULT_PRICES).lines;
    const one = pick("1y");
    const two = pick("2y");
    expect(one.find((l) => l.label.includes("세미더블"))!.amount).toBe(26000);
    expect(two.find((l) => l.label.includes("세미더블"))).toMatchObject({ amount: 39000, label: expect.stringContaining("[2년: 1년 26,000엔 × 1.5]") });
    expect(two.find((l) => l.label.includes("멀티탭"))).toMatchObject({ amount: 2250, label: expect.stringContaining("(1개 750엔)") });
    expect(two[0].amount).toBe(67500);
  });

  it("예전 신청의 알리는 줄: 「1년 가격의 1.5배(150%)」", () => {
    expect(termNoticeLine({}, "2y", true)).toEqual({ label: "안내: 2년 렌탈의 추가 렌탈·렌탈 가구는 1년 가격의 1.5배(150%)로 안내드립니다", amount: 0 });
    expect(termNoticeLine({}, "1y", true)).toBeNull();
  });
});

describe("대표의 답 (12/02): 기본 요금·제휴+후기·용량 업·자전거·바닥 시트도 2년 = 1년 × 1.5, 어디서나 같은 값", () => {
  const two = savedData({ addons: ["bed_single"], rentalTerm: "2y", wantsDiscount: "yes", wantsUpgrade: "yes", bicycle: "yes", floorSheet: "6to10" });
  // fix/partner-agents: 기본 요금의 종류는 고른 부동산의 제휴 표시로. 아래의 draftEstimate 는 이 샘플의 부동산을 제휴로 둔다 (4번째 인자)

  it("2년 값 (처음 값): 제휴+후기 57,000·비제휴 67,500·제휴 60,000·용량 업 10,500·자전거 15,000·바닥 시트 18,000", () => {
    expect(termPrices(DEFAULT_PRICES, "2y")).toEqual({ base: { non_affiliate: 67500, affiliate: 60000, affiliate_review: 57000 }, upgradeWasher: 10500, upgradeFridge: 10500 });
    const lines = draftEstimate(two, opts, DEFAULT_PRICES, [two.realEstateAgency]).lines;
    expect(lines[0]).toMatchObject({ amount: 57000 });
    expect(lines[0].check).toBeUndefined();
    expect(lines.filter((l) => l.label.startsWith("용량 업")).map((l) => [l.amount, !!l.check])).toEqual([[10500, false], [10500, false]]);
    expect(lines.find((l) => l.label.startsWith("자전거"))).toMatchObject({ amount: 15000, label: "자전거 렌탈 [2년: 1년 10,000엔 × 1.5]" });
    expect(lines.find((l) => l.label.startsWith("바닥 보호 시트"))).toMatchObject({ amount: 18000, label: expect.stringContaining("[2년: 1년 12,000엔 × 1.5]") });
    // 1년은 그대로
    const one = draftEstimate({ ...two, rentalTerm: "1y" }, opts, DEFAULT_PRICES, [two.realEstateAgency]).lines;
    expect([one[0].amount, one.find((l) => l.label.startsWith("자전거"))!.amount, one.find((l) => l.label.startsWith("바닥"))!.amount]).toEqual([38000, 10000, 12000]);
  });

  it("관리의 값 화면에 2년의 칸은 없고, 견적 고치기의 2년 요금은 계산한 값", () => {
    expect(priceFields(opts).filter((f) => f.key.startsWith("term.")).map((f) => f.key.split(".")[1])).toEqual(Array(5).fill("1y"));
    expect(termChoicesFor("2y", opts, DEFAULT_PRICES).choices[0].prices).toEqual(termPrices(DEFAULT_PRICES, "2y"));
  });

  it("1년 값을 바꾸면 (가짜 값) 신청서·견적·관리·챗봇·FAQ 의 2년 값이 같이 바뀐다", () => {
    const p = structuredClone(DEFAULT_PRICES);
    p.terms["1y"].base.affiliate_review = 40000;
    p.terms["1y"].upgradeWasher = 8000;
    p.bicycle = 11000;
    p.floorSheet = 13000;
    p.addons.bed_single = 17000;
    const lines = draftEstimate(two, opts, p, [two.realEstateAgency]).lines;
    const draft = {
      base: lines[0].amount,
      washer: lines.find((l) => l.label.startsWith("용량 업 (유료): 세탁기"))!.amount,
      bike: lines.find((l) => l.label.startsWith("자전거"))!.amount,
      sheet: lines.find((l) => l.label.startsWith("바닥"))!.amount,
      bed: lines.find((l) => l.label.includes("(싱글)"))!.amount,
    };
    expect(draft).toEqual({ base: 60000, washer: 12000, bike: 16500, sheet: 19500, bed: 25500 });
    // 신청서·/my (같은 값을 붙인다)
    const form = withAddonPrices(opts, p.addons).addonGroups.flatMap((g) => g.items).find((x) => x.id === "bed_single")!;
    expect(form.priceByTerm!["2y"]).toBe(draft.bed);
    // 관리의 견적 고치기
    expect(termChoicesFor("2y", opts, p).choices[0].prices.base.affiliate_review).toBe(draft.base);
    // 챗봇
    expect(termText(p, APPLY)).toContain("제휴+후기 60,000엔");
    expect(termText(p, APPLY)).toContain("(싱글) 1년 17,000엔 → 2년 25,500엔");
    // FAQ
    const faq = fillFaq(RAW, APPLY, p);
    expect(faq).toContain("후기 조건을 적용받으면 60,000엔(세금 포함 66,000엔)");
    expect(faq).toContain("2년 렌탈의 용량 업은 1년 금액의 1.5배로 세탁기 6~7kg 12,000엔");
  });
});

describe("챗봇: 2년의 글", () => {
  it("정해진 2년의 글에 「1.5배」 와 계산한 값, 「2배」 는 없다", () => {
    const t = termText(DEFAULT_PRICES, APPLY)!;
    expect(t).toContain("추가렌탈·가구렌탈의 2년 금액은 1년 금액의 1.5배입니다.");
    expect(t).toContain("(싱글) 1년 16,000엔 → 2년 24,000엔");
    expect(t).not.toMatch(/2배|두 배/);
  });

  it("FAQ (채운 뒤) 에 「2배」·「두 배」 가 없다", () => {
    expect(FAQ).not.toMatch(/2배|두 배/);
    expect(RAW).not.toMatch(/2배|두 배/);
  });
});

describe("챗봇: 연장 (readExtensionAsk)", () => {
  const RULE = "연장 요금(1년 렌탈 요금 = 100%): 1년 연장 80%, 6개월 연장 50%, 1개월씩 연장 1개월에 10%.";
  const BASE_EX = "예: 가전렌탈 기본(비제휴) 1년 45,000엔 → 1년 연장 36,000엔, 6개월 연장 22,500엔, 1개월 연장 4,500엔.";
  const BED_EX = "예: 침대 프레임+매트리스+커버 (싱글) 1년 16,000엔 → 1년 연장 12,800엔, 6개월 연장 8,000엔, 1개월 연장 1,600엔.";
  const TWO = "처음부터 2년으로 신청하시면 1년 요금의 1.5배(150%)이며, 1년 연장의 합계는 1년 렌탈 뒤 180%, 2년 렌탈 뒤 230%입니다.";
  const FEES = "시외 배송료·계단 요금은 처음에 한 번만 내시는 것이라 연장 요금에는 들어가지 않습니다.";

  it("글 그대로 (처음 값, 길이를 묻지 않은 물음)", () => {
    expect(extensionText(DEFAULT_PRICES)).toBe(
      [RULE, BASE_EX, BED_EX, TWO, FEES, "연장은 렌탈 종료 1개월 전까지 연락 주세요.", EXTENSION_TAX_NOTE].join("\n"),
    );
  });

  it.each([
    ["1년 쓰고 연장하면?", "1y", "1년 사용하신 뒤 1년 연장하시면 연장 요금은 1년 렌탈 요금의 80%이며, 처음 1년(100%)과 합치면 180%입니다."],
    ["한 달만 연장 돼요?", "1m", "연장은 1개월씩도 하실 수 있으며, 1개월 연장 요금은 1개월에 1년 렌탈 요금의 10%입니다."],
    ["6개월 연장은?", "6m", "6개월 연장 요금은 1년 렌탈 요금의 50%입니다."],
    ["반년만 더 연장하면 얼마예요?", "6m", "6개월 연장 요금은 1년 렌탈 요금의 50%입니다."],
    ["1개월씩 연장 가능해요?", "1m", "연장은 1개월씩도"],
    ["연장하면 얼마예요?", null, RULE],
    ["11개월 쓰고 연장하면 요금은요?", null, RULE],
  ])("%s → %s", (q, kind, head) => {
    expect(isExtensionAsk(q)).toBe(true);
    expect(askedExtension(q)).toBe(kind);
    const a = readExtensionAsk(q, FAQ)!;
    expect(a.kind).toBe("extension");
    expect(a.text.startsWith(head)).toBe(true);
    for (const s of [RULE, BASE_EX, FEES]) expect(a.text).toContain(s);
    expect(a.text.endsWith(EXTENSION_TAX_NOTE)).toBe(true);
    expect(a.text.length).toBeLessThan(1000); // 카카오 1000자
  });

  it.each([
    "에어컨 배관 연장 되나요?", "연장 신청은 언제 해요?", "연장하고 나중에 구매도 돼요?", "연장", "멀티탭 연장선 있어요?", "이사하면 연장 되나요?",
    // REVIEW-term-pricing M1: 날짜·일정의 연장·연장선·할인 (렌탈 기간의 연장이 아님 → 지금의 길)
    "배송일 연장 돼요?", "연장선 얼마예요?", "입주일 연장 가능해요?", "입금 연장 가능해요?", "배송 연장 돼요?", "회수일 연장 돼요?", "비자 연장 가능해요?", "연장 할인 돼요?",
    "결제 연장 가능해요?", "3일 연장 돼요?", "하루만 연장 돼요?",
  ])("연장의 값이 아닌 물음: %s → null", (q) => {
    expect(isExtensionAsk(q)).toBe(false);
    expect(readExtensionAsk(q, FAQ)).toBeNull();
  });

  // 대표의 결정 (12/02 의 답): 2년 렌탈 뒤·자전거의 연장도 같은 % (1년 값의 80%·50%·10%). 2년 뒤 1년 연장의 합계는 150% + 80% = 230%
  it.each([
    ["2년 쓰고 1년 연장하면?", "1y", "2년 사용하신 뒤 1년 연장하시면 연장 요금은 1년 렌탈 요금의 80%이며, 처음 2년(150%)과 합치면 230%입니다."],
    ["24개월 쓰고 6개월 연장은?", "6m", "6개월 연장 요금은 1년 렌탈 요금의 50%입니다."],
    ["2년 렌탈 끝나고 한 달만 연장 돼요?", "1m", "연장은 1개월씩도 하실 수 있으며"],
    ["2년 연장하면 얼마예요?", null, RULE],
  ] as const)("2년 뒤의 연장: %s → 같은 % (합계는 2년 150% 기준)", (q, kind, lead) => {
    const a = readExtensionAsk(q, FAQ)!;
    expect(a).toEqual({ kind: "extension", text: extensionText(DEFAULT_PRICES, kind, { after: "2y" }) });
    expect(a.text.split("\n")[0]).toBe("2년 렌탈 뒤의 연장도 1년 렌탈 요금을 100%로 하여 같은 비율로 계산합니다.");
    expect(a.text).toContain(lead);
    // 1년 뒤의 「처음 1년과 합치면 180%」 를 2년의 물음에 말하지 않는다 (REVIEW M2)
    expect(a.text).not.toContain("처음 1년(100%)과 합치면");
    expect(a.text).not.toContain("상담으로 안내드리며");
  });

  it("자전거의 연장: 같은 % + 자전거(20인치)의 예 (1년 10,000 → 8,000·5,000·1,000)", () => {
    const a = readExtensionAsk("자전거 연장 얼마예요?", FAQ)!;
    expect(a.text.startsWith("자전거 렌탈의 연장도 같은 비율입니다.")).toBe(true);
    expect(a.text).toContain("예: 자전거(20인치) 1년 10,000엔 → 1년 연장 8,000엔, 6개월 연장 5,000엔, 1개월 연장 1,000엔.");
  });

  it("L2: 에어컨(금액이 상담)의 연장은 상담 (율·금액 없음)", () => {
    const a = readExtensionAsk("에어컨 연장하면 얼마예요?", FAQ)!;
    expect(a).toEqual({ kind: "extension", text: extensionConsultText(["에어컨 렌탈"]) });
    expect(a.text).not.toMatch(/\d+%|\d엔/);
  });

  it("연장의 글에 「상담으로 안내」 의 2년·자전거 문장이 없고, 세금은 「세금 별도」 (대표 12/02)", () => {
    const t = extensionText(DEFAULT_PRICES);
    expect(t).not.toMatch(/2년 렌탈과 자전거 렌탈의 연장 조건은 상담/);
    expect(t.endsWith("세금 별도이며 시기·지역·층수·옵션 등 조건에 따라 달라질 수 있어, 최종 금액은 상담으로 확정됩니다.")).toBe(true);
    expect(t).not.toContain("세금 포함 여부는 확인 후");
  });

  it("L1: 「연장」 바로 앞의 길이를 본다 (6개월 쓰고 1년 연장 → 1년, 1년 쓰고 6개월 연장 → 6개월)", () => {
    expect(askedExtension("6개월 쓰고 1년 연장하면?")).toBe("1y");
    expect(askedExtension("1년 쓰고 6개월 연장하면?")).toBe("6m");
    expect(askedExtension("1년 쓰고 한달만 연장 돼요?")).toBe("1m");
    expect(readExtensionAsk("6개월 쓰고 1년 연장하면?", FAQ)!.text.startsWith("1년 사용하신 뒤 1년 연장하시면")).toBe(true);
  });

  it("값은 가격 설정에서 (가짜 값: 1년 비제휴 50,000·싱글 17,000)", () => {
    const p = structuredClone(DEFAULT_PRICES);
    p.terms["1y"].base.non_affiliate = 50000;
    p.addons.bed_single = 17000;
    const faq = fillFaq(RAW, APPLY, p);
    const t = readExtensionAsk("연장하면 얼마예요?", faq, p)!.text;
    expect(t).toContain("가전렌탈 기본(비제휴) 1년 50,000엔 → 1년 연장 40,000엔, 6개월 연장 25,000엔, 1개월 연장 5,000엔.");
    expect(t).toContain("(싱글) 1년 17,000엔 → 1년 연장 13,600엔, 6개월 연장 8,500엔, 1개월 연장 1,700엔.");
    // FAQ 의 연장의 줄도 같은 값 (손으로 적지 않는다)
    expect(faq).toContain("가전렌탈 기본(비제휴) 1년 50,000엔이면 1년 연장 40,000엔, 6개월 연장 25,000엔, 1개월 연장 5,000엔입니다.");
  });

  it("FAQ 의 연장의 줄 (처음 값): 규칙·예·시외 배송료·계단", () => {
    const line = FAQ.split("\n").find((l) => l.startsWith("- 가전렌탈·가구렌탈(1년)의 연장은"))!;
    expect(line).toContain("1년 연장 36,000엔, 6개월 연장 22,500엔, 1개월 연장 4,500엔");
    expect(line).toContain("6개월 연장은 50%, 1개월씩 연장은 1개월에 10%");
    expect(line).toContain(FEES.replace("연장 요금에는", "연장 요금에"));
  });

  it("FAQ 에 연장의 줄이 없으면 답하지 않는다", () => {
    const faq = FAQ.split("\n").filter((l) => !l.startsWith("- 가전렌탈·가구렌탈(1년)의 연장은")).join("\n");
    expect(readExtensionAsk("연장하면 얼마예요?", faq)).toBeNull();
  });

  it("1년 렌탈 뒤의 연장의 한마디는 180%, 2년 렌탈 뒤는 230% (서로 섞이지 않는다)", () => {
    expect(readExtensionAsk("1년 쓰고 연장하면?", FAQ)!.text).toContain("80%이며, 처음 1년(100%)과 합치면 180%");
    expect(readExtensionAsk("2년 쓰고 1년 연장하면?", FAQ)!.text).not.toContain("180%이");
  });

  it("품목 하나·2년의 글과 겹치지 않는다 (readItemsAsk 는 연장을 계산하지 않는다)", () => {
    expect(readItemsAsk("6개월 연장은?", FAQ, APPLY)).toBeNull();
    expect(readItemsAsk("2년 연장하면 얼마예요?", FAQ, APPLY)).toBeNull();
  });
});

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});
const sysOf = (q: FakeRequest) => String(q.body?.messages?.[0]?.content ?? "");

describe("kakaoReply: 연장의 물음 (가짜 AI)", () => {
  it.each(["배송일 연장 돼요?", "입주일 연장 가능해요?", "입금 연장 가능해요?", "연장선 얼마예요?"])("「%s」 → 연장의 정해진 글이 아니라 지금의 길 (AI 를 부른다)", async (q) => {
    const { r, f, shape } = await run(q);
    expect(shape).not.toBe("items");
    expect(f.requests.length).toBeGreaterThan(0);
    if (r.kind === "answer") expect(r.text).not.toContain("1년 연장 80%");
  });

  it("「2년 쓰고 1년 연장하면?」 → 2년 뒤 연장의 글 (80%, 합계 230%. AI 없음)", async () => {
    const { r, f } = await run("2년 쓰고 1년 연장하면?");
    expect(r).toEqual({ kind: "answer", text: extensionText(DEFAULT_PRICES, "1y", { after: "2y" }) });
    expect(f.requests).toHaveLength(0);
  });

  async function run(q: string) {
    const f = await startFakeLlm((r) => (sysOf(r).startsWith(SELECT_MARKER) ? { content: "1" } : sysOf(r).startsWith(FAQ_GEN_MARKER) ? { content: "연장 요금은 처음 요금 그대로예요." } : isJudge(r) ? { content: "아니요" } : { content: HANDOFF_TEXT }));
    closers.push(f.close);
    let shape: FaqPick["shape"] | undefined;
    const reply = aiRuntime({ PUBLIC_BASE_URL: "https://cleancare.package-lab.com" }, ROOT).reply;
    const r = await kakaoReply(q, { ...reply, llm: { baseUrl: f.baseUrl, model: "m", apiKey: null, timeoutMs: 2000 } }, { onPick: (p) => (shape = p.shape) });
    return { r, f, shape };
  }

  it.each([
    ["1년 쓰고 연장하면?", "1y"],
    ["한 달만 연장 돼요?", "1m"],
    ["6개월 연장은?", "6m"],
  ] as const)("「%s」 → AI 를 부르지 않고 정해진 연장의 글", async (q, kind) => {
    const { r, f, shape } = await run(q);
    expect(r).toEqual({ kind: "answer", text: extensionText(DEFAULT_PRICES, kind) });
    expect(shape).toBe("items");
    expect(f.requests).toHaveLength(0);
  });

  it("품목의 이름이 있어도 1년 값의 조합으로 계산하지 않는다 (「침대 1년 연장하면 얼마?」)", async () => {
    const { r, f } = await run("침대 1년 연장하면 얼마?");
    expect(r).toEqual({ kind: "answer", text: extensionText(DEFAULT_PRICES, "1y") });
    expect(f.requests).toHaveLength(0);
  });
});
