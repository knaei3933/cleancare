import { askedTerm, findItems } from "./combo";
import { EXTENSION_RULES, addonPriceForTerm, addonTermPercent, extensionPercent, extensionPrice, type ExtensionRule } from "../addons";
import { catalogItem, itemCatalog, itemPhrase, ITEM_TAX_NOTE, priceText, type CatalogGroup, type CatalogItem } from "./item-prices";
import { applyUrlSentence, APPLY_URL_FALLBACK, faqForPrompt } from "./knowledge";
import { compactKey } from "./normalize";
import { checkAnswer } from "./policy";
import { DEFAULT_PRICES, termPrices, type PriceSettings } from "../estimate";

/**
 * fix/ai-items (대표 12/02): 추가렌탈·가구렌탈의 값을 물으면 폭("2,000엔~26,000엔")이 아니라 품목마다의 값을 안내한다.
 * AI 를 거치지 않고 서버가 값의 표(item-prices.ts = 신청서·견적과 같은 가격 설정, prices)로 글을 만든다. 3 가지 물음만 (그 밖은 null → 지금의 길):
 * - list: "가구 렌탈 얼마예요?"·"추가렌탈 뭐 있어요?" → 품목과 값의 짧은 목록 (카카오에서 읽기 쉽게 한 줄에 하나).
 *   LIST_MAX 개보다 많으면 자주 찾는 품목 + "전체 목록은 신청서에서" + 신청서 링크
 * - one: "TV 빌리면 얼마?"·"에어컨은요?" → 그 품목의 값 (에어컨은 상담)
 * - not_listed: 목록에 없는 것 ("노트북 빌려요?"·"냉장고 추가로 하나 더") → 값을 말하지 않고 담당자 확인
 * 여러 품목·개수는 combo.ts (readCombo) 가 먼저 본다. 만든 글도 출구 검사(checkAnswer)를 지나야 하며, 걸리면 null (지금의 길로).
 * FAQ 에 목록의 줄({{ITEM_PRICES}} 가 채워진 줄)이 없으면 답하지 않는다 (대표가 그 자리를 지웠을 때).
 * 손님 글은 저장하지도, 로그에 찍지도 않는다.
 */

export type ItemsAsk = { kind: "list" | "one" | "not_listed" | "together" | "term" | "extension"; text: string };

/** 한 목록에 보여 주는 품목의 수 */
export const LIST_MAX = 10;
/** 목록이 길 때 먼저 보여 주는 품목 (자주 묻는 것. 신청서의 차례로 보여 준다) */
const POPULAR: Record<CatalogGroup["id"], string[]> = {
  extra_rental: ["vacuum", "fan", "heater", "kettle", "dryer", "light", "circulator", "router", "tv32", "aircon"],
  furniture: ["bed_single", "bed_semidouble", "desk_100", "desk_120", "underbed_storage", "floor_desk_chair", "shelf_3", "hanger_rack", "curtain", "tv_stand"],
};

const CATEGORY: { id: CatalogGroup["id"]; re: RegExp }[] = [
  { id: "furniture", re: /^(렌탈가구|가구렌탈|가구)/ },
  { id: "extra_rental", re: /^(추가렌탈|추가가전렌탈|추가가전|추가품목|추가품|추가로빌릴수있는것|추가로빌릴수있는거)/ },
];
const LEAD = "(혹시|저기요?|그럼|그러면)?";
const TOPIC = "(은|는|도|이|가|의|좀)?";
const PRICE_WORD = "(가격표|요금표|가격|요금|비용|금액|렌탈비|렌탈료|목록|리스트|품목|종류)";
const ASK_TAIL =
  "(얼마(예요|에요|이에요|인가요|입니까|죠|지요|정도|정도예요|나해요|나하나요|나돼요|나되나요|나요|야)?|뭐(뭐)?(가)?(있어요|있나요|있어|있죠|있습니까|예요|에요|인가요|빌릴수있어요|빌릴수있나요)?|뭘(빌릴수있어요|빌릴수있나요)|무엇(이)?(있나요|있어요|있습니까)|어떤(거|것|게)(가|이)?(있어요|있나요|있습니까)?|어떻게(돼요|되나요|되요|되죠)|(알려|가르쳐|보여)(주세요|줘요|줘|주실래요|주시겠어요)|궁금(해요|합니다|한데요)|있어요|있나요)";
/** 무리(가구·추가렌탈) 뒤에 올 수 있는 글: 값·목록의 물음만 ("가구만 빌릴 수 있나요?"·"가구 2년" 은 아님) */
const LIST_REST_RE = new RegExp(`^(렌탈|대여)?${TOPIC}(${PRICE_WORD}${TOPIC}${ASK_TAIL}?|${ASK_TAIL})요?$`);
/** 품목 하나의 뒤에 올 수 있는 글: 값의 물음 ("TV 빌리면 얼마?") 또는 이름만의 되물음 ("에어컨은요?") */
const ONE_REST_RE = new RegExp(
  `^(추가로|추가)?${TOPIC}(1개|하나|한개|1대|한대)?${TOPIC}(렌탈|대여|추가렌탈|빌리면|빌리려면|빌릴때|빌려요|빌려|빌릴수있어요|빌릴수있나요|추가하면|렌탈하면|대여하면|렌탈은|대여는)?${TOPIC}(${PRICE_WORD}${TOPIC})?(얼마(예요|에요|이에요|인가요|입니까|죠|지요|정도|정도예요|나해요|나하나요|나돼요|나되나요|나요|야)?|있어요|있나요|(알려|가르쳐)(주세요|줘요|줘))?요?$`,
);
const ONE_ASK_RE = /얼마|가격|요금|비용|금액|렌탈비|렌탈료|있어요|있나요|빌려|빌리|빌릴|렌탈|대여|알려|가르쳐/;
const FOLLOW_UP_RE = /^(은|는|도)요?$/;
/** 기간의 말 (askedTerm 이 읽은 것). 목록·품목 하나의 물음의 모양을 볼 때 뺀다 ("가구 2년은 얼마예요?" → "가구 얼마예요?") */
// 뒤의 말은 "짜리·으로·로·이면·면·은·는·도" 만 ("가격" 의 "가" 같은 낱말의 머리를 먹지 않게)
const TERM_WORD_RE = /(1년|2년|일년|이년|한해|두해)(짜리|으로|로|이면|면|은|는|도)?/g;
/** 기간의 말을 뺀 뒤 머리에 남은 "렌탈하면·대여로" 등 ("2년 렌탈하면 추가렌탈 뭐 있어요?") */
const LEFT_HEAD_RE = /^(렌탈|대여)(하면|으로|로|이면|면|은|는)?/;

/** 목록에 없는 것. basic = 기본렌탈의 품목 (하나 더 빌리는 물음일 때만) */
const NOT_LISTED: { word: string; name: string; basic?: boolean }[] = [
  { word: "냉장고", name: "냉장고", basic: true },
  { word: "세탁기", name: "세탁기", basic: true },
  { word: "전자레인지", name: "전자렌지", basic: true },
  { word: "전자렌지", name: "전자렌지", basic: true },
  { word: "밥솥", name: "밥솥", basic: true },
  { word: "노트북", name: "노트북" },
  { word: "컴퓨터", name: "컴퓨터" },
  { word: "데스크탑", name: "데스크탑" },
  { word: "태블릿", name: "태블릿" },
  { word: "아이패드", name: "아이패드" },
  { word: "프린터", name: "프린터" },
  { word: "소파", name: "소파" },
  { word: "식탁", name: "식탁" },
  { word: "냉동고", name: "냉동고" },
  { word: "정수기", name: "정수기" },
  { word: "공기청정기", name: "공기청정기" },
  { word: "비데", name: "비데" },
  { word: "게임기", name: "게임기" },
  { word: "청소로봇", name: "로봇청소기" },
  { word: "로봇청소기", name: "로봇청소기" },
];
/** 기본렌탈의 품목을 "하나 더" 빌리는 물음 */
const MORE_RE = /추가|하나더|한대더|한개더|1대더|1개더|더(필요|빌|렌탈|있|하고|쓰고|받)|두대|두개|2대|2개/;
/** 그 밖의 것을 빌리는 물음 */
const RENT_RE = /빌려|빌리|빌릴|렌탈|대여|추가|있어요|있나요|있습니까|얼마|가격|요금/;
/** 렌탈이 아닌 이야기 (용량·고장·처분·판매 등은 지금의 길: FAQ 에 답이 있다) */
const OTHER_TOPIC_RE = /용량|대신|교체|바꾸|바꿔|변경|기본렌탈|희망렌탈|고장|수리|처분|수거|판매|중고|구매|청소(?!기|로봇)|설치|배송|회수|연장|보증|크기|사이즈|리터|kg|키로/;

const OVERLAP_NOTE = "기본렌탈·희망렌탈에서 고르신 품목과 겹치는지는 담당자가 확인 후 안내드리겠습니다.";
const AIRCON_TEXT = "에어컨 렌탈은 금액이 정해져 있지 않아 상담으로 안내드리며, 에어컨 청소·설치·탈거도 상담으로 안내드립니다.";

/** 이름 뒤의 토씨 (받침이 있으면 "은", 없으면 "는". 괄호로 끝나면 괄호 앞의 글자로) */
function topic(name: string): string {
  const base = name.replace(/\s*\([^)]*\)$/, "");
  const last = base.charCodeAt(base.length - 1);
  if (last >= 0xac00 && last <= 0xd7a3) return (last - 0xac00) % 28 !== 0 ? "은" : "는";
  return "는";
}

const applySentence = (applyUrl: string | null | undefined) => (applyUrl ? applyUrlSentence(applyUrl) : APPLY_URL_FALLBACK);

/** FAQ 에 그 무리의 목록 줄이 있는가 (대표가 {{ITEM_PRICES}} 를 지우면 없다) */
function hasListLine(faq: string, g: CatalogGroup): boolean {
  return faqForPrompt(faq).includes(`- ${g.head}:`);
}

/** 목록의 글 (한 줄에 품목 하나). 길면 자주 찾는 품목 + 신청서 링크 */
export function listText(g: CatalogGroup, applyUrl: string | null | undefined, opts: { withOnlyNote?: boolean; termName?: string; percent?: number } = {}): string {
  const termName = opts.termName ?? "1년";
  const percent = opts.percent ?? 100;
  const times = percent !== 100 ? `, 1년 금액의 ${percent / 100}배` : "";
  const short = g.items.length > LIST_MAX;
  const shown = short ? g.items.filter((x) => POPULAR[g.id].includes(x.id)).slice(0, LIST_MAX) : g.items;
  const name = g.head.replace(/ 목록$/, "");
  const head =
    g.id === "furniture"
      ? `${name}(${termName}, 1개·1세트${times})의 안내 기준 금액${short ? "(자주 찾으시는 품목)" : ""}입니다.${opts.withOnlyNote === false ? "" : " 가구렌탈은 가전렌탈과 함께 신청하실 때만 고를 수 있습니다."}`
      : `${name}(${termName}, 1개${times})의 안내 기준 금액${short ? "(자주 찾으시는 품목)" : ""}입니다.`;
  return [
    head,
    ...shown.map((x) => `· ${itemPhrase(x)}`),
    ...(short ? [`전체 목록은 신청서에서 확인하실 수 있습니다. ${applySentence(applyUrl)}`] : []),
    ITEM_TAX_NOTE,
  ].join("\n");
}

/**
 * fix/ai-items2 (대표 12/02): 가구와 가전을 함께 묻는 물음 ("가구랑 가전 같이 하면?"). 폭만이 아니라 품목마다의 값도.
 * FAQ 의 "가구·생활상품 렌탈은 …" 줄(가전과 함께일 때만·값의 폭·용량의 이야기, 대표의 문장 그대로) + 가구의 품목마다의 값 (자주 찾는 품목 + 신청서 링크).
 * 세금 별도·상담 확정의 한마디는 끝에 한 번
 */
const TOGETHER_LINE_HEAD = "가구·생활상품 렌탈은";
const TOGETHER_RE = /(가구.{0,6}(랑|이랑|하고|와|과|및|그리고|에|도|,)?.{0,4}가전|가전.{0,6}(랑|이랑|하고|와|과|및|그리고|에|도|,)?.{0,4}가구)/;
const TOGETHER_ASK_RE = /같이|함께|한꺼번에|묶어|세트|둘다|모두|다(빌|하|신청|렌탈)|얼마|가격|요금|비용|금액|어떻게|되나요|돼요|가능|할수있|하면/;
/** 가구만·기간·구매 등 다른 이야기 (지금의 길: FAQ 에 그 줄이 있다) */
const TOGETHER_NOT_RE = /가구만|따로|2년|이년|연장|구매|보증|배송|회수|당일|조립|청소|처분|수거|용량|할인|취소|환불/;
export function togetherText(faq: string, g: CatalogGroup, applyUrl: string | null | undefined): string | null {
  const line = faqForPrompt(faq)
    .split("\n")
    .map((l) => /^\s*[-*]\s+(.+)$/.exec(l)?.[1]?.trim())
    .find((l): l is string => !!l && l.startsWith(TOGETHER_LINE_HEAD));
  if (!line || !line.endsWith(ITEM_TAX_NOTE)) return null;
  return [line.slice(0, -ITEM_TAX_NOTE.length).trim(), "", listText(g, applyUrl, { withOnlyNote: false })].join("\n");
}

/**
 * 대표 12/02 (2년 = 1년 × 1.5, 150%): 품목을 말하지 않은 2년의 값의 물음 ("2년이면 가구 더 비싸요?"·"2년은 얼마예요?").
 * AI 에게 맡기지 않고 정해진 글: 가전렌탈 2년 기본 요금 + 「추가렌탈·가구렌탈은 1년 금액의 1.5배(150%)」 + 예 (가구·추가렌탈 1품목씩, 1년 → 2년) + 에어컨 상담 + 신청서 + 세금.
 * 값은 모두 가격 설정(loadPrices)에서 (기본 요금도 1년 × 1.5, estimate.ts termPrices). 1년의 기본 요금이 비어 있는 종류는 확인 후 안내.
 */
export const TERM_PRICE_ASK_RE = /얼마|가격|요금|비용|금액|렌탈비|렌탈료|비싸|싸요|싼가|차이|배야|몇배|두배|2배|더들|더나와|더내/;
/**
 * 2년의 값이 아닌 이야기 (연장·구매·보증·취소 등은 지금의 길).
 * fix/cafe-service: 렌탈 후 사는 말 ("2년 쓰고 자전거 사면 얼마?"·"2년 뒤에 사고 싶어요") 도 구매 (FAQ 의 구매 줄·자전거 구매 줄이 답한다)
 */
const TERM_NOT_RE = /연장|구매|보증|취소|환불|할인|위약|해약|중도|용량|배송|회수|설치|청소|사면|사고싶|사려|살게|살래|살수|사도돼|사도되|인수/;
const TERM_EXAMPLE_IDS = ["bed_single", "tv32"];
export function termText(prices: PriceSettings, applyUrl: string | null | undefined, termId = "2y"): string | null {
  const pct = addonTermPercent(termId);
  if (pct === 100) return null;
  const name = termId === "2y" ? "2년" : termId;
  const b = termPrices(prices, termId).base;
  const basePart =
    b && b.non_affiliate != null && b.affiliate != null
      ? `가전렌탈 ${name} 기본 요금의 안내 기준 금액은 비제휴 ${priceText(b.non_affiliate)}, 제휴 ${priceText(b.affiliate)}${b.affiliate_review != null ? `, 제휴+후기 ${priceText(b.affiliate_review)}입니다.` : `입니다 (제휴+후기의 ${name} 요금은 확인 후 안내드립니다).`}`
      : `가전렌탈 ${name} 기본 요금은 확인 후 안내드립니다.`;
  const examples = TERM_EXAMPLE_IDS.map((id) => catalogItem(id, prices.addons))
    .filter((it): it is CatalogItem & { price: number } => !!it && it.price !== null)
    .map((it) => `${it.label} 1년 ${priceText(it.price)} → ${name} ${priceText(addonPriceForTerm(it.price, termId) ?? 0)}`);
  return [
    `${basePart} 기본 가전렌탈·용량 업·바닥 보호 시트·자전거·추가렌탈·가구렌탈의 ${name} 금액은 1년 금액의 ${pct / 100}배입니다.`,
    ...(examples.length ? [`예: ${examples.join(", ")}.`] : []),
    `에어컨처럼 금액이 상담인 품목은 ${name}도 상담으로 안내드립니다.`,
    `품목마다의 ${name} 금액은 신청서에서 렌탈 기간을 ${name}으로 고르시면 보실 수 있습니다. ${applySentence(applyUrl)}`,
    ITEM_TAX_NOTE,
  ].join("\n");
}
/** 2년의 값을 묻는 물음인가 (품목의 이름은 상관없이. kakao-reply.ts 의 AI 답 검사에도 쓴다) */
export function isTermPriceAsk(customerText: string): boolean {
  const key = compactKey(customerText);
  // 2년을 말한 값의 물음 (1년과 견주는 물음 "2년이랑 1년 차이가 얼마예요?" 도)
  return /2년|이년|두해|24개월/.test(key) && TERM_PRICE_ASK_RE.test(key) && !TERM_NOT_RE.test(key);
}
/** AI 의 답에 2년의 비율(1.5배·150%)의 한마디와 엔 금액이 있는가 (없으면 정해진 글로) */
export function hasTermRule(answer: string): boolean {
  return /1\.5\s*배|150\s*%|×\s*1\.5/.test(answer) && /\d[\d,]*\s*엔/.test(answer);
}

/**
 * 대표 12/02: 렌탈 연장의 값의 물음 ("1년 쓰고 연장하면?"·"한 달만 연장 돼요?"·"6개월 연장은?").
 * AI 에게 맡기지 않고 정해진 글 (addons.ts EXTENSION_RULES: 1년 연장 80%·6개월 50%·1개월 10%, 시외 배송료·계단 요금은 들어가지 않음).
 * 예의 금액은 가격 설정(loadPrices)의 1년 값에서 계산한다 (손으로 적지 않는다). FAQ 에 연장의 줄(EXTENSION_LINE_HEAD)이 없으면 답하지 않는다.
 * 연장의 신청 화면·견적 기능은 없다 (안내만).
 */
export const EXTENSION_LINE_HEAD = "가전렌탈·가구렌탈(1년)의 연장은";
/** 대표의 결정 (2026-12-02): 연장 요금도 세금 별도 (FAQ 의 연장의 줄과 같은 끝 문장) */
export const EXTENSION_TAX_NOTE = ITEM_TAX_NOTE;
/** 연장이 아닌 이야기 (에어컨 배관 연장·구매·운반 등) 또는 시기·방법의 물음 (FAQ 의 「11개월 후 연락」 줄) */
// REVIEW-term-pricing M1: 날짜·일정의 연장 (배송일·입주일·입금·비자 등)·연장선·할인은 렌탈 기간의 연장이 아니다 → 지금의 길 (master 와 같은 답)
const EXTENSION_NOT_RE = /배관|호스|전선|코드|멀티탭|연장선|구매|운반|이사|보증|취소|환불|해약|위약|연체|언제|기한|마감|방법|절차|어디서|어떻게신청|신청방법|배송|배달|입주|입금|결제|납부|송금|비자|체류|재류|날짜|일정|날을|날짜를|회수일|수거일|예약|며칠|하루|이틀|\d+일|할인/;
/**
 * 대표의 결정 (2026-12-02): 2년 렌탈 뒤·자전거 렌탈의 연장도 같은 % (1년 값의 80%·50%·10%).
 * 2년 뒤 1년 연장의 합계는 150% + 80% = 230% (1년 뒤는 180%). 에어컨은 렌탈 값이 상담이라 연장도 상담 (REVIEW L2)
 */
const AFTER_TWO_RE = /2년|이년|두해|24개월/;
const EXTENSION_CONSULT: { re: RegExp; name: string }[] = [{ re: /에어컨/, name: "에어컨 렌탈" }];
const EXTENSION_ASK_RE = /얼마|가격|요금|비용|금액|렌탈비|렌탈료|되나|돼|되요|될까|가능|할수|하면|하려면|은요?$|는요?$|몇|퍼센트|%|싸|비싸|어떻게돼|있어요|있나요|알려|궁금/;
const EXT_EXAMPLE_IDS = ["bed_single"];
export function isExtensionAsk(customerText: string): boolean {
  const key = compactKey(customerText);
  return /연장/.test(key) && EXTENSION_ASK_RE.test(key) && !EXTENSION_NOT_RE.test(key);
}
/** 물음이 말한 연장의 길이 (없으면 null) */
export function askedExtension(customerText: string): ExtensionRule["id"] | null {
  const key = compactKey(customerText);
  // REVIEW-term-pricing L1: 「연장」 바로 앞의 길이를 먼저 ("6개월 쓰고 1년 연장하면?" → 1년)
  const near = /(6개월|육개월|반년|6달|한달|1달|1개월|일개월|한개월|1년|일년|한해|12개월)(만|씩|더|만더)?연장/.exec(key)?.[1];
  if (near) return /6개월|육개월|반년|6달/.test(near) ? "6m" : /1년|일년|한해|12개월/.test(near) ? "1y" : "1m";
  if (/6개월|육개월|반년|6달|여섯달/.test(key)) return "6m";
  if (/한달|(?<!\d)1달|(?<!\d)1개월|일개월|한개월|달마다|매달|월마다|개월씩|달씩/.test(key)) return "1m";
  if (/(?<!\d)1년|일년|한해|(?<!\d)12개월/.test(key)) return "1y";
  return null;
}
const TWO_PCT = addonTermPercent("2y");
/** 앞의 한마디. after = 처음 렌탈의 기간 (1년 100% / 2년 150%) */
function extLead(asked: ExtensionRule["id"] | null, after: "1y" | "2y"): string[] {
  const used = after === "2y" ? "2년" : "1년";
  const start = after === "2y" ? TWO_PCT : 100;
  const out = after === "2y" ? [`2년 렌탈 뒤의 연장도 1년 렌탈 요금을 100%로 하여 같은 비율로 계산합니다.`] : [];
  if (asked === "1y") out.push(`${used} 사용하신 뒤 1년 연장하시면 연장 요금은 1년 렌탈 요금의 ${extensionPercent("1y")}%이며, 처음 ${used}(${start}%)과 합치면 ${start + extensionPercent("1y")}%입니다.`);
  if (asked === "6m") out.push(`6개월 연장 요금은 1년 렌탈 요금의 ${extensionPercent("6m")}%입니다.`);
  if (asked === "1m") out.push(`연장은 1개월씩도 하실 수 있으며, 1개월 연장 요금은 1개월에 1년 렌탈 요금의 ${extensionPercent("1m")}%입니다.`);
  return out;
}
export function extensionText(prices: PriceSettings, asked: ExtensionRule["id"] | null = null, opts: { after?: "1y" | "2y"; bicycle?: boolean } = {}): string {
  const rule = `연장 요금(1년 렌탈 요금 = 100%): ${EXTENSION_RULES.map((r) => `${r.id === "1m" ? "1개월씩 연장 1개월에" : r.label} ${r.percent}%`).join(", ")}.`;
  const exampleOf = (label: string, unit: number) => `${label} 1년 ${priceText(unit)} → ${EXTENSION_RULES.map((r) => `${r.label} ${priceText(extensionPrice(unit, r.id) ?? 0)}`).join(", ")}`;
  const base = prices.terms["1y"]?.base.non_affiliate;
  const examples = [
    ...(base != null ? [exampleOf("가전렌탈 기본(비제휴)", base)] : []),
    ...EXT_EXAMPLE_IDS.map((id) => catalogItem(id, prices.addons))
      .filter((it): it is CatalogItem & { price: number } => !!it && it.price !== null)
      .map((it) => exampleOf(it.label, it.price)),
    ...(opts.bicycle ? [exampleOf("자전거(20인치)", prices.bicycle)] : []),
  ];
  return [
    ...extLead(asked, opts.after ?? "1y"),
    ...(opts.bicycle ? ["자전거 렌탈의 연장도 같은 비율입니다."] : []),
    rule,
    ...examples.map((e) => `예: ${e}.`),
    `처음부터 2년으로 신청하시면 1년 요금의 ${termRate("2y")}(${TWO_PCT}%)이며, 1년 연장의 합계는 1년 렌탈 뒤 ${100 + extensionPercent("1y")}%, 2년 렌탈 뒤 ${TWO_PCT + extensionPercent("1y")}%입니다.`,
    "시외 배송료·계단 요금은 처음에 한 번만 내시는 것이라 연장 요금에는 들어가지 않습니다.",
    "연장은 렌탈 종료 1개월 전까지 연락 주세요.",
    EXTENSION_TAX_NOTE,
  ].join("\n");
}
/** 금액이 상담인 렌탈(에어컨)의 연장의 글: 율·금액을 말하지 않는다 */
export function extensionConsultText(names: string[]): string {
  return [`${names.join("·")}의 연장 조건은 담당자가 확인 후 상담으로 안내드립니다.`, "연장은 렌탈 종료 1개월 전까지 연락 주세요.", EXTENSION_TAX_NOTE].join("\n");
}

/** 연장의 값의 물음이면 정해진 글 (FAQ 에 연장의 줄이 있고 검사를 지날 때만) */
export function readExtensionAsk(customerText: string, faq: string, prices: PriceSettings = DEFAULT_PRICES): ItemsAsk | null {
  if (!isExtensionAsk(customerText)) return null;
  if (!faqForPrompt(faq).split("\n").some((l) => l.startsWith(`- ${EXTENSION_LINE_HEAD}`))) return null;
  const key = compactKey(customerText);
  const consult = EXTENSION_CONSULT.filter((c) => c.re.test(key)).map((c) => c.name);
  const text = consult.length
    ? extensionConsultText(consult)
    : extensionText(prices, askedExtension(customerText), { after: AFTER_TWO_RE.test(key) ? "2y" : "1y", bicycle: /자전거/.test(key) });
  return checkAnswer(text, `${faq}\n- ${text.replace(/\n/g, " ")}`).ok ? { kind: "extension", text } : null;
}

/** 「1.5배」 (챗봇의 글. % 는 FAQ 의 연장의 줄 밖에서는 쓰지 않는다) */
const termRate = (termId: string) => `${addonTermPercent(termId) / 100}배`;

/** 품목 하나의 글 */
export function oneText(it: CatalogItem, term: { name: string; percent: number; base?: number | null } = { name: "1년", percent: 100 }): string {
  if (it.price === null) return `${it.id === "aircon" ? AIRCON_TEXT : `${it.label} 렌탈의 금액은 상담으로 안내드립니다.`} ${ITEM_TAX_NOTE}`;
  const times = term.percent !== 100 && term.base != null ? `(1년 ${priceText(term.base)}의 ${term.percent / 100}배)` : "";
  const parts = [`${it.label} 렌탈의 안내 기준 금액(${term.name})은 1개 ${priceText(it.price)}${times}입니다.`];
  if (it.with) parts.push(`${it.label}${topic(it.label)} ${it.with} 고르실 수 있습니다.`);
  if (it.overlap) parts.push(OVERLAP_NOTE);
  parts.push(ITEM_TAX_NOTE);
  return parts.join(" ");
}

/** 목록에 없는 것의 글 (값을 말하지 않는다) */
export function notListedText(name: string, basic: boolean, applyUrl: string | null | undefined): string {
  return basic
    ? `${name}${topic(name)} 기본렌탈에서 고르는 품목이며, 같은 품목을 하나 더 빌리는 것은 추가렌탈 목록에 없어 담당자가 확인 후 안내드리겠습니다.`
    : `${name}${topic(name)} 추가렌탈·가구렌탈 목록에 없어 담당자가 확인 후 안내드리겠습니다. 추가렌탈·가구렌탈의 품목과 금액은 신청서에서 확인하실 수 있습니다. ${applySentence(applyUrl)}`;
}

/**
 * 물음을 읽는다. 목록·품목 하나·목록에 없는 것의 물음이 아니면 null.
 * faq: 채운 FAQ (fillFaq 뒤). 만든 글은 checkAnswer 를 지나야 한다 (줄바꿈은 그대로 둔다: 카카오에서 읽기 쉽게)
 */
export function readItemsAsk(customerText: string, faq: string, applyUrl: string | null | undefined, prices: PriceSettings = DEFAULT_PRICES): ItemsAsk | null {
  const key = compactKey(customerText);
  if (!key) return null;
  const lead = new RegExp(`^${LEAD}`).exec(key)?.[0] ?? "";
  const body = key.slice(lead.length);
  const groups = itemCatalog(prices.addons);
  // 대표 12/02: 2년 렌탈은 추가렌탈·가구의 1년 값 × 1.5 (150%). 1년·2년을 둘 다 말하면 이 길이 아님
  const term = askedTerm(key);
  if (!term) {
    // 1년과 2년을 둘 다 말한 값의 물음 ("2년이랑 1년 차이가 얼마예요?"): 품목이 없으면 정해진 2년의 글, 아니면 계산하지 않는다
    if (!isTermPriceAsk(customerText) || findItems(body).ids.length > 0) return null;
    const text = termText(prices, applyUrl);
    return text && checkAnswer(text, `${faq}\n- ${text.replace(/\n/g, " ")}`).ok ? { kind: "term", text } : null;
  }
  const pct = addonTermPercent(term.id);
  const mult = pct / 100;
  const termGroups: CatalogGroup[] = groups.map((g) => ({ ...g, items: g.items.map((x) => ({ ...x, price: addonPriceForTerm(x.price, term.id) })) }));
  // 기간의 말을 뺀 글 (목록·품목 하나의 물음의 모양을 볼 때)
  const stripped = body.replace(TERM_WORD_RE, "");
  const plain = stripped !== body ? stripped.replace(LEFT_HEAD_RE, "") : body;
  const out = (kind: ItemsAsk["kind"], text: string): ItemsAsk | null => {
    // 검사는 정규화한 글로, 보내는 글은 줄바꿈을 지닌 그대로. 2년의 값(1년 × 1.5)은 FAQ 에 없으므로 그 글과 함께 본다 (값은 서버가 1년 값에서 계산한 것)
    return checkAnswer(text, mult === 1 ? faq : `${faq}\n- ${text.replace(/\n/g, " ")}`).ok ? { kind, text } : null;
  };

  // 0. 가구와 가전을 함께 (fix/ai-items2). 품목의 이름(침대 밑 수납함 등)이 있으면 아님 → 아래의 길
  if (mult === 1 && TOGETHER_RE.test(body) && TOGETHER_ASK_RE.test(body) && !TOGETHER_NOT_RE.test(body) && findItems(body).ids.length === 0) {
    const g = groups.find((x) => x.id === "furniture");
    const text = g && hasListLine(faq, g) ? togetherText(faq, g, applyUrl) : null;
    if (text) return out("together", text);
  }

  // 1. 무리의 목록
  for (const c of CATEGORY) {
    const m = c.re.exec(plain);
    if (!m) continue;
    const g = termGroups.find((x) => x.id === c.id);
    if (!g || !hasListLine(faq, g)) return null;
    if (!LIST_REST_RE.test(plain.slice(m[0].length))) continue;
    // 무리의 이름만 (값·목록의 물음이 없음) 은 아님: LIST_REST_RE 가 물음을 요구한다
    return out("list", listText(g, applyUrl, { termName: term.label, percent: pct }));
  }

  // 2. 품목 하나
  const { ids, rest } = findItems(plain);
  const uniq = [...new Set(ids)];
  if (uniq.length === 1 && ids.length === 1) {
    const base = catalogItem(uniq[0], prices.addons);
    const g = groups.find((x) => x.items.some((y) => y.id === uniq[0]));
    if (!base || !g || !hasListLine(faq, g)) return null;
    const it = { ...base, price: addonPriceForTerm(base.price, term.id) };
    if (FOLLOW_UP_RE.test(rest) || (ONE_REST_RE.test(rest) && ONE_ASK_RE.test(rest))) return out("one", oneText(it, { name: term.label, percent: pct, base: base.price }));
    return null;
  }
  if (ids.length > 0) return null;

  // 2-2. 품목을 말하지 않은 2년의 값의 물음 (정해진 글. 가구 2년 목록·품목 하나는 위에서)
  if (mult > 1 && isTermPriceAsk(customerText) && findItems(plain).ids.length === 0 && !NOT_LISTED.some((x) => key.includes(x.word))) {
    const text = termText(prices, applyUrl, term.id);
    if (text) return out("term", text);
  }

  // 3. 목록에 없는 것 (값을 말하지 않는다)
  if (OTHER_TOPIC_RE.test(key)) return null;
  const hits = NOT_LISTED.filter((x) => key.includes(x.word));
  if (hits.length !== 1) return null;
  const hit = hits[0];
  if (hit.basic ? !MORE_RE.test(key) : !RENT_RE.test(key)) return null;
  if (!groups.every((g) => hasListLine(faq, g))) return null;
  return out("not_listed", notListedText(hit.name, !!hit.basic, applyUrl));
}
