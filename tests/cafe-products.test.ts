import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { kakaoReply } from "../src/lib/ai/kakao-reply";
import { readCombo } from "../src/lib/ai/combo";
import { isTermPriceAsk, readExtensionAsk } from "../src/lib/ai/items";
import { articleUrl, CAFE_PRODUCTS, matchProducts, PRODUCT_MAX, productReply } from "../src/lib/ai/products";
import { fillFaq } from "../src/lib/ai/knowledge";
import { fillPriceSlots } from "../src/lib/ai/item-prices";
import { forgetAiPrices, aiPrices } from "../src/lib/ai/prices";
import { DEFAULT_PRICES, savePrices, type PriceSettings } from "../src/lib/estimate";
import { createTestDb } from "./db-helper";

/**
 * feat/cafe-products: 카페 글 42 편의 제품 지식은 products.ts 한 곳에 두고,
 * 사양을 물은 제품만 짧게 답한다. 값은 게시글의 옛 값이 아니라 loadPrices(/admin/prices)로 채운다.
 */
const ROOT = path.resolve(import.meta.dirname, "..");
const RAW = readFileSync(path.join(ROOT, "content/ai/faq-ko.md"), "utf8");

function changed(): PriceSettings {
  const p = structuredClone(DEFAULT_PRICES);
  p.terms["1y"].base.non_affiliate = 46000;
  p.terms["1y"].upgradeWasher = 8000;
  p.addons.bed_single = 17000;
  p.addons.vacuum = 4500;
  p.floorSheet = 12500;
  return p;
}

const CONTACT_RE = /(카카오톡\s*(상담\s*창구|ID|아이디)\s*[:：]|카톡\s*[:：]|아이디\s*검색|[a-z]{4,}\d{2}\s*(으로|로)\s*연락|카톡\s*[:：]\s*[a-z]|오픈채팅|전화번호|휴대폰|핸드폰|\+?81[-\s]?0?\d{1,4}[-\s]?\d{3,4}[-\s]?\d{3,4}|계좌)/i;

beforeEach(() => {
  forgetAiPrices();
});

describe("카페 제품 표 (products.ts)", () => {
  it("42 편의 글이 하나의 표에 있고 URL 이 규칙대로다", () => {
    expect(CAFE_PRODUCTS).toHaveLength(42);
    const ids = CAFE_PRODUCTS.map((p) => p.articleId);
    expect(new Set(ids)).toHaveLength(42);
    for (const p of CAFE_PRODUCTS) expect(articleUrl(p.articleId)).toBe(`https://cafe.naver.com/f-e/cafes/29552387/articles/${p.articleId}`);
  });

  it("한글의 이름이 달라도 같은 제품을 찾는다", () => {
    const cases: [string, string][] = [
      ["전자렌지 용량 알려줘", "microwave"],
      ["전자레인지 용량 알려줘", "microwave"],
      ["드라이기 파워 알려줘", "hair_dryer"],
      ["드라이어 파워 알려줘", "hair_dryer"],
      ["싱글침대 사이즈 알려줘", "bed_single"],
      ["싱글 침대 사이즈 알려줘", "bed_single"],
    ];
    for (const [q, id] of cases) expect(matchProducts(q).map((p) => p.id)).toEqual([id]);
  });

  it("긴 이름이 짧은 이름을 가리고, 사이즈 없는 책상·의자는 100과 120을 함께 본다", () => {
    expect(matchProducts("의류건조기능제습기 두께 알려줘").map((p) => p.id)).toEqual(["clothes_dehumidifier"]);
    expect(matchProducts("오일히터 온도 알려줘").map((p) => p.id)).toEqual(["oil_heater"]);
    expect(matchProducts("책상이랑 의자, 전자렌지 정보 주세요").map((p) => p.id)).toEqual(["microwave", "desk_120", "desk_100"]);
    expect(PRODUCT_MAX).toBe(3);
  });

  it("표와 답에 연락처·계좌를 넣지 않는다", () => {
    const text = CAFE_PRODUCTS.map((p) => fillPriceSlots(p.spec, DEFAULT_PRICES)).join("\n");
    expect(text).not.toMatch(CONTACT_RE);
    expect(text).not.toMatch(/\{\{|\}\}|APPLY_URL/);
  });
});

describe("카카오 답 (카페 제품 사양)", () => {
  it("싱글침대 사이즈·가격 물음에 URL과 loadPrices의 값을 넣는다", async () => {
    const db = await createTestDb();
    await savePrices(db, changed());
    const prices = await aiPrices(async () => db);
    const deps = { llm: null, faq: () => fillFaq(RAW, null, prices), prices };
    const r = await kakaoReply("싱글침대 사이즈랑 가격 알려줘", deps);
    expect(r).toEqual({ kind: "answer", text: expect.any(String) });
    if (r.kind !== "answer") return;
    expect(r.text).toContain("95×197×36cm");
    expect(r.text).toContain("매트리스는 두께 14~20cm");
    expect(r.text).toContain("체중 80kg");
    expect(r.text).toContain("1년 17,000엔");
    expect(r.text).toContain(articleUrl(1589));
    expect(r.text).not.toMatch(CONTACT_RE);
  });

  it("세탁기 색상·용량 물음에 관리 화면의 기본 요금과 용량 업 값을 넣는다", async () => {
    const db = await createTestDb();
    await savePrices(db, changed());
    const prices = await aiPrices(async () => db);
    const r = await kakaoReply("세탁기 몇 키로에요? 색상은?", { llm: null, faq: () => fillFaq(RAW, null, prices), prices });
    expect(r.kind).toBe("answer");
    if (r.kind !== "answer") return;
    expect(r.text).toContain("4.2~5.5kg");
    expect(r.text).toContain("6.0~7.0kg");
    expect(r.text).toContain("용량 업 8,000엔");
    expect(r.text).toContain("비제휴 1년 46,000엔");
    expect(r.text).toContain(articleUrl(1591));
    expect(r.text).not.toMatch(CONTACT_RE);
  });

  it("여러 제품을 물으면 여러 URL을 넣는다 (최대 3개)", async () => {
    const r = await kakaoReply("책상이랑 의자, 전자렌지 정보 주세요", {
      llm: null,
      faq: () => fillFaq(RAW, null, DEFAULT_PRICES),
      prices: DEFAULT_PRICES,
    });
    expect(r.kind).toBe("answer");
    if (r.kind !== "answer") return;
    expect(r.text).toContain(articleUrl(1614));
    expect(r.text).toContain(articleUrl(1615));
    expect(r.text).toContain(articleUrl(1593));
    expect(r.text).not.toMatch(CONTACT_RE);
  });

  it("토퍼 두께와 80kg 체중 물음에 카페 글의 사양으로 답한다", async () => {
    const topper = await kakaoReply("토퍼 두께는?", { llm: null, faq: () => fillFaq(RAW, null, DEFAULT_PRICES), prices: DEFAULT_PRICES });
    expect(topper.kind === "answer" && topper.text).toContain("두께 10cm");
    expect(topper.kind === "answer" && topper.text).toContain(articleUrl(1634));

    const beds = await kakaoReply("80kg 넘는데 침대 괜찮아요?", { llm: null, faq: () => fillFaq(RAW, null, DEFAULT_PRICES), prices: DEFAULT_PRICES });
    expect(beds.kind).toBe("answer");
    if (beds.kind !== "answer") return;
    expect(beds.text).toContain("200kg 대응 프레임");
    expect(beds.text).toContain("추가 요금");
    expect(beds.text).toContain(articleUrl(1589));
    expect(beds.text).toContain(articleUrl(1590));
  });

  it("값만 묻는 기존 물음은 제품 사양 글로 가로채지 않는다", () => {
    const prices = DEFAULT_PRICES;
    expect(productReply("TV 빌리면 얼마?", prices)).toBeNull();
    expect(productReply("가구 렌탈 얼마예요?", prices)).toBeNull();
    expect(productReply("냉장고 추가로 하나 더", prices)).toBeNull();
  });

  it("길이·폭·소음·전기요금·W·있어요 같은 넓은 물음도 제품의 사양+URL로 답한다", () => {
    const prices = DEFAULT_PRICES;
    const cases: { q: string; articleId: number; want: string | RegExp }[] = [
      { q: "커튼 길이는?", articleId: 1622, want: "200×178" },
      { q: "100책상 폭은?", articleId: 1614, want: "100×60cm" },
      { q: "히터 소음은?", articleId: 1642, want: articleUrl(1642) },
      { q: "냉장고 전기세는 어떻게 돼요?", articleId: 1592, want: articleUrl(1592) },
      { q: "선풍기 몇 W예요?", articleId: 1596, want: "20인치" },
      { q: "청소기 어떤 거 있어요?", articleId: 1595, want: "유선 스틱형" },
      { q: "토퍼 무게는?", articleId: 1634, want: articleUrl(1634) },
    ];
    for (const c of cases) {
      const r = productReply(c.q, prices)!;
      expect(r, c.q).toBeTruthy();
      expect(r).toContain(articleUrl(c.articleId));
      expect(r).toContain(c.want);
    }
  });

  it("REVIEW2 M2: 용량·구성을 물어도 제품이 있으면 products 고정답으로 간다", () => {
    const cases: { q: string; articleId: number; want: string | RegExp }[] = [
      { q: "전자렌지 용량 알려줘", articleId: 1593, want: "17~22L" },
      { q: "냉장고 용량은?", articleId: 1592, want: "80~130L" },
      { q: "세탁기 구성 알려줘", articleId: 1591, want: "4.2~5.5kg" },
      { q: "밥솥 2인 용량은?", articleId: 1594, want: "2인은 5합" },
    ];
    for (const c of cases) {
      const r = productReply(c.q, DEFAULT_PRICES)!;
      expect(r, c.q).toBeTruthy();
      expect(r).toContain(articleUrl(c.articleId));
      expect(r).toContain(c.want);
    }
    expect(productReply("커튼", DEFAULT_PRICES)).toContain(articleUrl(1622));
  });

  it("제품 이름이 있어도 2년·연장·조합·계단·부동산·코타츠·자전거 구매·배송 일정은 기존 길로 남긴다", () => {
    const faq = fillFaq(RAW, null, DEFAULT_PRICES);
    const prices = DEFAULT_PRICES;
    const preserved = [
      "싱글침대 2년 렌탈하면 얼마예요?",
      "싱글침대 연장하면 얼마예요?",
      "TV랑 오븐 빌리면 얼마예요?",
      "침대 있는 집 계단 운반 얼마예요?",
      "침대 제휴 부동산 가격 알려줘",
      "코타츠 있어요?",
      "전기카펫 있어요?",
      "세탁봉 있어요?",
      "자전거 사고 싶어요",
      "커튼 배송 언제 돼요?",
      "냉장고 언제 와요?",
      "냉장고 2개 크기는?",
      "전자렌지 1개 가격 알려줘",
      "침대 6개월 렌탈 얼마예요?",
      "침대 1개월 렌탈 얼마예요?",
      "싱글침대 3개 색상은?",
      "세탁기 2인용 얼마?",
    ];
    for (const q of preserved) expect(productReply(q, prices), q).toBeNull();

    // 실제로 기존 계산 길이 같은 물음을 받는 것까지 확인한다.
    const twoYear = "침대 2년 렌탈하면 얼마예요?";
    expect(isTermPriceAsk(twoYear)).toBe(true);
    expect(readExtensionAsk("침대 연장하면 얼마예요?", faq, prices)).not.toBeNull();
    expect(readCombo("TV랑 오븐 빌리면 얼마예요?", faq, prices)).not.toBeNull();
  });

  it("1589·1590의 스노코형 크기와 재질을 답에 넣는다", async () => {
    const r = await kakaoReply("침대 스노코형 사이즈랑 재질 알려줘", { llm: null, faq: () => fillFaq(RAW, null, DEFAULT_PRICES), prices: DEFAULT_PRICES });
    expect(r.kind).toBe("answer");
    if (r.kind !== "answer") return;
    expect(r.text).toContain("스노코형은 100×200×2.5cm·목재");
    expect(r.text).toContain("스노코형은 120×200×2.5cm·목재");
    expect(r.text).toContain("스노코형 매트리스는 두께 20cm");
    expect(r.text).toContain(articleUrl(1589));
    expect(r.text).toContain(articleUrl(1590));
  });

  it("REVIEW3 Low: 1614·1599·1604·1605·1310의 빠진 사양을 답에 넣는다", () => {
    const desk100 = productReply("100책상 높이는?", DEFAULT_PRICES)!;
    expect(desk100).toContain("책상 높이는 73cm와 74cm 두 표기");
    expect(desk100).toContain(articleUrl(1614));

    const powerStrip = productReply("멀티탭 구성 알려줘", DEFAULT_PRICES)!;
    expect(powerStrip).toContain("2022년 이상");
    expect(powerStrip).toContain("100V 2~4구");
    expect(powerStrip).toContain(articleUrl(1599));

    const light = productReply("실링라이트 구성 알려줘", DEFAULT_PRICES)!;
    expect(light).toContain("2020년 이상, LED 전용");
    expect(light).toContain("설치·철거도 포함");
    expect(light).toContain("관리 화면의 값은 6조용");
    expect(light).toContain(articleUrl(1604));

    const router = productReply("공유기 구성 알려줘", DEFAULT_PRICES)!;
    expect(router).toContain("5GHz 1300Mbps + 2.4GHz 450Mbps");
    expect(router).toContain("스마트폰·태블릿·데스크톱·노트북");
    expect(router).toContain(articleUrl(1605));

    const seasonal = productReply("계절가전 구성 알려줘", DEFAULT_PRICES)!;
    expect(seasonal).toContain("제습기(5.6L·14조·탱크 2L)·건조대·스탠드 선풍기");
    expect(seasonal).toContain("3조 전기카펫+러그·전기담요·9조 가열식 스팀가습기");
    expect(seasonal).toContain("서큘레이터는 공통");
    expect(seasonal).not.toMatch(/30,000엔|20,000엔/);
    expect(seasonal).toContain(articleUrl(1310));
  });

  it("점검에서 찾은 Low 사양을 함께 답한다", () => {
    const hanger = productReply("행거 무게는?", DEFAULT_PRICES)!;
    expect(hanger).toContain("최대 20kg");
    expect(hanger).toContain(articleUrl(1621));

    const floor = productReply("바닥카펫 사이즈랑 가격은?", DEFAULT_PRICES)!;
    expect(floor).toContain("6조 1년 12,000엔");
    expect(floor).not.toContain("6~10조 1년 12,000엔");
    expect(floor).toContain("다른 조 수는 방 확인 후 안내");

    const rice = productReply("밥솥 2인 용량은?", DEFAULT_PRICES)!;
    expect(rice).toContain("1인은 3합, 2인은 5합이고 그 밖의 용량은 상담");

    const washer = productReply("세탁기 구성 알려줘", DEFAULT_PRICES)!;
    expect(washer).toContain("가전+가구 2개(침대, 책상의자) 신청에는 5.0~6.0kg");

    const fridge = productReply("냉장고 용량은?", DEFAULT_PRICES)!;
    expect(fridge).toContain("가전+가구 2개(침대, 책상의자) 신청에는 120~140L");
  });
});
