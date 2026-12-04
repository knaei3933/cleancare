import { afterEach, describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { isItemListEntry } from "../src/lib/ai/item-prices";
import { faqEntries, isGenericPriceQuestion, PRICE_OVERVIEW_PREFIX, selectFaqReply, SELECT_MARKER } from "../src/lib/ai/faq-select";
import { handleKakaoSkill, kakaoConfigFromEnv, type KakaoDeps } from "../src/lib/ai/kakao";
import { faqForPrompt, fillFaq, numberTokens } from "../src/lib/ai/knowledge";
import { checkAnswer, HANDOFF_TEXT, MAX_ANSWER_CHARS } from "../src/lib/ai/policy";
import { RateLimiter } from "../src/lib/ai/rate-limit";
import { startFakeLlm, type FakeRequest } from "./fake-llm";
import { extractGuideAmounts, type GuideAmounts } from "./price-guide-extract";

/**
 * 「가격이 얼마예요?」 에 값을 답한다 (REPORT-kakao-fix.md 3장의 NO_MATCH) · FAQ 의 금액을 대표님 승인 가이드와 맞춘다.
 *
 * 저장소는 공개이므로 가이드의 글(사내 메모)은 넣지 않는다. 견줄 금액만 tests/fixtures/price-guide-amounts.json 에 둔다
 * (tests/price-guide-extract.ts 가 가이드에서 뽑는 모양 그대로, 품목과 금액뿐).
 * 원본(../cs-source/서비스_가격_CS가이드.md)이 있는 기계에서는 원본에서 다시 뽑아 표와 같은지 본다. 없으면(CI·다른 PC) 그 확인만 skip.
 * 기대 금액은 FAQ 에서 뽑지 않고 이 표에서 읽는다 → 손으로 옮긴 잘못(16,000→18,000 등)이 걸린다.
 */
const ROOT = path.resolve(import.meta.dirname, "..");
const AMOUNTS_FILE = path.join(ROOT, "tests/fixtures/price-guide-amounts.json");
/** 원본의 자리 (PRICE_GUIDE_SOURCE 로 바꿀 수 있다. 없는 자리를 주면 원본이 없는 기계와 같다) */
const GUIDE_SOURCE = process.env.PRICE_GUIDE_SOURCE?.trim() || path.resolve(ROOT, "..", "cs-source", "서비스_가격_CS가이드.md");
const HAS_SOURCE = existsSync(GUIDE_SOURCE);
const A = JSON.parse(readFileSync(AMOUNTS_FILE, "utf8")) as GuideAmounts;
const FAQ = fillFaq(readFileSync(path.join(ROOT, "content/ai/faq-ko.md"), "utf8"), null);
// fix/ai-items: {{ITEM_PRICES}} 가 채운 목록의 두 줄은 값의 표에서 만든 것 → 손으로 적은 줄의 시험에서 뺀다 (목록의 줄은 tests/ai-items.test.ts)
const ENTRIES = faqEntries(FAQ).filter((e) => !isItemListEntry(e));

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});

/** 45000 → "45,000엔" (FAQ 의 적는 모양) */
const yen = (n: number) => `${n.toLocaleString("en-US")}엔`;
/** 기본 렌탈의 [세금 별도, 세금 포함] */
const baseOf = (label: string): [number, number] => {
  const b = A.base[label];
  if (!b) throw new Error(`표에 없는 기본 렌탈: ${label}`);
  return b;
};
const rowYen = (label: string): number[] => {
  const r = A.rows[label];
  if (!r) throw new Error(`표에 없는 품목: ${label}`);
  return r;
};

/** FAQ 의 줄 (열쇠말이 든 줄이 정확히 하나) */
function entry(key: string): string {
  const l = ENTRIES.filter((e) => e.includes(key));
  expect(l, key).toHaveLength(1);
  return l[0];
}

describe("가이드의 금액 표 (tests/fixtures/price-guide-amounts.json)", () => {
  it.skipIf(!HAS_SOURCE)("원본(../cs-source)에서 다시 뽑은 금액이 표와 같다 (원본이 없는 CI·다른 PC 에서는 skip)", () => {
    expect(extractGuideAmounts(readFileSync(GUIDE_SOURCE, "utf8"))).toEqual(A);
  });
  it("표에는 품목과 금액뿐 (가이드의 메모 글이 없다)", () => {
    const raw = readFileSync(AMOUNTS_FILE, "utf8");
    expect(Object.keys(A).sort()).toEqual(["base", "cushion", "floorCarpet", "noAmount", "percent", "priceInquiry", "rows"]);
    for (const k of Object.keys(A.rows)) expect(k.length, k).toBeLessThan(25);
    expect(raw).not.toMatch(/확인|승인|금지|사입|직원|사장님|고객|근거|자료/);
  });
  it("세금 포함 금액은 세금 별도 금액의 1.1배 (가이드 1장)", () => {
    expect(Object.keys(A.base).sort()).toEqual(["비제휴 1년", "비제휴 2년", "제휴 1년", "제휴 2년", "제휴+후기 1년"].sort());
    for (const [k, [pre, inc]] of Object.entries(A.base)) expect(Math.round(pre * 1.1), k).toBe(inc);
  });
});

describe("FAQ 의 금액 = 가이드의 금액 (가이드의 표에서 읽은 값)", () => {
  /** [가이드 표의 첫 칸, FAQ 줄의 열쇠말, FAQ 에 있어야 할 글 ({0}·{1}… 에 가이드의 금액이 차례로 들어간다)] */
  const MAP: [string, string, string][] = [
    ["세탁기6~7kg 업그레이드", "용량 업의", "세탁기 6~7kg {0}"],
    ["냉장고140~170L 업그레이드", "용량 업의", "냉장고 140~170L {0}"],
    ["밥솥5합", "용량 업의", "밥솥 5합 {0}"],
    ["냉장고 바닥보호시트", "배수 엘보", "각각 {0}"],
    ["추가 급수호스", "배수 엘보", "각각 {0}"],
    ["배수엘보", "배수 엘보", "각각 {0}"],
    ["멀티탭 추가", "추가가전의 안내", "멀티탭 {0}"],
    ["드라이기 추가", "추가가전의 안내", "드라이기 {0}"],
    ["전기포트追加", "추가가전의 안내", "전기포트(0.7~1.2L) {0}"],
    ["선풍기追加", "추가가전의 안내", "선풍기 {0}"],
    ["청소기追加", "추가가전의 안내", "청소기(유선 스틱형) {0}"],
    ["무선공유기", "추가가전의 안내", "무선공유기(회선 계약비 별도) {0}"],
    ["서큘레이터6조", "추가가전의 안내", "서큘레이터(6조) {0}"],
    ["스팀가습기6조", "추가가전의 안내", "스팀가습기(6조) {0}"],
    ["제습기6조", "추가가전의 안내", "제습기(6조) {0}"],
    ["의류건조 제습기", "추가가전의 안내", "의류건조 제습기 {0}"],
    ["일반TV/튜너레스TV", "TV 렌탈의", "일반TV·튜너레스TV 1년 각 {0}"],
    // fix/faq-decide (대표의 답): 방 크기별 금액은 쓰지 않고 1개 4,000엔 하나 (가이드의 첫 금액 = 6조 4,000엔)
    ["실링라이트6/8/10/12조", "실링라이트", "안내 기준 금액은 1개 {0}입니다"],
    ["싱글침대", "침대 렌탈(1년)의", "싱글침대(프레임 또는 스노코) {0}"],
    ["세미더블침대", "침대 렌탈(1년)의", "세미더블침대(프레임 또는 스노코) {0}"],
    ["100사이즈 책상+의자", "책상 렌탈", "100사이즈 책상+의자 {0}"],
    ["120사이즈 책상+의자", "책상 렌탈", "120사이즈 책상+의자 {0}"],
    // fix/faq-decide (대표의 답): 개수 할인은 쓰지 않고 1개 2,000엔 × 개수
    ["침대 밑 서랍1/2/4/6/8개", "침대 밑 수납함", "1개 {0}이며, 여러 개는 1개 {0} × 개수"],
    ["TV다이 /3단수납장 /행거", "수납·커튼", "TV다이 {0}, 3단 수납장 {0}, 행거 {0}"],
    ["커튼", "수납·커튼", "커튼 {0}"],
    ["실내건조대", "세탁봉", "실내 건조대 렌탈(1년)은 {0}"],
    ["토퍼", "침구 렌탈", "토퍼 {0}"],
    ["전기담요 싱글/세미더블", "침구 렌탈", "전기담요 싱글 {0}·세미더블 {1}"],
    ["쿨매트", "침구 렌탈", "쿨매트 {0}"],
    ["코타츠", "겨울 상품", "코타츠(좌식의자·이불 포함, 바닥이불 제외) {0}"],
    ["전기카펫+러그", "겨울 상품", "전기카펫+러그 {0}"],
    ["코타츠+전기카펫 세트", "겨울 상품", "코타츠+전기카펫 세트 {0}"],
    ["세탁봉", "세탁봉", "안내 기준 금액은 {0}이고"],
    ["자전거20/26/27인치", "자전거 렌탈(1년)", "20인치 {0}, 26인치 {1}, 27인치 {2}"],
    // 1장의 기본 렌탈 (세금 별도 = 칸 2, 세금 포함 = 칸 3)
    ["비제휴 1년", "가전렌탈 1년의", "비제휴부동산 이용 고객 {0}(세금 포함 {1})"],
    ["제휴 1년", "가전렌탈 1년의", "제휴부동산 이용 고객 {0}(세금 포함 {1})"],
    ["제휴+후기 1년", "가전렌탈 1년의", "후기 조건을 적용받으면 {0}(세금 포함 {1})"],
    ["비제휴 2년", "가전렌탈 2년의", "비제휴부동산 이용 고객 {0}(세금 포함 {1})"],
    ["제휴 2년", "가전렌탈 2년의", "제휴부동산 이용 고객 {0}(세금 포함 {1})"],
    ["비제휴 1년", "가격 안내:", "비제휴부동산 이용 고객 {1}"],
    ["제휴 1년", "가격 안내:", "제휴부동산 이용 고객 {1}"],
    ["제휴+후기 1년", "가격 안내:", "후기 조건을 적용받으면 {1}"],
    ["비제휴 1년", "가격 안내:", "비제휴 {0}"],
    ["제휴 1년", "가격 안내:", "제휴 {0}"],
    ["제휴+후기 1년", "가격 안내:", "제휴+후기 {0}"],
    ["제휴 1년", "제휴 지원", "1년 {0}"],
    ["제휴 2년", "제휴 지원", "2년 {0}"],
    ["제휴+후기 1년", "제휴 지원", "후기 조건의 1년 {0}"],
  ];
  const BASE = new Set(["비제휴 1년", "비제휴 2년", "제휴 1년", "제휴 2년", "제휴+후기 1년"]);
  /** FAQ 에 금액을 넣지 않는 가이드의 줄 (통화가 적히지 않음 — 가이드 3장 「원문 통화생략」) */
  const NO_AMOUNT = new Set(["오븐레인지 변경", "스마트TV"]);

  /**
   * 대표의 새 가격표 (2026-12-01, fix/faq-prices) 가 가이드와 다른 품목: 새 표를 따른다 (신청서·견적의 값 /admin/prices 와 같게).
   * 가이드의 표(fixture)는 가이드 그대로 둔다 (원본에서 다시 뽑은 값과 같아야 하므로).
   */
  const REP_TABLE: Record<string, number[]> = { "서큘레이터6조": [4000] };

  it.each(MAP)("가이드 「%s」 → FAQ 「%s」 의 「%s」", (label, key, tmpl) => {
    const amounts = REP_TABLE[label] ?? (BASE.has(label) ? baseOf(label) : rowYen(label));
    expect(amounts.length, label).toBeGreaterThan(0);
    const want = tmpl.replace(/\{(\d)\}/g, (_m, i) => yen(amounts[Number(i)]));
    expect(want, label).not.toContain("NaN");
    expect(entry(key)).toContain(want);
  });

  it("가이드 1·3장의 표의 줄은 모두 위의 대조에 있거나, 금액을 넣지 않는 줄이다 (가이드에 줄이 늘면 표가 바뀌어 여기서 걸린다)", () => {
    const mapped = new Set(MAP.map(([l]) => l));
    for (const k of [...Object.keys(A.base), ...Object.keys(A.rows)]) expect(mapped.has(k), k).toBe(true);
    expect([...A.noAmount].sort()).toEqual([...NO_AMOUNT].sort());
  });

  it("통화가 적히지 않은 항목(오븐레인지 변경·스마트TV)은 FAQ 에 금액 없이 「확인 후 안내」 (가이드의 수는 표에도 넣지 않았다)", () => {
    for (const k of NO_AMOUNT) expect(A.rows[k], k).toBeUndefined();
    const l = entry("오븐렌지 변경, 스마트TV");
    expect(l).toContain("확인 후 안내");
    expect(numberTokens(l).filter((t) => /엔$/.test(t))).toEqual([]);
    // 이 두 품목이 나오는 줄에는 수가 없다 (TV 렌탈의 줄은 일반TV·튜너레스TV 의 표 금액뿐)
    for (const e of ENTRIES.filter((x) => /스마트TV|오븐렌지/.test(x) && !x.startsWith("TV 렌탈의"))) expect(numberTokens(e).filter((t) => /엔$/.test(t)), e.slice(0, 20)).toEqual([]);
    expect(numberTokens(entry("TV 렌탈의")).filter((t) => /엔$/.test(t))).toEqual([yen(rowYen("일반TV/튜너레스TV")[0]).replace(/,/g, "")]);
  });

  it("바닥보호카펫: 가이드의 「6조12,000엔 /7조13,000엔 …」 이 FAQ 에 그대로", () => {
    const pairs = Object.entries(A.floorCarpet);
    expect(pairs).toHaveLength(7);
    const l = entry("바닥보호카펫");
    for (const [jo, n] of pairs) expect(l).toContain(`${jo} ${yen(n)}`);
  });

  it("책상의 방석: 가이드의 「방석 추가1,000엔」", () => {
    expect(entry("책상 렌탈")).toContain(`방석은 ${yen(A.cushion)} 추가`);
  });

  it("FAQ 의 엔 금액은 모두 가이드에 있는 금액이다 (가이드에 없는 수를 만들지 않았다)", () => {
    // 대표 12/02: 연장의 예는 가이드의 가전렌탈 1년(비제휴)의 80%·50%·10% (1엔 미만 버림)
    const ext = [80, 50, 10].map((p) => Math.floor((A.base["비제휴 1년"][0] * p) / 100));
    // 대표 12/02: 2년 = 1년 × 1.5 (제휴+후기 57,000·세금 포함 62,700, 용량 업 10,500)
    const fr2 = (A.base["제휴+후기 1년"][0] * 3) / 2;
    ext.push(fr2, fr2 + Math.floor(fr2 / 10), (A.rows["세탁기6~7kg 업그레이드"][0] * 3) / 2, (A.rows["냉장고140~170L 업그레이드"][0] * 3) / 2);
    const guideYen = new Set<number>([...Object.values(A.base).flat(), ...Object.values(A.rows).flat(), ...Object.values(A.floorCarpet), A.cushion, ...A.priceInquiry, ...ext]);
    const faqYen = numberTokens(faqForPrompt(FAQ)).filter((t) => /엔$/.test(t)).map((t) => Number(t.replace(/엔$/, "")));
    expect(faqYen.length).toBeGreaterThan(50);
    for (const n of faqYen) expect(guideYen.has(n), yen(n)).toBe(true);
  });

  it("FAQ 의 % 는 가이드의 10%(세금)·80%(연장) + 대표 12/02 의 연장 규칙(100%·180%·50%·1개월 10%) 뿐. 10% 는 세금 포함의 끝 문장과 연장의 줄에만 (REVIEW-kakao-faq M1: 구매·연체의 % 는 뺐다)", () => {
    const pct = new Set(numberTokens(faqForPrompt(FAQ).replace(/(\d+)\s*~\s*(\d+)\s*%/g, "$1%~$2%")).filter((t) => t.endsWith("%")));
    // 대표 12/02: 연장 규칙(100%·180%·50%·230%·1개월 10%) + fix/cafe-service 의 연체료 10%·렌탈 후 구매 80~90%
    expect([...pct].sort()).toEqual([...new Set([...A.percent, 100, 180, 50, 230, 90])].map((n) => `${n}%`).sort());
    const EXT = /^가전렌탈·가구렌탈\(1년\)의 연장은 처음 1년 렌탈 요금을 100%로 하여 80%로 1년 더/;
    const LATE = /^가전렌탈·가구렌탈·자전거 렌탈의 연체료는 기존 안내 기준으로 연체 1개월마다 초기 렌탈 금액의 10%이며/;
    const BUY = /^가전렌탈·가구렌탈 종료 후 구매를 원하시면/;
    for (const e of ENTRIES.filter((x) => x.includes("10%"))) expect(e, e.slice(0, 20)).toMatch(EXT.test(e) ? /1개월씩 연장은 1개월에 10%/ : LATE.test(e) ? LATE : /세금 포함 금액은 세금 별도 금액에 세금 10%를 더한 금액이며/);
    // 「80~90%」 는 (?<!\d)80% 에 걸리지 않는다 (구매의 줄)
    for (const e of ENTRIES.filter((x) => /(?<!\d)(80|50|100|180|230)%/.test(x))) expect(e, e.slice(0, 20)).toMatch(EXT);
    for (const e of ENTRIES.filter((x) => /90%/.test(x))) expect(e, e.slice(0, 20)).toMatch(BUY);
  });
});

describe("금액을 말하지 않는 것 (가이드 2·4·5·6장)", () => {
  const noYen = (e: string) => numberTokens(e).filter((t) => /엔$/.test(t));
  it.each([
    // 계단 요금은 대표의 답(2026-12-02, 게시글 1364 의 표)으로 금액이 있다 → 아래의 따로 된 시험. 시외·주차·긴급 회수는 개별 견적 그대로
    // 대표의 결정 (2026-12-02): 가이드 1장의 「제휴 2년+후기는 임의 계산하지 않음」 을 바꿨다 → 1년 × 1.5 (57,000엔)
    ["제휴 2년+후기 (대표 12/02: 1년 × 1.5)", "가전렌탈 2년의", /후기 조건을 적용받으면 57,000엔\(세금 포함 62,700엔\)[^.]*2년 요금은 1년 금액의 1\.5배입니다/],
    // 대표의 결정 (2026-12-02)이 가이드 3장을 바꿨다: 2년 = 1년 × 1.5 (150%), 상담 품목은 2년도 상담
    ["추가렌탈·가구의 2년 (대표 12/02: 1년 × 1.5)", "추가렌탈·가구렌탈의 2년 렌탈 요금은", /1년 안내 기준 금액의 1\.5배이며, 에어컨처럼 금액이 상담인 품목은 2년도 상담/],
    ["승인 후 취소·수수료·환불·중도 해약 (6장)", "승인 후 취소", /승인 후 취소, 취소 수수료, 환불, 중도 해약, 위약금은 정해진 금액이 없어 담당자가 확인한 뒤 안내/],
    ["렌탈 후 구매 (대표 12/02: 중고 시세 80~90%·자전거 1년 렌탈 가격, 최종 금액은 담당자 확인)", "구매를 원하시면", /최종 구매 금액과 소유권이 넘어가는 시점을 담당자가 확인 후 안내/],
    ["연체료 (게시글의 1개월 10%, 청구 금액은 담당자 확인. fix/cafe-service)", "연체료", /초기 렌탈 금액의 10%이며, 실제 청구 금액은 담당자가 확인 후 안내/],
    ["중고 3종 세트 (5장)", "3종 세트 판매(", /확인한 뒤 금액을 안내/],
    ["에어컨 청소 (5장)", "에어컨 청소는", /확인한 뒤 금액을 안내/],
    ["세탁기 청소·퇴실 청소 (5장)", "세탁기 청소·청소 세트", /예전 행사 요금으로 안내하지 않습니다/],
    ["에어컨 설치·탈거 (5장)", "에어컨 기본 설치·탈거는", /확인한 뒤 금액을 안내/],
  ])("%s", (_name, key, phrase) => {
    const e = entry(key);
    expect(e).toMatch(phrase);
    if (key !== "가전렌탈 2년의") expect(noYen(e), key).toEqual([]);
  });

  it("2년 줄의 금액은 가이드 1장의 4 금액 + 제휴 2년+후기 (1년 × 1.5, 대표 12/02)", () => {
    const fr = baseOf("제휴+후기 1년")[0] * 1.5;
    const want = [...["비제휴 2년", "제휴 2년"].flatMap((k) => baseOf(k)), fr, Math.round(fr * 1.1)].sort();
    expect(noYen(entry("가전렌탈 2년의")).map((t) => Number(t.replace(/엔$/, ""))).sort()).toEqual(want);
  });

  it("할인을 두 번 빼지 않는다 (2장): 제휴 금액에서 5,000엔을 다시 빼지 않고, 38,000엔에서 더 빼지 않는다고 적는다", () => {
    const e = entry("제휴 지원");
    expect(e).toContain("제휴 혜택이 이미 들어간 금액이므로 제휴 지원 5,000엔을 다시 빼지 않으며");
    expect(e).toContain("따로 더 빼지 않습니다");
    // 45,000-5,000·40,000-5,000·38,000-… 같은 계산한 금액이 FAQ 에 없다
    const all = new Set(numberTokens(faqForPrompt(FAQ)));
    // 57,000엔은 제휴+후기 2년 (38,000 × 1.5, 대표 12/02) 으로 가전렌탈 2년의 줄에만 있다
    for (const n of ["35000엔", "33000엔", "31000엔", "55000엔"]) expect(all.has(n), n).toBe(false);
    expect(ENTRIES.filter((x) => x.includes("57,000엔")).map((x) => x.startsWith("가전렌탈 2년의"))).toEqual([true]);
  });

  it("계단 요금은 대표의 답(2026-12-02, 게시글 1364 의 표): 2층 2,000엔·3~4층 3,000엔·5층 4,000엔, 시외·주차·긴급 회수는 개별 견적", () => {
    const e = entry("개별 견적으로 안내드리니");
    expect(noYen(e).sort()).toEqual(["2000엔", "3000엔", "4000엔"]);
    expect(e).toContain("2층 2,000엔, 3~4층 3,000엔, 5층 4,000엔 추가");
    expect(e).toContain("엘리베이터가 2층부터 있는 맨션은 2층 요금");
    expect(e).toMatch(/시외·주차 거리·긴급 회수의 추가 비용은 정해진 표가 없어[^.]*개별 견적으로 안내/);
  });
});

describe("품목을 말하지 않은 가격 물음 → 「가격 안내:」 줄 (AI 를 거치지 않는다)", () => {
  const OVERVIEW = ENTRIES.find((e) => e.startsWith(PRICE_OVERVIEW_PREFIX))!;

  it("「가격 안내:」 줄은 하나, 가이드 7장의 「가격 문의」 의 세 금액(세금 포함)·포함 내용·별도 안내가 있다", () => {
    expect(ENTRIES.filter((e) => e.startsWith(PRICE_OVERVIEW_PREFIX))).toHaveLength(1);
    const three = A.priceInquiry.map(yen);
    expect(three).toHaveLength(3); // 비제휴·제휴·제휴+후기 (값은 가이드 7장에서 읽는다)
    for (const y of three) expect(OVERVIEW).toContain(y);
    expect(OVERVIEW).toContain("세금 포함");
    expect(OVERVIEW).toContain("기본 선택 가전과 배송·설치·회수가 포함");
    expect(OVERVIEW).toContain("추가품과 시외·계단 등 현장 조건은 별도로 안내");
    expect(OVERVIEW.length).toBeLessThan(MAX_ANSWER_CHARS); // 카카오 simpleText 1000자
    expect(checkAnswer(OVERVIEW, FAQ)).toEqual({ ok: true, text: OVERVIEW });
  });

  it.each(["가격이 얼마예요?", "얼마예요", "요금", "요금이 어떻게 되나요?", "가격 얼마예요", "가격 알려주세요", "렌탈비 얼마예요?", "얼마 정도예요?", "혹시 가격이 어떻게 돼요?",
    // N2 의 결정: 낱말만·서술이 붙은 물음은 이 길 (FAQ 의 메모)
    "가격", "가격은 얼마예요?", "가격이 얼마인가요?", "얼마요?", "얼마죠?"])(
    "「%s」 는 품목 없는 가격 물음",
    (q) => expect(isGenericPriceQuestion(q)).toBe(true),
  );
  it.each(["싱글침대 가격", "1년 렌탈 얼마예요?", "계단 5층 추가비 얼마?", "승인 후 취소 수수료?", "에어컨 청소 얼마예요?", "요", "안녕하세요", "가격 깎아 주세요", "2년은 얼마예요?",
    // REVIEW-kakao-faq L1: 앞의 말을 받는 물음 (다른 서비스의 값을 묻는 것일 수 있다)
    "그럼 얼마예요?", "그러면 비용은요?", "가격도 얼마예요", "가격은요?", "요금은?", "근데 얼마예요?", "그렇다면 가격이 어떻게 돼요?",
    // REVIEW-kakao-faq-2 N2: 값의 낱말 + 토씨(이·가·은·는·도)만인 물음, 「는요」 의 지킴
    "가격이요?", "비용이요?", "요금이요", "금액은요?", "렌탈비는요?", "가격표는요?", "요금표가요?", "혹시 비용은요?", "가격도요?"])(
    "「%s」 는 아니다 (AI 가 고른다)",
    (q) => expect(isGenericPriceQuestion(q)).toBe(false),
  );

  it("「에어컨 청소 해요?」 다음의 「그럼 얼마예요?」 는 보통 길 (AI 가 고른다. 0 이면 넘기는 글, 1년 렌탈의 값을 내지 않는다)", async () => {
    const f = await startFakeLlm(() => ({ content: "0" }));
    closers.push(f.close);
    const r = await selectFaqReply("그럼 얼마예요?", { llm: { baseUrl: f.baseUrl, model: "m", apiKey: null, timeoutMs: 2000 }, faq: () => FAQ });
    expect(r).toEqual({ kind: "handoff", text: HANDOFF_TEXT, reason: "NO_MATCH" });
    expect(f.requests).toHaveLength(1);
  });

  it("「가격이 얼마예요?」 → 가격 안내 줄 그대로, AI 요청은 0", async () => {
    const f = await startFakeLlm(() => ({ content: "0" }));
    closers.push(f.close);
    const r = await selectFaqReply("가격이 얼마예요?", { llm: { baseUrl: f.baseUrl, model: "m", apiKey: null, timeoutMs: 2000 }, faq: () => FAQ });
    expect(r).toEqual({ kind: "answer", text: OVERVIEW });
    expect(f.requests).toHaveLength(0);
  });

  it("AI 설정이 없어도(3090 이 꺼져 있어도) 가격 안내 줄로 답한다. 다른 물음은 지금처럼 NOT_CONFIGURED", async () => {
    expect(await selectFaqReply("요금", { llm: null, faq: () => FAQ })).toEqual({ kind: "answer", text: OVERVIEW });
    expect(await selectFaqReply("싱글침대 가격", { llm: null, faq: () => FAQ })).toEqual({ kind: "error", error: "NOT_CONFIGURED" });
  });

  it("FAQ 에서 「가격 안내:」 줄을 지우면 지금까지처럼 AI 가 고른다 (0 → 넘기는 글)", async () => {
    const f = await startFakeLlm(() => ({ content: "0" }));
    closers.push(f.close);
    const without = FAQ.split("\n").filter((l) => !l.startsWith(`- ${PRICE_OVERVIEW_PREFIX}`)).join("\n");
    const r = await selectFaqReply("가격이 얼마예요?", { llm: { baseUrl: f.baseUrl, model: "m", apiKey: null, timeoutMs: 2000 }, faq: () => without });
    expect(r).toEqual({ kind: "handoff", text: HANDOFF_TEXT, reason: "NO_MATCH" });
    expect(f.requests).toHaveLength(1);
  });

  it("「가격 안내:」 줄이 출구 검사에 걸리면(FAQ 에 잘못 적음) 그대로 보내지 않고 보통 길로", async () => {
    const f = await startFakeLlm(() => ({ content: "0" }));
    closers.push(f.close);
    const broken = "- 가격 안내: 신청서 {{APPLY_URL} 를 보세요.\n- 다른 줄입니다.";
    const r = await selectFaqReply("가격이 얼마예요?", { llm: { baseUrl: f.baseUrl, model: "m", apiKey: null, timeoutMs: 2000 }, faq: () => broken });
    expect(r).toEqual({ kind: "handoff", text: HANDOFF_TEXT, reason: "NO_MATCH" });
  });

  it("사람을 찾는 말은 보통 길로 가고, AI 설정이 없으면 error", async () => {
    expect(await selectFaqReply("가격 알려 주세요 상담원 연결", { llm: null, faq: () => FAQ })).toMatchObject({ kind: "error", error: "NOT_CONFIGURED" });
  });

  it("카카오 스킬: 「가격이 얼마예요?」 → 가격 안내 줄 (AI 가 늦어도 4초를 기다리지 않는다)", async () => {
    const f = await startFakeLlm(() => ({ hang: true }));
    closers.push(f.close);
    const SECRET = "test-only-skill-secret-0123456789";
    const config = kakaoConfigFromEnv({ KAKAO_SKILL_ENABLED: "true", KAKAO_SKILL_SECRET: SECRET });
    const d: KakaoDeps = {
      config,
      reply: { llm: { baseUrl: f.baseUrl, model: "m", apiKey: null, timeoutMs: 2000 }, faq: () => FAQ },
      limiter: new RateLimiter(10, 60_000),
      deadlineMs: 4000,
      postCallback: async () => {},
    };
    const t0 = Date.now();
    const r = await handleKakaoSkill({ secretHeader: SECRET, body: JSON.stringify({ userRequest: { utterance: "가격이 얼마예요?", user: { id: "u1" } } }) }, d);
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(r).toEqual({ status: 200, json: { version: "2.0", template: { outputs: [{ simpleText: { text: OVERVIEW } }] } } });
    expect(f.requests).toHaveLength(0);
  });
});

describe("품목이 있는 물음: 질문을 보는 가짜 AI 가 고르면 금액이 있는/없는 답", () => {
  /** 손님 글 → 고를 FAQ 줄 (가짜 AI 는 이 규칙으로 번호를 고른다. 맞는 규칙이 없으면 0) */
  const RULES: [RegExp, RegExp][] = [
    [/1년\s*렌탈/, /^가전렌탈 1년의/],
    [/싱글\s*침대/, /^침대 렌탈\(1년\)의/],
    [/계단|층/, /개별 견적으로 안내드리니/],
    [/취소|수수료/, /^신청서로 신청하신 뒤 클린케어가 승인하기 전의 취소/],
  ];
  async function ask(q: string, pickZero = false) {
    const f = await startFakeLlm((r: FakeRequest) => {
      const sys = String(r.body?.messages?.[0]?.content ?? "");
      const user = String(r.body?.messages?.[1]?.content ?? "");
      if (!sys.startsWith(SELECT_MARKER) || pickZero) return { content: "0" };
      const rule = RULES.find(([qr]) => qr.test(user));
      const line = rule && sys.split("\n").find((l) => /^\d+\. /.test(l) && rule[1].test(l.replace(/^\d+\. /, "")));
      return { content: line ? line.split(".")[0] : "0" };
    });
    closers.push(f.close);
    const r = await selectFaqReply(q, { llm: { baseUrl: f.baseUrl, model: "m", apiKey: null, timeoutMs: 2000 }, faq: () => FAQ });
    return { r, f };
  }
  const yenOf = (t: string) => numberTokens(t).filter((x) => /엔$/.test(x));

  it("「1년 렌탈 얼마예요?」 → 1년 줄 (가이드 1장의 세금 별도·포함 금액)", async () => {
    const { r, f } = await ask("1년 렌탈 얼마예요?");
    expect(f.requests).toHaveLength(1);
    expect(r.kind).toBe("answer");
    const t = r.kind === "answer" ? r.text : "";
    for (const k of ["비제휴 1년", "제휴 1년", "제휴+후기 1년"]) for (const n of baseOf(k)) expect(t).toContain(yen(n));
  });

  it("「싱글침대 가격」 → 침대 줄 (가이드의 싱글침대 금액)", async () => {
    const { r } = await ask("싱글침대 가격");
    expect(r.kind).toBe("answer");
    expect(r.kind === "answer" && r.text).toContain(`싱글침대(프레임 또는 스노코) ${yen(rowYen("싱글침대")[0])}`);
  });

  // fix/cafe-service (대표 12/02): 계단은 금액이 생겼다 → 「5층 4,000엔」 (아래). 취소 수수료는 그대로 금액 없음
  it("「계단 5층 추가비 얼마?」 → 계단 줄 (5층 4,000엔)", async () => {
    const { r } = await ask("계단 5층 추가비 얼마?");
    expect(r.kind === "answer" && r.text).toContain("5층 4,000엔");
  });
  it.each([["승인 후 취소 수수료?", "담당자가 확인한 뒤 안내"]])(
    "「%s」 → 금액을 말하지 않는 줄 (「%s」)",
    async (q, phrase) => {
      const { r } = await ask(q);
      expect(r.kind).toBe("answer");
      const t = r.kind === "answer" ? r.text : "";
      expect(t).toContain(phrase);
      expect(yenOf(t)).toEqual([]);
    },
  );

  it.each(["계단 5층 추가비 얼마?", "승인 후 취소 수수료?"])("「%s」 에 AI 가 0 을 고르면 넘기는 글 (금액 없음)", async (q) => {
    const { r } = await ask(q, true);
    expect(r).toEqual({ kind: "handoff", text: HANDOFF_TEXT, reason: "NO_MATCH" });
  });
});
