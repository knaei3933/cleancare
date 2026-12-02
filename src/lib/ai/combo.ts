import { addonPriceForTerm, addonTermPercent, findAddon, qtyMaxOf } from "../addons";
import { loadOptions } from "../config";
import { DEFAULT_PRICES, type PriceSettings, type Tier } from "../estimate";
import { faqForPrompt, numberSpans } from "./knowledge";
import { compactKey, normalizeText } from "./normalize";

/**
 * fix/ai-combo: 여러 품목·여러 개의 값을 묻는 물음 ("침대 밑 수납함 3개랑 전등 하나 빌리면 얼마예요?").
 * 서버가 물음에서 품목과 개수를 읽고, 값의 표로 품목마다의 값과 합계를 계산한다 (새 값을 만들지 않는다).
 * 값의 표 = 신청서·견적과 같은 가격 설정 (REVIEW-ai-items M1: prices = loadPrices(db). 없으면 estimate.ts DEFAULT_PRICES).
 * 값의 표의 값이 FAQ 의 그 품목의 값과 같을 때만 쓴다 (FAQ 와 다르면 계산하지 않고 보통의 길로).
 * 손님 글은 저장하지도, 로그에 찍지도 않는다.
 */

/** 품목: id(설정 addonGroups 의 id = DEFAULT_PRICES.addons 의 키), 답에 쓰는 이름, 물음에서 찾는 말(compactKey), FAQ 에서 값을 찾는 이름 */
type ComboItemDef = { id: string; name: string; aliases: string[]; faqName: string; overlap?: boolean; consult?: boolean };

/**
 * overlap: 기본렌탈·희망렌탈에서 고를 수 있는 품목 (그 칸에서 고르면 따로 청구하지 않는다 → 겹치는지는 담당자가 확인).
 * 이름이 모자라 둘 이상으로 읽히는 말(침대·책상·전기담요)은 넣지 않는다 (AMBIGUOUS_WORDS).
 * fix/ai-items: 대표의 추가렌탈 표의 모든 품목 — TV (32인치)·에어컨(consult: 값이 상담 → 합계를 말하지 않는다)도 넣었다.
 * "6조"·"21인치"·"32인치" 는 개수가 아니라 크기이므로 그 모양의 이름도 찾는 말에 둔다 ("제습기 6조" 가 6개로 읽히지 않게).
 * faqName 이 "목록" 의 이름(신청서의 이름)인 품목은 FAQ 의 {{ITEM_PRICES}} 줄(item-prices.ts)로 값을 맞춘다.
 */
const ITEMS: ComboItemDef[] = [
  { id: "underbed_storage", name: "침대 밑 수납함", aliases: ["침대밑수납함", "침대밑서랍", "침대밑수납", "수납함", "서랍"], faqName: "침대 밑 수납함(서랍)" },
  { id: "light", name: "전등", aliases: ["실링라이트", "전등", "조명"], faqName: "전등(실링라이트)" },
  { id: "circulator", name: "서큘레이터", aliases: ["서큘레이터(6조)", "서큘레이터6조", "6조서큘레이터", "서큘레이터"], faqName: "서큘레이터(6조)" },
  { id: "clothes_dehumidifier", name: "의류건조 제습기", aliases: ["의류건조제습기"], faqName: "의류건조 제습기" },
  { id: "dehumidifier_6", name: "제습기", aliases: ["제습기(6조)", "제습기6조", "6조제습기", "제습기"], faqName: "제습기(6조)" },
  { id: "steam_humidifier", name: "스팀가습기", aliases: ["스팀가습기(6조)", "스팀가습기6조", "6조스팀가습기", "스팀가습기", "가습기"], faqName: "스팀가습기(6조)" },
  { id: "oil_heater", name: "오일히터", aliases: ["오일히터"], faqName: "오일히터" },
  { id: "heater", name: "히터", aliases: ["히터"], faqName: "히터", overlap: true },
  { id: "fan", name: "선풍기", aliases: ["선풍기"], faqName: "선풍기", overlap: true },
  { id: "vacuum", name: "청소기", aliases: ["청소기"], faqName: "청소기(유선 스틱형)", overlap: true },
  { id: "kettle", name: "전기포트", aliases: ["전기포트"], faqName: "전기포트(0.7~1.2L)", overlap: true },
  { id: "dryer", name: "드라이기", aliases: ["드라이기", "드라이어"], faqName: "드라이기", overlap: true },
  { id: "power_strip", name: "멀티탭", aliases: ["멀티탭"], faqName: "멀티탭", overlap: true },
  { id: "router", name: "무선공유기", aliases: ["무선공유기", "공유기", "와이파이"], faqName: "무선공유기(회선 계약비 별도)" },
  { id: "air_fryer", name: "에어프라이어", aliases: ["에어프라이어"], faqName: "에어프라이어" },
  { id: "oven", name: "오븐", aliases: ["오븐"], faqName: "오븐", overlap: true },
  { id: "toaster", name: "토스터", aliases: ["토스터"], faqName: "토스터", overlap: true },
  { id: "gas_stove", name: "가스렌지", aliases: ["가스렌지", "가스레인지"], faqName: "가스렌지" },
  { id: "induction", name: "인덕션", aliases: ["인덕션"], faqName: "인덕션" },
  { id: "hair_iron", name: "고대기", aliases: ["고대기"], faqName: "고대기" },
  { id: "iron", name: "다리미", aliases: ["다리미"], faqName: "다리미" },
  { id: "monitor21", name: "모니터", aliases: ["모니터(21인치)", "모니터21인치", "21인치모니터", "모니터"], faqName: "모니터(21인치)" },
  { id: "tv32", name: "TV (32인치)", aliases: ["tv(32인치)", "tv32인치", "32인치tv", "티비32인치", "32인치티비", "tv", "티비", "텔레비전", "테레비"], faqName: "TV (32인치)" },
  { id: "aircon", name: "에어컨", aliases: ["에어컨"], faqName: "에어컨 상담", consult: true },
  { id: "chair_cushion", name: "방석", aliases: ["방석"], faqName: "방석은" },
  { id: "floor_desk_chair", name: "좌식 책상·의자", aliases: ["좌식책상의자", "좌식책상"], faqName: "좌식 책상·의자는" },
  { id: "tv_stand", name: "TV다이", aliases: ["tv다이", "티비다이"], faqName: "TV다이" },
  { id: "shelf_3", name: "3단 수납장", aliases: ["3단수납장", "수납장"], faqName: "3단 수납장" },
  { id: "hanger_rack", name: "행거", aliases: ["행거", "옷걸이"], faqName: "행거" },
  { id: "curtain", name: "커튼", aliases: ["커튼", "커텐"], faqName: "커튼" },
  { id: "bed_single", name: "싱글침대", aliases: ["싱글침대"], faqName: "싱글침대(프레임 또는 스노코)" },
  { id: "bed_semidouble", name: "세미더블침대", aliases: ["세미더블침대"], faqName: "세미더블침대(프레임 또는 스노코)" },
];

/** 둘 이상으로 읽히는 말·값이 정해지지 않은 말: 품목을 다 읽은 뒤 남은 글에 있으면 계산하지 않는다 */
const AMBIGUOUS_WORDS = ["침대", "책상", "의자", "전기담요", "스마트", "커버", "매트리스", "토퍼", "코타츠", "카펫", "자전거", "용량"];
/** 가전렌탈의 기본 요금 (기본렌탈은 몇 개를 골라도 같다) */
const BASE_RE = /가전기본렌탈|기본렌탈|기본요금|가전렌탈기본|가전렌탈/;
/** 값을 묻는 말 */
const PRICE_ASK_RE = /얼마|가격|요금|비용|금액|합계|총액|모두해서|다해서|전부해서|견적|추가|더하|더해/;
/** 기본 칸 안에서 바꾸는 물음 ("냉장고 대신 오븐 돼요?"): 더하는 값이 아니므로 계산하지 않는다 */
const SWAP_RE = /대신|교체|빼고|빼면/;
/** fix/ai-items: 에어컨·TV 의 렌탈이 아닌 물음 (청소·설치·탈거·수리·처분·판매·NHK). 품목의 값으로 답하지 않는다 */
const NOT_RENTAL_RE = /청소(?!기)|세척|설치|탈거|떼|이전|수리|고장|처분|수거|판매|중고|구매|nhk|수신료|안테나|배관|실외기|리모컨/; // "바꿔·변경·말고" 는 개수를 고쳐 말하는 것일 수 있어 VAGUE_RE (합계 없이 1개 값)

/** unit: 1개 값 (null = 상담, 에어컨) */
export type ComboLine = { id: string; name: string; unit: number | null; qty: number; overlap: boolean };
export type Combo = {
  /** exact = 합계까지 / unit_only = 1개 값만 (합계는 상담) / limit = 개수의 상한 안내 (AI 를 거치지 않는다) */
  mode: ComboMode;
  /** 품목마다의 값 (물음에 나온 차례) */
  items: ComboLine[];
  /** 가전렌탈 1년 기본 요금 (물음에 기본렌탈이 있을 때) */
  base: Record<Tier, number> | null;
  /** 손님에게 보내는 글 (AI 가 쓰지 못했을 때도 이것). FAQ 의 세금·상담의 문장을 끝에 붙인다 */
  text: string;
  /** 합계의 "값+단위" (exact 만. AI 의 답에 이것이 모두 있어야 한다: 검산) */
  totals: string[];
  /** unit_only 일 때 AI 의 답에 붙이는 한마디 (개수가 애매: UNIT_ONLY_NOTE / 에어컨: CONSULT_TOTAL_NOTE) */
  note: string;
  /** 2년 등 1년이 아닌 기간: 「… 1년 금액의 1.5배(150%)입니다.」 (AI 의 답에 없으면 붙인다, fix/ai-items2) */
  termNote?: string;
};

/** FAQ 의 세금·상담의 한마디 (FAQ 에 이 문장이 있을 때만 쓴다) */
export const TAX_NOTE = "세금 별도이며 시기·지역·층수·옵션 등 조건에 따라 달라질 수 있어, 최종 금액은 상담으로 확정됩니다.";
const OVERLAP_NOTE = "기본렌탈·희망렌탈에서 고르신 품목과 겹치는지는 담당자가 확인 후 안내드리겠습니다.";

const yenText = (n: number) => `${n.toLocaleString("en-US")}엔`;

/** FAQ 의 줄들 (normalizeText) */
const faqLines = (faq: string) =>
  faqForPrompt(faq)
    .split("\n")
    .map((l) => /^\s*[-*]\s+(.+)$/.exec(l)?.[1])
    .filter((l): l is string => !!l)
    .map((l) => normalizeText(l));

/** FAQ 에서 그 이름 바로 뒤(40자 안)의 첫 금액이 unit 엔인 자리가 있는가 */
function faqAgrees(lines: string[], faqName: string, unit: number): boolean {
  const name = normalizeText(faqName);
  return lines.some((line) => {
    for (let at = line.indexOf(name); at >= 0; at = line.indexOf(name, at + 1)) {
      // 이름이 더 긴 낱말의 끝이면 다른 품목 ("오일히터" 의 "히터")
      if (at > 0 && /[가-힣A-Za-z]/.test(line[at - 1])) continue;
      const after = line.slice(at + name.length, at + name.length + 40);
      const money = numberSpans(after).spans.find((s) => s.token.endsWith("엔"));
      // 같은 이름이 줄에 여러 번 나오면 ("수납·커튼 렌탈의 … 커튼 5,000엔") 값이 맞는 자리가 하나라도 있으면 된다
      if (money?.token === `${unit}엔`) return true;
    }
    return false;
  });
}

/** 가전렌탈 1년의 세금 별도 값 (비제휴·제휴·제휴+후기)이 FAQ 의 "가전렌탈 1년" 줄에 모두 있는가 */
function baseAgrees(lines: string[], base: Record<Tier, number>): boolean {
  return lines.some((line) => {
    if (!line.startsWith("가전렌탈 1년")) return false;
    const tokens = new Set(numberSpans(line).spans.map((s) => s.token));
    return Object.values(base).every((v) => tokens.has(`${v}엔`));
  });
}

/**
 * fix/ai-combo 고침 (REVIEW-ai-combo H1·M1·M2·L1): 틀린 합계를 말하는 것보다 합계를 말하지 않는 것이 낫다.
 * - exact: 품목과 개수가 1 대 1 로 틀림없이 읽힐 때만 합계를 계산한다
 * - unit_only: 품목은 알지만 개수가 조금이라도 애매하면 ("각각 2개씩"·"총 3개"·"3개나 4개"·같은 품목이 두 번·떠 있는 수) 1개 값만 말하고 합계는 상담
 * - limit: 개수가 0·마이너스이거나 신청서의 품목별 상한(config qtyMax)을 넘으면 계산하지 않고 "1개부터 최대 N개까지" 를 안내
 */
export type ComboMode = "exact" | "unit_only" | "limit";

/** 개수의 수: 아라비아 숫자(마이너스·소수·쉼표 포함) 또는 고유어 (다섯~열·한/두/세/네/석 은 단위가 붙을 때만) */
const NUM_RE =
  /(마이너스|[-−–])?(\d+(?:[.,]\d+)*)(개|대|세트|장|set|년|달|개월)?|(마이너스)?(하나|둘|셋|넷|다섯|여섯|일곱|여덟|아홉|열|한|두|세|네|석)(개|대|세트|장)?/g;
const NATIVE_VALUE: Record<string, number> = { 하나: 1, 한: 1, 둘: 2, 두: 2, 셋: 3, 세: 3, 석: 3, 넷: 4, 네: 4, 다섯: 5, 여섯: 6, 일곱: 7, 여덟: 8, 아홉: 9, 열: 10 };
/** 단위 없이도 개수로 보는 고유어 (그 밖의 한·두·세·네·석·다섯~열 은 "한번"·"세탁"·"열어" 같은 낱말이 많아 단위가 있을 때만) */
const BARE_NATIVE = new Set(["하나", "둘", "셋", "넷"]);
/** 품목 바로 뒤에서 수 앞에 올 수 있는 말 (토씨만) */
const AFTER_ITEM_GAP = /^(을|를|은|는|이|가|도|만)?$/;
/** 수 뒤에서 품목 앞에 올 수 있는 말 ("3개 침대 밑 수납함"·"2개짜리") */
const BEFORE_ITEM_GAP = /^(짜리|의)?$/;
/** 개수를 애매하게 만드는 말 (있으면 합계를 말하지 않는다) */
const VAGUE_RE = /각각|씩|합쳐|합해|바꿔|바꾸|변경|말고|아니면|또는|혹은|정정|부터|까지|이상|이하|정도|쯤|몇|여러|하나더|개더|대더|더필요|더빌|[~〜]/;
/** 달·개월로 묻는 물음 (1년 값만 있으므로 계산하지 않는다, L1) */
const MONTHLY_RE = /한달|1달|개월|반년|매달|매월|월에|월간|달에|달마다|달씩|월마다|월얼마/;

type Span = { start: number; end: number; id: string | "base" };

/** 신청서의 품목별 상한 (config/intake-options.json qtyMax). 설정에 없는 품목은 1 */
let qtyMaxCache: Map<string, number> | null = null;
export function comboQtyMax(id: string): number {
  if (!qtyMaxCache) {
    const opts = loadOptions();
    qtyMaxCache = new Map(ITEMS.map((d) => [d.id, (() => {
      const hit = findAddon(opts, d.id);
      return hit ? qtyMaxOf(hit.item) : 1;
    })()]));
  }
  return qtyMaxCache.get(id) ?? 1;
}

/** 이름 뒤의 토씨 (받침이 있으면 "은", 없으면 "는") */
const topic = (name: string) => {
  const last = name.charCodeAt(name.length - 1);
  return last >= 0xac00 && last <= 0xd7a3 && (last - 0xac00) % 28 !== 0 ? "은" : "는";
};

/**
 * 물음에서 품목·개수를 읽는다. 여러 품목·여러 개의 값을 묻는 물음이 아니면 null (보통의 길로):
 * - 품목이 하나도 없거나 5 가지 이상, 둘 이상으로 읽히는 말(침대·책상 등)·2년, 달·개월의 물음, "대신·교체" 의 물음
 * - 한 품목 1개 (지금의 FAQ 답으로 된다), 여러 품목인데 값도 수도 묻지 않음
 * - 값이 FAQ 와 다름 (FAQ 의 세금·상담의 문장이 없음 포함)
 */
export function readCombo(customerText: string, faq: string, prices: PriceSettings = DEFAULT_PRICES): Combo | null {
  const key = normalizeText(customerText).toLowerCase().replace(/\s+/g, "");
  if (!key || SWAP_RE.test(key) || MONTHLY_RE.test(key) || NOT_RENTAL_RE.test(key)) return null;
  // 대표 12/02: 2년 렌탈은 추가렌탈·가구의 1년 값 × 1.5 (addons.ts addonTermPercent). 기간을 둘 다 말하면 계산하지 않는다
  const term = askedTerm(key);
  if (term === null) return null;
  const pct = addonTermPercent(term.id);
  const mult = pct / 100;
  const termName = term.label;
  const lines = faqLines(faq);

  // 1. 품목·기본 요금의 자리 (긴 이름부터, 겹치지 않게)
  const taken = new Array<boolean>(key.length).fill(false);
  const spans: Span[] = [];
  const mark = (start: number, end: number, id: Span["id"]) => {
    for (let i = start; i < end; i++) taken[i] = true;
    spans.push({ start, end, id });
  };
  const free = (a: number, b: number) => taken.slice(a, b).every((x) => !x);
  const aliases = ITEMS.flatMap((def) => def.aliases.map((a) => ({ def, alias: a }))).sort((a, b) => b.alias.length - a.alias.length);
  for (const { def, alias } of aliases) {
    for (let at = key.indexOf(alias); at >= 0; at = key.indexOf(alias, at + 1)) {
      if (free(at, at + alias.length)) mark(at, at + alias.length, def.id);
    }
  }
  for (const m of key.matchAll(new RegExp(BASE_RE.source, "g"))) {
    const at = m.index ?? 0;
    if (free(at, at + m[0].length)) mark(at, at + m[0].length, "base");
  }
  spans.sort((a, b) => a.start - b.start);
  const itemSpans = spans.filter((x) => x.id !== "base");
  if (itemSpans.length === 0) return null;
  const restText = [...key].filter((_, i) => !taken[i]).join("");
  if (AMBIGUOUS_WORDS.some((w) => restText.includes(w))) return null;
  const ids = [...new Set(itemSpans.map((x) => x.id))];
  if (ids.length > 4) return null;

  // 2. 품목 사이의 글에서 수를 찾고, 바로 앞(뒤)의 품목 하나에만 붙인다
  let vague = VAGUE_RE.test(key) || ids.length !== itemSpans.length; // 같은 품목이 두 번 ("아 수납함은 4개로")
  let invalid = false; // 0·마이너스
  let sawNumber = false;
  const qty = new Map<number, number>(); // span 의 차례 → 개수
  const between: { prev: number; next: number; n: number }[] = [];
  for (let gi = 0; gi <= spans.length; gi++) {
    const gStart = gi === 0 ? 0 : spans[gi - 1].end;
    const gEnd = gi === spans.length ? key.length : spans[gi].start;
    const gap = key.slice(gStart, gEnd);
    let inGap = 0;
    for (const m of gap.matchAll(NUM_RE)) {
      const native = m[5];
      if (native && !m[6] && !BARE_NATIVE.has(native)) continue; // "한번"·"세탁" 등
      const unit = m[3] ?? m[6] ?? "";
      const raw = m[2];
      if (unit === "년" || unit === "달" || unit === "개월") {
        if ((raw === "1" || raw === "2") && unit === "년") continue; // 1년·2년 (askedTerm 이 읽었다)
        return null;
      }
      sawNumber = true;
      // 한 틈에 수가 둘 ("3개나 4개") → 어느 것이 맞는지 애매
      if (++inGap > 1) vague = true;
      // "1-2개" 의 "-" 는 마이너스가 아니라 범위 (애매)
      const range = !!m[1] && /\d/.test(gap[(m.index ?? 0) - 1] ?? "");
      if (range) vague = true;
      const negative = !range && !!(m[1] || m[4]);
      let n: number;
      if (native) n = NATIVE_VALUE[native];
      else if (/^\d+$/.test(raw)) n = Number(raw);
      else if (/^\d{1,3}(,\d{3})+$/.test(raw)) n = Number(raw.replace(/,/g, ""));
      else {
        vague = true; // "3.5개" 등
        continue;
      }
      if (negative) {
        invalid = true;
        n = -n;
      }
      const at = m.index ?? 0;
      const before = gap.slice(0, at);
      const after = gap.slice(at + m[0].length);
      // 바로 앞의 품목 뒤 (토씨만 사이에) / 바로 뒤의 품목 앞 ("짜리"·"의" 만 사이에). 둘 다이면 ("전등2개수납함") 어느 쪽인지 애매
      const afterItem = gi > 0 && AFTER_ITEM_GAP.test(before);
      const beforeItem = gi < spans.length && BEFORE_ITEM_GAP.test(after);
      if (afterItem && beforeItem) {
        between.push({ prev: gi - 1, next: gi, n }); // 두 품목 사이: 뒤의 품목에 제 수가 있으면 앞의 것 (아래에서)
        continue;
      }
      if (!afterItem && !beforeItem) {
        vague = true; // 떠 있는 수 ("총 3개"·"3개나 4개" 의 4개·"각각 2개씩")
        continue;
      }
      const owner = afterItem ? gi - 1 : gi;
      if (spans[owner].id === "base") continue; // "기본렌탈 2개" (기본 요금은 몇 개를 골라도 같다)
      if (qty.has(owner)) vague = true;
      qty.set(owner, n);
    }
  }

  // "전등 2개 수납함 2개": 사이의 2개는, 뒤의 수납함 바로 뒤에 제 수(2개)가 있으므로 앞의 전등의 것. 아니면 애매
  // 뒤에서부터 ("수납함 두개 전등 두개 서큘레이터 두개": 서큘레이터의 두개 → 전등 → 수납함 차례로 정해진다)
  for (const b of [...between].reverse()) {
    if (spans[b.prev].id === "base") continue; // "기본렌탈 2개 서큘레이터" 의 2개는 기본렌탈의 것 (기본 요금은 몇 개를 골라도 같다)
    if (qty.has(b.next) && !qty.has(b.prev)) qty.set(b.prev, b.n);
    else vague = true;
  }

  // FAQ 와 견주는 것은 1년 값, 답의 값은 그 기간의 값 (1년 값 × 배수)
  const unitOf = (id: string): number | null => (Object.hasOwn(prices.addons, id) ? (prices.addons[id] ?? null) : null);
  const termUnitOf = (id: string): number | null => {
    const u = unitOf(id);
    return addonPriceForTerm(u, term.id);
  };
  for (const id of ids) {
    const def = ITEMS.find((d) => d.id === id)!;
    const unit = unitOf(id);
    if (def.consult) {
      // 상담의 품목: 값의 표에도 값이 없고(null), FAQ 에도 "에어컨 상담" 이 있을 때만
      if (unit !== null || !lines.some((l) => l.includes(normalizeText(def.faqName)))) return null;
    } else if (unit == null || !faqAgrees(lines, def.faqName, unit)) return null;
  }
  if (!lines.some((l) => l.includes(TAX_NOTE))) return null;
  const hasBase = spans.some((x) => x.id === "base");
  // 기본 가전렌탈의 2년 요금은 따로 (가전렌탈 2년의 줄). 추가 품목과 합치는 계산은 1년만
  if (hasBase && mult !== 1) return null;
  let base: Record<Tier, number> | null = null;
  if (hasBase) {
    const b = base1y(prices);
    if (!b || !baseAgrees(lines, b)) return null;
    base = b;
  }

  const order = itemSpans.map((x) => x.id).filter((id, i, a) => a.indexOf(id) === i);
  const counted = new Set<string>();
  const items: ComboLine[] = order.map((id) => {
    const def = ITEMS.find((d) => d.id === id)!;
    const idx = spans.findIndex((x) => x.id === id && qty.has(spans.indexOf(x)));
    if (idx >= 0) counted.add(id);
    const q = idx >= 0 ? qty.get(idx)! : 1;
    return { id, name: def.name, unit: termUnitOf(id), qty: q, overlap: !!def.overlap };
  });
  const consults = items.filter((x) => x.unit === null);
  const priced = items.filter((x): x is ComboLine & { unit: number } => x.unit !== null);
  // fix/ai-items: 상담의 품목(에어컨) 하나만 개수 없이 → 품목 하나의 물음 (items.ts 가 답한다)
  if (items.length === 1 && consults.length === 1 && counted.size === 0) return null;
  // REVIEW-ai-combo M3 (2 회째 점검): 수가 붙은 품목과 붙지 않은 품목이 섞이면 애매 ("침대 밑 수납함이랑 전등 3개" 는 "전등만 3개" 도 "각각 3개" 도 된다).
  // 1개로 정해도 되는 것은 어느 품목에도 수가 없을 때 ("서큘레이터 추가하면 얼마예요?"), 또는 "하나·한 개·1개" 라고 말했을 때 (그때는 수가 붙은 품목)
  if (counted.size > 0 && counted.size < items.length) vague = true;

  // 3. 개수가 0·마이너스·상한 밖 → 안내 (계산하지 않는다). 마이너스는 애매해도 안내, 상한은 개수를 틀림없이 읽었을 때만
  // 상담의 품목(에어컨)은 개수의 상한을 보지 않는다 (값이 없으므로 합계도 없다)
  const overs = priced.filter((x) => x.qty < 1 || x.qty > comboQtyMax(x.id));
  if (priced.length > 0 && (invalid || (!vague && overs.length > 0))) {
    const targets = overs.length > 0 ? overs : priced;
    const sentences = targets.map((x) => `${x.name}${topic(x.name)} 신청서에서 1개부터 최대 ${comboQtyMax(x.id)}개까지 고르실 수 있으며, 안내 기준 금액(${termName})은 1개 ${yenText(x.unit)}입니다.`);
    if (consults.length > 0) sentences.push(CONSULT_SENTENCE);
    sentences.push("그보다 많이 필요하시면 담당자가 확인 후 안내드리겠습니다.", TAX_NOTE);
    return { mode: "limit", items, base: null, text: sentences.join(" "), totals: [], note: UNIT_ONLY_NOTE };
  }
  // 상담의 품목이 들어가면 합계를 말하지 않는다 (값이 있는 품목의 1개 값 + "에어컨은 상담")
  if (consults.length > 0) vague = true;

  const kinds = items.length + (hasBase ? 1 : 0);
  const many = items.some((x) => x.qty >= 2);
  if (!vague && !many && (kinds < 2 || !PRICE_ASK_RE.test(key))) return null;
  if (vague && !sawNumber && !PRICE_ASK_RE.test(key)) return null;

  const sentences: string[] = [];
  const baseSentence = base
    ? `가전렌탈 1년 기본 요금은 기본렌탈을 몇 개 고르셔도 같고 비제휴 ${yenText(base.non_affiliate)}, 제휴 ${yenText(base.affiliate)}, 제휴+후기 ${yenText(base.affiliate_review)}입니다.`
    : null;
  let totals: string[] = [];
  const note = consults.length > 0 ? CONSULT_TOTAL_NOTE : UNIT_ONLY_NOTE;
  if (vague) {
    // 4. 애매함 → 1개 값만, 합계는 상담
    if (baseSentence) sentences.push(baseSentence);
    if (priced.length > 0) sentences.push(`${base ? "추가 품목의 " : ""}1개의 안내 기준 금액(${termName})은 ${priced.map((x) => `${x.name} ${yenText(x.unit)}`).join(", ")}입니다.`);
    if (consults.length > 0) sentences.push(CONSULT_SENTENCE);
    sentences.push(note);
  } else {
    const parts = priced.map((x) => `${x.name} ${yenText(x.unit)} × ${x.qty}개 = ${yenText(x.unit * x.qty)}`);
    const sum = priced.reduce((acc, x) => acc + x.unit * x.qty, 0);
    if (base && baseSentence) {
      sentences.push(baseSentence);
      const t = { non_affiliate: base.non_affiliate + sum, affiliate: base.affiliate + sum, affiliate_review: base.affiliate_review + sum };
      sentences.push(`여기에 ${parts.join(", ")}을 더하면 합계는 비제휴 ${yenText(t.non_affiliate)}, 제휴 ${yenText(t.affiliate)}, 제휴+후기 ${yenText(t.affiliate_review)}입니다.`);
      totals = [t.non_affiliate, t.affiliate, t.affiliate_review].map((v) => `${v}엔`);
    } else {
      sentences.push(`안내 기준 금액(${termName})은 ${parts.join(", ")}, 합계 ${yenText(sum)}입니다.`);
      totals = [`${sum}엔`];
    }
  }
  if (mult !== 1) sentences.push(termNoteSentence(termName, pct));
  if (items.some((x) => x.overlap)) sentences.push(OVERLAP_NOTE);
  sentences.push(TAX_NOTE);
  return { mode: vague ? "unit_only" : "exact", items, base, text: sentences.join(" "), totals, note, ...(mult !== 1 ? { termNote: termNoteSentence(termName, pct) } : {}) };
}

/** 2년 렌탈의 값의 한마디 (대표 12/02: 150%) */
export const termNoteSentence = (termName: string, percent: number) => `${termName} 렌탈의 추가렌탈·가구렌탈 금액은 1년 금액의 ${percent / 100}배입니다.`;

/**
 * 물음의 렌탈 기간 (fix/ai-items2). 말이 없으면 1년. 1년과 2년을 둘 다 말하면 null (계산하지 않는다)
 * 기간의 이름은 설정의 rentalTerms 의 label ("1년"·"2년")
 */
export function askedTerm(key: string): { id: string; label: string } | null {
  const two = /2년|이년|두해|24개월/.test(key);
  const one = /1년|일년|한해|12개월/.test(key);
  if (two && one) return null;
  const id = two ? "2y" : "1y";
  const label = loadOptions().rentalTerms.find((t) => t.id === id)?.label ?? (two ? "2년" : "1년");
  return { id, label };
}

/** 개수가 애매할 때의 한마디 (AI 의 답에서 합계의 문장을 뺀 뒤에도 붙인다) */
export const UNIT_ONLY_NOTE = "개수에 따른 합계는 상담으로 확정됩니다.";
/** fix/ai-items: 상담의 품목(에어컨)이 들어간 물음 */
export const CONSULT_SENTENCE = "에어컨 렌탈은 금액이 정해져 있지 않아 상담으로 안내드립니다.";
export const CONSULT_TOTAL_NOTE = "에어컨이 들어가므로 합계는 상담으로 확정됩니다.";

/** 가전렌탈 1년의 기본 요금 (값의 표에 셋 다 있을 때만) */
function base1y(prices: PriceSettings): Record<Tier, number> | null {
  const b = prices.terms["1y"]?.base;
  return b && b.non_affiliate != null && b.affiliate != null && b.affiliate_review != null
    ? { non_affiliate: b.non_affiliate, affiliate: b.affiliate, affiliate_review: b.affiliate_review }
    : null;
}

/**
 * fix/ai-items: 글(compactKey 의 모양) 속의 품목 (긴 찾는 말부터, 겹치지 않게). 남은 글도 돌려준다 (items.ts 가 물음의 모양을 본다)
 */
export function findItems(key: string): { ids: string[]; rest: string } {
  const taken = new Array<boolean>(key.length).fill(false);
  const ids: string[] = [];
  const aliases = ITEMS.flatMap((def) => def.aliases.map((a) => ({ def, alias: a }))).sort((a, b) => b.alias.length - a.alias.length);
  for (const { def, alias } of aliases) {
    for (let at = key.indexOf(alias); at >= 0; at = key.indexOf(alias, at + 1)) {
      if (taken.slice(at, at + alias.length).some(Boolean)) continue;
      for (let i = at; i < at + alias.length; i++) taken[i] = true;
      ids.push(def.id);
    }
  }
  return { ids, rest: [...key].filter((_, i) => !taken[i]).join("") };
}

/** 품목의 이름인가 (compactKey 의 글이 어느 품목의 찾는 말과 같다. "서큘레이터"·"의류건조제습기"). kakao-reply.ts withFaqNumbers 가 쓴다 */
const ITEM_ALIAS_SET = new Set(ITEMS.flatMap((d) => d.aliases));
export function isItemName(key: string): boolean {
  return ITEM_ALIAS_SET.has(key);
}

/** AI 의 답에 합계가 모두 있는가 (검산: 합계의 값+단위가 답의 수 안에 있다) */
export function hasTotals(answer: string, combo: Combo): boolean {
  const tokens = new Set(numberSpans(answer).spans.map((s) => s.token));
  return combo.totals.every((t) => tokens.has(t));
}
