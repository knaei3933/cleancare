import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { isItemListEntry } from "../src/lib/ai/item-prices";
import { faqEntries } from "../src/lib/ai/faq-select";
import { fillFaq } from "../src/lib/ai/knowledge";
import { checkFaqGenAnswer } from "../src/lib/ai/kakao-reply";
import { loadOptions } from "../src/lib/config";
import { DEFAULT_PRICES } from "../src/lib/estimate";

/**
 * fix/faq-prices: 카카오 AI 의 FAQ 금액 = 신청서·견적의 처음 값 (DEFAULT_PRICES.addons = 대표의 새 표 2026-12-01).
 * 품목이 늘면 여기의 표에 없어 걸린다 → FAQ 에도 금액을 적는다.
 */
const ROOT = path.resolve(import.meta.dirname, "..");
const FAQ = fillFaq(readFileSync(path.join(ROOT, "content/ai/faq-ko.md"), "utf8"), null);
// fix/ai-items: {{ITEM_PRICES}} 가 채운 목록의 두 줄은 값의 표에서 만든 것 → 손으로 적은 줄의 시험에서 뺀다 (목록의 줄은 tests/ai-items.test.ts)
const ENTRIES = faqEntries(FAQ).filter((e) => !isItemListEntry(e));
const opts = loadOptions();
const yen = (n: number) => `${n.toLocaleString("en-US")}엔`;

/** 품목 id → FAQ 에 있어야 할 글 ({p} = 신청서의 1개 값). null = 금액 없이 상담 */
const FAQ_TEXT: Record<string, string | null> = {
  vacuum: "청소기(유선 스틱형) {p}",
  fan: "선풍기 {p}",
  heater: "히터 {p}",
  kettle: "전기포트(0.7~1.2L) {p}",
  dryer: "드라이기 {p}",
  power_strip: "멀티탭 {p}",
  light: "전등(실링라이트) 렌탈의 안내 기준 금액은 1개 {p}입니다", // fix/faq-decide: 방 크기별 금액 없음
  air_fryer: "에어프라이어 {p}",
  circulator: "서큘레이터(6조) {p}",
  steam_humidifier: "스팀가습기(6조) {p}",
  router: "무선공유기(회선 계약비 별도) {p}",
  oven: "오븐 {p}",
  tv32: "튜너레스TV 1년 각 {p}",
  gas_stove: "가스렌지 {p}",
  induction: "인덕션 {p}",
  toaster: "토스터 {p}",
  aircon: null,
  hair_iron: "고대기 {p}",
  iron: "다리미 {p}",
  dehumidifier_6: "제습기(6조) {p}",
  clothes_dehumidifier: "의류건조 제습기 {p}",
  monitor21: "모니터(21인치) {p}",
  oil_heater: "오일히터 {p}",
  bed_single: "싱글침대(프레임 또는 스노코) {p}",
  bed_semidouble: "세미더블침대(프레임 또는 스노코) {p}",
  eblanket_single: "전기담요 싱글 {p}",
  eblanket_semidouble: "세미더블 {p}(침대와 함께)",
  desk_100: "100사이즈 책상+의자 {p}",
  desk_120: "120사이즈 책상+의자 {p}",
  chair_cushion: "방석은 {p} 추가",
  underbed_storage: "1개 {p}이며, 여러 개는 1개 {p} × 개수", // fix/faq-decide: 개수 할인 없음
  floor_desk_chair: "좌식 책상·의자는 {p}",
  tv_stand: "TV다이 {p}",
  shelf_3: "3단 수납장 {p}",
  hanger_rack: "행거 {p}",
  curtain: "커튼 {p}",
};

describe("FAQ 의 금액 = 신청서·견적의 값 (대표의 새 표)", () => {
  const items = opts.addonGroups.flatMap((g) => g.items);

  it("신청서의 품목은 모두 위의 표에 있다 (품목이 늘면 FAQ 도 고친다)", () => {
    expect(Object.keys(FAQ_TEXT).sort()).toEqual(items.map((x) => x.id).sort());
  });

  it.each(Object.entries(FAQ_TEXT))("%s: %s", (id, tmpl) => {
    const p = DEFAULT_PRICES.addons[id];
    if (tmpl === null) {
      expect(p).toBeNull();
      expect(ENTRIES.some((e) => e.includes("에어컨 렌탈은 상담"))).toBe(true);
      return;
    }
    expect(p, id).not.toBeNull();
    const want = tmpl.replaceAll("{p}", yen(p as number));
    expect(ENTRIES.filter((e) => e.includes(want)), want).toHaveLength(1);
  });

  it("서큘레이터는 4,000엔 (예전의 3,000엔은 FAQ 에 없다)", () => {
    expect(FAQ).toContain("서큘레이터(6조) 4,000엔");
    expect(FAQ).not.toContain("서큘레이터(6조) 3,000엔");
  });
});

describe("대표의 새 표의 안내가 답에 나온다", () => {
  const one = (key: string) => {
    const l = ENTRIES.filter((e) => e.includes(key));
    expect(l, key).toHaveLength(1);
    return l[0];
  };

  it("희망렌탈: 청소기·선풍기·히터 중 1택, 기본렌탈: 전자렌지 또는 오븐·밥솥 또는 토스터", () => {
    const l = one("희망렌탈(청소기·선풍기·히터 중 1택");
    expect(l).toContain("전자렌지 또는 오븐, 밥솥 또는 토스터");
    expect(l).toContain("2개째로 추가 요금");
  });

  it("침대는 가능한 한 당일 배송 (침대 줄)", () => {
    expect(one("침대 렌탈(1년)의")).toContain("가능한 한 당일 배송합니다");
  });

  it("용량 안내: 기본렌탈만이면 4.5kg·110L 이상, 가구까지면 더 크게, 원도어 40L", () => {
    const l = one("4.5kg 이상");
    expect(l).toContain("냉장고 110L 이상");
    expect(l).toContain("원도어 소형 냉장고(40L)");
    expect(l).toContain("최저 용량으로는 가지 않습니다");
  });

  it("금액이 있는 줄은 모두 세금 별도 (또는 세금 포함은 별도 금액 + 10% 의 설명)", () => {
    for (const e of ENTRIES.filter((x) => /\d엔/.test(x))) expect(e, e.slice(0, 30)).toMatch(/세금 별도|세금 포함 금액은 세금 별도 금액에|세금 포함 여부는 확인 후/);
    expect(one("주방·생활 추가가전")).toContain("세금 별도");
  });
});

describe("AI 가 지어낸 답의 검사 (FAQ_GEN): 새 값의 줄은 지나고, 예전 값으로 바꾼 줄은 걸린다", () => {
  const line = ENTRIES.find((e) => e.startsWith("추가가전의 안내 기준 금액은"))!;
  it("FAQ 의 줄 그대로 (서큘레이터(6조) 4,000엔) → 지난다", () => {
    expect(checkFaqGenAnswer(line, FAQ, [line]).ok).toBe(true);
  });
  it("같은 줄의 서큘레이터만 예전 값 3,000엔으로 → 걸린다 (AMOUNT)", () => {
    const old = line.replace("서큘레이터(6조) 4,000엔", "서큘레이터(6조) 3,000엔");
    expect(old).not.toBe(line);
    expect(checkFaqGenAnswer(old, FAQ, [line])).toMatchObject({ ok: false, reason: "AMOUNT" });
  });
  it("FAQ 에 없는 문장으로 값을 말하면 → 걸린다 (지어낸 값이 나가지 않는다)", () => {
    expect(checkFaqGenAnswer("서큘레이터는 4,000엔입니다.", FAQ, [line]).ok).toBe(false);
  });
});

describe("기본렌탈 1~4개·원도어 40L (대표의 답, fix/faq-prices 2번째)", () => {
  it("기본렌탈은 1~4개, 몇 개를 골라도 기본 요금은 같고, 냉장고 대신 40L 를 추가 요금 없이", () => {
    const l = ENTRIES.filter((e) => e.includes("희망렌탈(청소기·선풍기·히터 중 1택"));
    expect(l).toHaveLength(1);
    expect(l[0]).toContain("중 1~4개, 몇 개를 골라도 기본 요금은 같고");
    expect(l[0]).toContain("냉장고 대신 원도어 소형 냉장고(40L)를 추가 요금 없이");
  });
  it("40L 는 신청서의 기본 가전에도 있다 (FAQ 와 신청서가 같다)", () => {
    expect(opts.basicAppliances.options.some((x) => x.id === "fridge_onedoor_40" && x.label.includes("40L"))).toBe(true);
  });
});

describe("대표의 답 (fix/faq-decide): 개수 할인·방 크기별 금액 없음, 최저 용량은 한 가지 설명, 희망렌탈은 0개도 됨", () => {
  it("침대 밑 수납함: 개수 할인(2개 4,000엔·4개 7,000엔 …)이 없다", () => {
    expect(FAQ).not.toMatch(/[2468]개 (4,000|7,000|10,000|12,000)엔/);
    expect(ENTRIES.filter((e) => e.includes("침대 밑 수납함"))[0]).toContain("1개 2,000엔 × 개수");
  });
  it("전등: 방 크기별 금액(8조 6,000엔 …)이 없다", () => {
    const l = ENTRIES.filter((e) => e.startsWith("전등(실링라이트)"));
    expect(l).toHaveLength(1);
    expect(l[0]).not.toMatch(/조 \d/);
  });
  it("최저 용량: 4.2kg·4.5kg 을 말하는 줄은 하나, 기본렌탈만 4.5kg·110L / 그 외 4.2kg·80L", () => {
    const l = ENTRIES.filter((e) => /4\.2kg|4\.5kg|80L|110L/.test(e));
    expect(l).toHaveLength(1);
    expect(l[0]).toContain("기본렌탈만 신청하시면 밸런스를 맞추기 위해 세탁기 4.5kg 이상·냉장고 110L 이상이고, 그 외에는 세탁기 4.2kg 이상·냉장고 80L 이상");
    expect(opts.basicAppliances.notes?.join(" ")).toContain("그 외에는 세탁기 4.2kg 이상, 냉장고 80L 이상");
  });
  it("희망렌탈은 고르지 않아도 된다 (꼭 1개 이상으로 읽히지 않는다)", () => {
    const l = ENTRIES.filter((e) => e.includes("희망렌탈(청소기·선풍기·히터 중 1택"))[0];
    expect(l).toContain("멀티탭에서 최대 4개, 고르지 않아도 됨");
    expect(l).not.toContain("멀티탭 중 1~4개");
    expect(opts.desiredAppliances.min).toBe(0);
  });
  it("신청서: 침대 밑 수납함은 8개까지 (1개 값 × 개수)", () => {
    const it = opts.addonGroups.flatMap((g) => g.items).find((x) => x.id === "underbed_storage");
    expect(it?.qtyMax).toBe(8);
  });
});
