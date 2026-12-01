import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { handleKakaoSkill, type KakaoDeps } from "../src/lib/ai/kakao";
import { faqEntries, SELECT_MARKER, type FaqPick } from "../src/lib/ai/faq-select";
import { CONSULT_SENTENCE, CONSULT_TOTAL_NOTE, readCombo, TAX_NOTE, UNIT_ONLY_NOTE } from "../src/lib/ai/combo";
import { isItemListEntry, itemCatalog, itemPriceLines, ITEM_PRICES_MARK } from "../src/lib/ai/item-prices";
import { LIST_MAX, readItemsAsk } from "../src/lib/ai/items";
import { FAQ_GEN_MARKER, kakaoReply, type KakaoStep } from "../src/lib/ai/kakao-reply";
import { APPLY_URL_FALLBACK, faqForPrompt, fillFaq, numberTokens } from "../src/lib/ai/knowledge";
import { checkAnswer, HANDOFF_TEXT } from "../src/lib/ai/policy";
import { RateLimiter } from "../src/lib/ai/rate-limit";
import type { ReplyDeps } from "../src/lib/ai/reply";
import { loadOptions } from "../src/lib/config";
import { DEFAULT_PRICES } from "../src/lib/estimate";
import { isJudge, startFakeLlm, type FakeReply, type FakeRequest } from "./fake-llm";

/**
 * fix/ai-items (대표 12/02): 챗봇이 "가구 렌탈 2,000엔~26,000엔" 처럼 폭만 말하지 않고, 품목마다의 값을 안내한다.
 * FAQ 는 저장소의 content/ai/faq-ko.md ({{ITEM_PRICES}} 를 값의 표로 채운다). AI 는 모두 테스트 안의 가짜 서버 (127.0.0.1).
 * 손님의 값·시트·캘린더는 쓰지 않는다.
 */
const ROOT = path.resolve(import.meta.dirname, "..");
const RAW = readFileSync(path.join(ROOT, "content/ai/faq-ko.md"), "utf8");
const APPLY = "https://cleancare.package-lab.com/apply";
const FAQ = fillFaq(RAW, APPLY);
const FAQ_NO_URL = fillFaq(RAW, null);
const SECRET = "test-only-skill-secret-0123456789";
const RANGE_RE = /2,000엔부터 26,000엔까지|2,000엔~26,000엔/;

/**
 * 대표의 표 (12/02, 추가렌탈, 1년, 세금 별도). 코드에서 읽지 않고 손으로 옮겨 적은 독립된 기대값.
 * null = 상담 (에어컨). 추가렌탈[자유] 는 품목이 아니라 글 칸 (신청서의 "그 밖의 추가 가전")
 */
const BOSS_TABLE: [string, number | null][] = [
  ["청소기", 4000], ["멀티탭", 500], ["선풍기", 4000], ["전등", 4000], ["전기포트", 1500], ["서큘레이터", 4000], ["드라이기", 2000],
  ["스팀가습기", 4000], ["공유기", 5000], ["토스터", 3000], ["오븐", 7000], ["에어컨", null], ["가스렌지", 12000], ["인덕션", 12000],
  ["다리미", 3000], ["제습기 (6조)", 6000], ["의류건조 제습기", 12000], ["모니터 (21인치)", 10000], ["히터", 4000], ["에어프라이어", 5000],
  ["TV (32인치)", 17000], ["고대기", 3000], ["오일히터", 8000],
];
/** 가구 (지금의 FAQ 의 값. fix/faq-prices 의 표와 같은 것을 손으로) */
const FURNITURE_TABLE: [string, number][] = [
  ["침대 프레임+매트리스+커버 (싱글)", 16000], ["침대 프레임+매트리스+커버 (세미더블)", 26000], ["전기담요 (싱글용)", 5000], ["전기담요 (세미더블용)", 6000],
  ["책상+의자 세트 (100 사이즈)", 8000], ["책상+의자 세트 (120 사이즈)", 10000], ["전용 의자 방석", 1000], ["침대 밑 수납함", 2000],
  ["좌식 책상·의자", 5000], ["TV 다이", 3000], ["3단 수납장", 3000], ["옷걸이", 3000], ["커텐", 5000],
];
const opts = loadOptions();
const extraGroup = opts.addonGroups.find((g) => g.id === "extra_rental")!;
const furnitureGroup = opts.addonGroups.find((g) => g.id === "furniture")!;
const moneyOf = (t: string) => numberTokens(t).filter((x) => x.endsWith("엔"));

describe("1. 대표의 표 (12/02) = 코드의 값 (estimate.ts DEFAULT_PRICES · 신청서의 품목)", () => {
  it("추가렌탈: 대표의 표의 23 품목 (+ 자유 칸) 이 신청서에 같은 이름으로 있고, 값이 같다", () => {
    expect(extraGroup.items.map((x) => x.label).sort()).toEqual(BOSS_TABLE.map(([n]) => n).sort());
    for (const [name, price] of BOSS_TABLE) {
      const it = extraGroup.items.find((x) => x.label === name)!;
      expect(DEFAULT_PRICES.addons[it.id] ?? null, name).toBe(price);
    }
    // 추가렌탈[자유]: 신청서의 글 칸 (견적 초안은 0엔 + 확인)
    expect(extraGroup.textField).toBe("extraAppliances");
  });
  it("가구: 신청서의 품목과 값", () => {
    expect(furnitureGroup.items.map((x) => [x.label, DEFAULT_PRICES.addons[x.id]])).toEqual(FURNITURE_TABLE);
  });
});

describe("2. FAQ 의 품목 목록 ({{ITEM_PRICES}} → 값의 표에서 만든 두 줄)", () => {
  const lists = faqEntries(FAQ).filter(isItemListEntry);
  it("FAQ 파일에는 자리만 있고 (값을 손으로 적지 않는다), 채운 FAQ 에는 목록 두 줄", () => {
    expect(RAW).toContain(ITEM_PRICES_MARK);
    expect(faqForPrompt(RAW)).not.toContain("추가렌탈 목록:");
    expect(lists).toHaveLength(2);
    expect(lists[0].startsWith("추가렌탈 목록: 추가렌탈(1년, 1개)의 안내 기준 금액은 ")).toBe(true);
    expect(lists[1].startsWith("가구렌탈 목록: 가구렌탈(1년, 1개·1세트)의 안내 기준 금액은 ")).toBe(true);
    expect(lists).toEqual(itemPriceLines().map((l) => l.replace(/^- /, "")));
  });
  it("추가렌탈 목록의 품목·값 = 대표의 표 (독립된 기대값), 에어컨은 「상담」", () => {
    for (const [name, price] of BOSS_TABLE) expect(lists[0], name).toContain(price === null ? `${name} 상담` : `${name} ${price.toLocaleString("en-US")}엔`);
    expect(moneyOf(lists[0]).sort()).toEqual(BOSS_TABLE.flatMap(([, p]) => (p === null ? [] : [`${p}엔`])).sort());
  });
  it("가구렌탈 목록의 품목·값 (전기담요·방석은 함께 고를 품목을 적는다)", () => {
    expect(moneyOf(lists[1]).sort()).toEqual(FURNITURE_TABLE.map(([, p]) => `${p}엔`).sort());
    expect(lists[1]).toContain("전기담요 (싱글용, 침대와 함께) 5,000엔");
    expect(lists[1]).toContain("전용 의자 방석 (책상+의자 세트와 함께) 1,000엔");
    expect(lists[1]).toContain("가전렌탈과 함께 신청하실 때만");
  });
  it("두 줄 모두 세금 별도·상담 확정의 한마디로 끝나고, 출구 검사를 그대로 지난다", () => {
    for (const l of lists) {
      expect(l.endsWith(TAX_NOTE)).toBe(true);
      expect(checkAnswer(l, FAQ)).toEqual({ ok: true, text: l });
    }
  });
  it("사내 자료의 전문은 넣지 않는다 (목록의 두 줄은 품목·1개 값·세금 별도뿐: 구매가·원가·2년 값 없음)", () => {
    for (const l of lists) expect(l).not.toMatch(/원가|매입|구매가|2년|이익|마진/);
  });
});

describe("3. readItemsAsk: 목록·품목 하나·목록에 없는 것", () => {
  it.each(["가구 렌탈 얼마예요?", "가구 뭐 있어요?", "가구렌탈 가격 알려주세요", "가구 렌탈 가격이 어떻게 되나요?", "혹시 가구 종류 뭐뭐 있어요?"])("가구 목록: %s", (q) => {
    const a = readItemsAsk(q, FAQ, APPLY)!;
    expect(a.kind).toBe("list");
    expect(a.text).not.toMatch(RANGE_RE); // 폭만으로 끝나지 않는다
    const lines = a.text.split("\n");
    const items = lines.filter((l) => l.startsWith("· "));
    expect(items.length).toBeLessThanOrEqual(LIST_MAX);
    for (const k of ["(싱글) 16,000엔", "(세미더블) 26,000엔", "(100 사이즈) 8,000엔", "(120 사이즈) 10,000엔", "침대 밑 수납함 2,000엔", "커텐 5,000엔"]) expect(items.some((l) => l.includes(k)), k).toBe(true);
    // 13 품목 > LIST_MAX → 전체 목록은 신청서 링크
    expect(a.text).toContain(`전체 목록은 신청서에서 확인하실 수 있습니다. 신청서는 ${APPLY} 에서 적어 주세요.`);
    expect(lines.at(-1)).toBe(TAX_NOTE);
    expect(a.text).toContain("가전렌탈과 함께 신청하실 때만");
  });

  it.each(["추가렌탈 뭐 있어요?", "추가 렌탈 얼마예요?", "추가 가전 가격 알려주세요", "추가가전 목록 보여주세요", "추가품 뭐 빌릴 수 있어요?"])("추가렌탈 목록: %s", (q) => {
    const a = readItemsAsk(q, FAQ, APPLY)!;
    expect(a.kind).toBe("list");
    const items = a.text.split("\n").filter((l) => l.startsWith("· "));
    expect(items).toEqual(["청소기 4,000엔", "선풍기 4,000엔", "히터 4,000엔", "전기포트 1,500엔", "드라이기 2,000엔", "전등 4,000엔", "서큘레이터 4,000엔", "공유기 5,000엔", "TV (32인치) 17,000엔", "에어컨 상담"].map((x) => `· ${x}`));
    expect(a.text).toContain(`신청서는 ${APPLY} 에서 적어 주세요.`);
    expect(a.text.endsWith(TAX_NOTE)).toBe(true);
    // 보여 준 값은 모두 대표의 표의 값
    for (const l of items) {
      const [name, p] = [l.slice(2).replace(/ (\d[\d,]*엔|상담)$/, ""), /(\d[\d,]*)엔$/.exec(l)?.[1]];
      expect(BOSS_TABLE.find(([n]) => n === name)?.[1], l).toBe(p ? Number(p.replace(/,/g, "")) : null);
    }
  });

  it("공개 주소가 없으면 링크 대신 「신청서 링크는 카카오톡 채팅으로 보내 드립니다」", () => {
    const a = readItemsAsk("추가렌탈 뭐 있어요?", FAQ_NO_URL, null)!;
    expect(a.text).toContain(`전체 목록은 신청서에서 확인하실 수 있습니다. ${APPLY_URL_FALLBACK}`);
    expect(a.text).not.toContain("https://");
  });

  it.each([
    ["TV 빌리면 얼마?", "TV (32인치) 렌탈의 안내 기준 금액(1년)은 1개 17,000엔입니다."],
    ["티비 얼마예요?", "TV (32인치) 렌탈의 안내 기준 금액(1년)은 1개 17,000엔입니다."],
    ["제습기 6조 얼마예요?", "제습기 (6조) 렌탈의 안내 기준 금액(1년)은 1개 6,000엔입니다."],
    ["오일히터 가격", "오일히터 렌탈의 안내 기준 금액(1년)은 1개 8,000엔입니다."],
    ["모니터는요?", "모니터 (21인치) 렌탈의 안내 기준 금액(1년)은 1개 10,000엔입니다."],
    ["커튼 렌탈 얼마예요?", "커텐 렌탈의 안내 기준 금액(1년)은 1개 5,000엔입니다."],
    ["청소기 추가하면 얼마예요?", "청소기 렌탈의 안내 기준 금액(1년)은 1개 4,000엔입니다. 기본렌탈·희망렌탈에서 고르신 품목과 겹치는지는 담당자가 확인 후 안내드리겠습니다."],
  ])("품목 하나: %s", (q, head) => {
    const a = readItemsAsk(q, FAQ, APPLY)!;
    expect(a).toEqual({ kind: "one", text: `${head} ${TAX_NOTE}` });
  });

  it.each(["에어컨은요?", "에어컨 렌탈 얼마예요?", "에어컨도 빌릴 수 있어요?"])("에어컨: 값을 말하지 않고 상담 — %s", (q) => {
    const a = readItemsAsk(q, FAQ, APPLY)!;
    expect(a.kind).toBe("one");
    expect(a.text.startsWith("에어컨 렌탈은 금액이 정해져 있지 않아 상담으로 안내드리며")).toBe(true);
    expect(moneyOf(a.text)).toEqual([]);
  });

  it.each([
    ["냉장고 추가로 하나 더", "냉장고는 기본렌탈에서 고르는 품목이며, 같은 품목을 하나 더 빌리는 것은 추가렌탈 목록에 없어 담당자가 확인 후 안내드리겠습니다."],
    ["세탁기 한 대 더 필요해요", "세탁기는 기본렌탈에서 고르는 품목이며, 같은 품목을 하나 더 빌리는 것은 추가렌탈 목록에 없어 담당자가 확인 후 안내드리겠습니다."],
    ["노트북 빌려요?", `노트북은 추가렌탈·가구렌탈 목록에 없어 담당자가 확인 후 안내드리겠습니다. 추가렌탈·가구렌탈의 품목과 금액은 신청서에서 확인하실 수 있습니다. 신청서는 ${APPLY} 에서 적어 주세요.`],
    ["소파도 렌탈 되나요?", `소파는 추가렌탈·가구렌탈 목록에 없어 담당자가 확인 후 안내드리겠습니다. 추가렌탈·가구렌탈의 품목과 금액은 신청서에서 확인하실 수 있습니다. 신청서는 ${APPLY} 에서 적어 주세요.`],
  ])("목록에 없는 것: 값을 말하지 않는다 — %s", (q, text) => {
    const a = readItemsAsk(q, FAQ, APPLY)!;
    expect(a).toEqual({ kind: "not_listed", text });
    expect(moneyOf(a.text)).toEqual([]);
  });

  it.each([
    ["가구만 빌릴 수 있나요?", "가구만 따로의 줄 (지금의 길)"],
    ["가구 2년은 얼마예요?", "2년 (값이 없음)"],
    ["에어컨 청소 얼마예요?", "에어컨 청소 (렌탈이 아님)"],
    ["에어컨 설치 가능해요?", "에어컨 설치"],
    ["청소기 무선도 있어요?", "값이 아닌 물음"],
    ["냉장고 용량은요?", "용량"],
    ["냉장고 빌리면 얼마예요?", "기본렌탈 (하나 더가 아님)"],
    ["냉장고 대신 원도어 돼요?", "바꾸는 물음"],
    ["스마트TV 얼마예요?", "스마트TV (값이 상담·지금의 TV 줄)"],
    ["침대 얼마예요?", "싱글·세미더블을 모름 (지금의 침대 줄)"],
    ["얼마예요?", "품목 없는 가격 물음 (가격 안내 줄)"],
    ["가구", "물음이 아님"],
    ["내일 도쿄 날씨 어때요?", "관계없는 이야기"],
    ["노트북으로 신청서 써도 돼요?", "빌리는 물음이 아님"],
  ])("지금의 길로 (null): %s (%s)", (q) => {
    expect(readItemsAsk(q, FAQ, APPLY)).toBeNull();
  });

  it("FAQ 에서 {{ITEM_PRICES}} 를 지우면 (목록의 줄이 없으면) 답하지 않는다", () => {
    const faq = fillFaq(RAW.replaceAll(ITEM_PRICES_MARK, ""), APPLY);
    for (const q of ["가구 렌탈 얼마예요?", "TV 빌리면 얼마?", "노트북 빌려요?"]) expect(readItemsAsk(q, faq, APPLY), q).toBeNull();
  });
});

describe("3-2. 여러 품목 (combo 의 결정을 대표의 표의 모든 품목에)", () => {
  it.each(extraGroup.items.map((x) => [x.label, x.id]))("%s 하나랑 전등 하나 → combo 가 읽는다", (label, id) => {
    const c = readCombo(`${label} 하나랑 전등 하나 빌리면 얼마예요?`, FAQ);
    expect(c, label).not.toBeNull();
    expect(c!.items.map((x) => x.id)).toContain(id);
  });

  it("「TV랑 오븐 빌리면 얼마예요?」 → 품목마다의 값과 합계 (exact)", () => {
    const c = readCombo("TV랑 오븐 빌리면 얼마예요?", FAQ)!;
    expect(c.mode).toBe("exact");
    expect(c.text).toContain("TV (32인치) 17,000엔 × 1개 = 17,000엔, 오븐 7,000엔 × 1개 = 7,000엔, 합계 24,000엔");
    expect(c.totals).toEqual(["24000엔"]);
    expect(c.text.endsWith(TAX_NOTE)).toBe(true);
  });

  it("「전기포트 2개랑 토스터」 → 개수가 애매 (토스터의 수가 없음): 1개 값만, 합계는 상담", () => {
    for (const q of ["전기포트 2개랑 토스터", "전기포트 2개랑 토스터 얼마예요?"]) {
      const c = readCombo(q, FAQ)!;
      expect(c.mode, q).toBe("unit_only");
      expect(c.text).toContain("전기포트 1,500엔, 토스터 3,000엔");
      expect(c.text).toContain(UNIT_ONLY_NOTE);
      expect(c.text).not.toContain("합계 ");
      expect(c.totals).toEqual([]);
    }
  });

  it("「전기포트 2개랑 토스터 1개 얼마예요?」 → 개수가 틀림없으면 신청서의 상한 (전기포트는 1개까지) 을 안내", () => {
    const c = readCombo("전기포트 2개랑 토스터 1개 얼마예요?", FAQ)!;
    expect(c.mode).toBe("limit");
    expect(c.text).toContain("전기포트는 신청서에서 1개부터 최대 1개까지 고르실 수 있으며, 안내 기준 금액(1년)은 1개 1,500엔입니다.");
    expect(c.totals).toEqual([]);
  });
  it("「전기포트 1개랑 토스터 1개 얼마예요?」 → 틀림없고 상한 안이면 합계 4,500엔", () => {
    const c = readCombo("전기포트 1개랑 토스터 1개 얼마예요?", FAQ)!;
    expect(c.mode).toBe("exact");
    expect(c.totals).toEqual(["4500엔"]);
  });

  it("에어컨이 들어가면 합계를 말하지 않는다 (값이 있는 품목의 1개 값 + 에어컨은 상담)", () => {
    for (const q of ["에어컨이랑 TV 2대 얼마예요?", "에어컨 하나랑 전등 하나 얼마예요?", "에어컨이랑 전등 하나 얼마예요?"]) {
      const c = readCombo(q, FAQ)!;
      expect(c.mode, q).toBe("unit_only");
      expect(c.text).toContain(CONSULT_SENTENCE);
      expect(c.text).toContain(CONSULT_TOTAL_NOTE);
      expect(c.totals).toEqual([]);
      expect(c.note).toBe(CONSULT_TOTAL_NOTE);
    }
  });

  it("에어컨 하나만 (개수 없이) 은 품목 하나의 길 (combo 가 아님)", () => {
    expect(readCombo("에어컨은요?", FAQ)).toBeNull();
    expect(readCombo("에어컨 얼마예요?", FAQ)).toBeNull();
  });

  it("신청서의 상한 (qtyMax): TV 는 1대까지 → 3대는 계산하지 않고 안내", () => {
    const c = readCombo("TV 3대 빌리면?", FAQ)!;
    expect(c.mode).toBe("limit");
    expect(c.text).toContain("TV (32인치)는 신청서에서 1개부터 최대 1개까지 고르실 수 있으며, 안내 기준 금액(1년)은 1개 17,000엔입니다.");
  });

  it("「6조」·「21인치」·「32인치」 는 개수가 아니라 크기", () => {
    const c = readCombo("제습기 6조 2개랑 모니터 21인치 1개 얼마예요?", FAQ)!;
    expect(c.mode).toBe("exact");
    expect(c.items.map((x) => [x.id, x.qty])).toEqual([["dehumidifier_6", 2], ["monitor21", 1]]);
    expect(c.totals).toEqual(["22000엔"]);
    expect(readCombo("TV 32인치 하나랑 전등 하나 얼마예요?", FAQ)!.totals).toEqual(["21000엔"]);
  });

  it("「스마트TV」·「TV 다이」 는 TV (32인치) 가 아니다", () => {
    expect(readCombo("스마트TV 하나랑 전등 하나 얼마예요?", FAQ)).toBeNull();
    expect(readCombo("TV다이 하나랑 전등 하나 얼마예요?", FAQ)!.items.map((x) => x.id)).toEqual(["tv_stand", "light"]);
  });

  it("에어컨 청소·TV 의 NHK 수신료는 렌탈 값의 물음이 아니다", () => {
    expect(readCombo("에어컨 청소랑 전등 하나 얼마예요?", FAQ)).toBeNull();
    expect(readCombo("TV 2대 NHK 수신료 얼마예요?", FAQ)).toBeNull();
  });
});

// ───────── kakaoReply (가짜 AI) ─────────

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
  vi.restoreAllMocks();
});
const sysOf = (q: FakeRequest) => String(q.body?.messages?.[0]?.content ?? "");
const isSelect = (q: FakeRequest) => sysOf(q).startsWith(SELECT_MARKER);
const isGen = (q: FakeRequest) => sysOf(q).startsWith(FAQ_GEN_MARKER);
const kindOf = (q: FakeRequest) => (isSelect(q) ? "select" : isGen(q) ? "gen" : isJudge(q) ? "judge" : "other");
async function fakeAi(pick: FakeReply, gen: FakeReply, judge: FakeReply = { content: "아니요" }) {
  const f = await startFakeLlm((q) => (isSelect(q) ? pick : isGen(q) ? gen : isJudge(q) ? judge : { content: HANDOFF_TEXT }));
  closers.push(f.close);
  return f;
}
const replyDeps = (baseUrl: string | null, over: Partial<ReplyDeps> = {}): ReplyDeps => ({
  llm: baseUrl ? { baseUrl, model: "m", apiKey: null, timeoutMs: 2000 } : null,
  faq: () => FAQ,
  applyUrl: APPLY,
  ...over,
});
async function run(q: string, deps: ReplyDeps) {
  const steps: KakaoStep[] = [];
  const causes: string[] = [];
  let pick: FaqPick | undefined;
  const r = await kakaoReply(q, deps, { onStep: (s) => steps.push(s), onCause: (c) => causes.push(c), onPick: (p) => (pick = p) });
  return { r, steps, causes, pick };
}
const textOf = (r: { kind: string; text?: string }) => (r as { text: string }).text;

describe("4. kakaoReply (가짜 AI)", () => {
  it.each(["가구 렌탈 얼마예요?", "추가렌탈 뭐 있어요?", "TV 빌리면 얼마?", "에어컨은요?", "냉장고 추가로 하나 더", "노트북 빌려요?"])(
    "%s → AI 를 부르지 않고 값의 표의 글 (ai=items)",
    async (q) => {
      const f = await fakeAi({ content: "1" }, { content: "할인해 드릴게요" });
      const { r, steps, pick } = await run(q, replyDeps(f.baseUrl));
      expect(r).toEqual({ kind: "answer", text: readItemsAsk(q, FAQ, APPLY)!.text });
      expect(steps).toEqual(["faq"]);
      expect(pick).toEqual({ shape: "items" });
      expect(f.requests).toHaveLength(0);
    },
  );

  it("AI 가 꺼져 있어도 (llm 없음) 목록·품목 하나는 답한다", async () => {
    const { r } = await run("가구 렌탈 얼마예요?", replyDeps(null));
    expect(textOf(r)).toContain("(싱글) 16,000엔");
  });

  it("사람을 바라는 글·지시를 바꾸려는 글은 이 길로 오지 않는다", async () => {
    const f = await fakeAi({ content: "1" }, { content: "x" });
    const { r } = await run("상담원 연결해 주세요 가구 렌탈 얼마예요?", replyDeps(f.baseUrl));
    expect(r.kind).toBe("handoff");
  });

  it("목록에 없는 것을 AI 가 고르는 길로 보내지 않는다: 「노트북 빌려요?」 의 답에 엔 금액이 없다", async () => {
    const f = await fakeAi({ content: "1" }, { content: "노트북은 5,000엔이에요." });
    const { r } = await run("노트북 빌려요?", replyDeps(f.baseUrl));
    expect(moneyOf(textOf(r))).toEqual([]);
  });

  describe("에어컨이 들어간 여러 품목 (combo unit_only)", () => {
    const Q = "에어컨이랑 TV 2대 얼마예요?";
    it("AI 가 합계를 지어내면 그 문장을 빼고 「에어컨이 들어가므로 합계는 상담」 을 붙인다", async () => {
      const gen = `TV (32인치)는 1개 17,000엔입니다. ${CONSULT_SENTENCE} 합계는 34,000엔입니다. ${TAX_NOTE}`;
      const f = await fakeAi({ content: "1" }, { content: gen });
      const { r } = await run(Q, replyDeps(f.baseUrl));
      expect(textOf(r)).not.toContain("34,000");
      expect(textOf(r)).toContain(CONSULT_TOTAL_NOTE);
      expect(textOf(r)).toContain("17,000엔");
      expect(textOf(r)).toContain(CONSULT_SENTENCE);
      expect(f.requests.map(kindOf)).toEqual(["gen", "judge"]);
    });
    it("AI 가 에어컨을 빠뜨리면 계산한 문장 그대로 (COMBO_UNITS)", async () => {
      const f = await fakeAi({ content: "1" }, { content: `TV (32인치)는 1개 17,000엔입니다. ${TAX_NOTE}` });
      const { r, causes } = await run(Q, replyDeps(f.baseUrl));
      expect(textOf(r)).toBe(readCombo(Q, FAQ)!.text);
      expect(causes.at(-1)).toBe("COMBO_UNITS");
    });
  });

  it("「TV랑 오븐 빌리면 얼마예요?」 → AI 가 계산한 문장을 옮기면 그 답 (합계 24,000엔 검산)", async () => {
    const c = readCombo("TV랑 오븐 빌리면 얼마예요?", FAQ)!;
    const f = await fakeAi({ content: "1" }, { content: c.text });
    const { r, pick } = await run("TV랑 오븐 빌리면 얼마예요?", replyDeps(f.baseUrl));
    expect(textOf(r)).toContain("합계 24,000엔");
    expect(pick).toEqual({ shape: "combo" });
  });

  it("「전기포트 2개랑 토스터」 → AI 가 합계(6,000엔)를 말해도 빼고 1개 값 + 합계는 상담", async () => {
    const f = await fakeAi({ content: "1" }, { content: `전기포트 1,500엔, 토스터 3,000엔이고 합계 6,000엔입니다. ${TAX_NOTE}` });
    const { r } = await run("전기포트 2개랑 토스터", replyDeps(f.baseUrl));
    expect(textOf(r)).not.toContain("6,000");
    expect(textOf(r)).toContain(UNIT_ONLY_NOTE);
  });
});

describe("5. 카카오 스킬의 로그 (손님 글·답은 찍지 않는다)", () => {
  it("목록: ai=items, 로그에 손님 글·품목이 없다", async () => {
    const lines: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...a) => void lines.push(a.map(String).join(" ")));
    vi.spyOn(console, "info").mockImplementation((...a) => void lines.push(a.map(String).join(" ")));
    const f = await fakeAi({ content: "1" }, { content: "x" });
    const d: KakaoDeps = {
      config: { enabled: true, secret: SECRET, callbackHosts: ["bot-api.kakao.com"] },
      reply: replyDeps(f.baseUrl),
      limiter: new RateLimiter(100, 60_000),
      deadlineMs: 2000,
      postCallback: async () => {},
    };
    const res = await handleKakaoSkill({ secretHeader: SECRET, body: JSON.stringify({ userRequest: { utterance: "가구 렌탈 얼마예요?", user: { id: "test-user" } } }) }, d);
    await res.background;
    const line = lines.filter((l) => l.startsWith("kakao skill: reply "));
    expect(line).toHaveLength(1);
    expect(line[0]).toContain("ai=items");
    expect(line[0]).not.toMatch(/가구|침대|16,000/);
    // 답은 줄바꿈을 지닌 채로 카카오에 간다
    expect(JSON.stringify(res.json)).toContain("\\n· 침대 프레임+매트리스+커버 (싱글) 16,000엔");
  });
});

describe("6. 손으로 적은 줄과 값의 표가 어긋나지 않는다", () => {
  it("값의 표의 모든 품목의 값이 손으로 적은 FAQ 의 줄에도 같은 값으로 있다 (어긋나면 대표에게 묻는다)", () => {
    const hand = faqEntries(FAQ).filter((e) => !isItemListEntry(e)).join("\n");
    for (const g of itemCatalog()) {
      for (const it of g.items) {
        if (it.price === null) continue;
        expect(hand.includes(`${it.price.toLocaleString("en-US")}엔`), it.label).toBe(true);
      }
    }
  });
});
