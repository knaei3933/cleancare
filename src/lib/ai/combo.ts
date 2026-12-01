import { QTY_MAX_LIMIT } from "../addons";
import { DEFAULT_PRICES, type Tier } from "../estimate";
import { faqForPrompt, numberSpans } from "./knowledge";
import { compactKey, normalizeText } from "./normalize";

/**
 * fix/ai-combo: 여러 품목·여러 개의 값을 묻는 물음 ("침대 밑 수납함 3개랑 전등 하나 빌리면 얼마예요?").
 * 서버가 물음에서 품목과 개수를 읽고, 값의 표(estimate.ts DEFAULT_PRICES — 새 값을 만들지 않는다)로 품목마다의 값과 합계를 계산한다.
 * 값의 표의 값이 FAQ 의 그 품목의 값과 같을 때만 쓴다 (FAQ 와 다르면 계산하지 않고 보통의 길로).
 * 손님 글은 저장하지도, 로그에 찍지도 않는다.
 */

/** 품목: id(설정 addonGroups 의 id = DEFAULT_PRICES.addons 의 키), 답에 쓰는 이름, 물음에서 찾는 말(compactKey), FAQ 에서 값을 찾는 이름 */
type ComboItemDef = { id: string; name: string; aliases: string[]; faqName: string; overlap?: boolean };

/**
 * overlap: 기본렌탈·희망렌탈에서 고를 수 있는 품목 (그 칸에서 고르면 따로 청구하지 않는다 → 겹치는지는 담당자가 확인).
 * 이름이 모자라 둘 이상으로 읽히는 말(침대·책상·전기담요·TV)·값이 상담인 품목(에어컨)은 넣지 않는다 (AMBIGUOUS_WORDS)
 */
const ITEMS: ComboItemDef[] = [
  { id: "underbed_storage", name: "침대 밑 수납함", aliases: ["침대밑수납함", "침대밑서랍", "침대밑수납", "수납함", "서랍"], faqName: "침대 밑 수납함(서랍)" },
  { id: "light", name: "전등", aliases: ["실링라이트", "전등", "조명"], faqName: "전등(실링라이트)" },
  { id: "circulator", name: "서큘레이터", aliases: ["서큘레이터"], faqName: "서큘레이터(6조)" },
  { id: "clothes_dehumidifier", name: "의류건조 제습기", aliases: ["의류건조제습기"], faqName: "의류건조 제습기" },
  { id: "dehumidifier_6", name: "제습기", aliases: ["제습기"], faqName: "제습기(6조)" },
  { id: "steam_humidifier", name: "스팀가습기", aliases: ["스팀가습기", "가습기"], faqName: "스팀가습기(6조)" },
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
  { id: "monitor21", name: "모니터", aliases: ["모니터"], faqName: "모니터(21인치)" },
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
const AMBIGUOUS_WORDS = ["침대", "책상", "의자", "전기담요", "tv", "티비", "텔레비전", "에어컨", "스마트", "커버", "매트리스", "토퍼", "코타츠", "카펫", "자전거", "용량", "2년", "이년"];
/** 가전렌탈의 기본 요금 (기본렌탈은 몇 개를 골라도 같다) */
const BASE_RE = /가전기본렌탈|기본렌탈|기본요금|가전렌탈기본|가전렌탈/;
/** 값을 묻는 말 */
const PRICE_ASK_RE = /얼마|가격|요금|비용|금액|합계|총액|모두해서|다해서|전부해서|견적|추가|더하|더해/;
/** 기본 칸 안에서 바꾸는 물음 ("냉장고 대신 오븐 돼요?"): 더하는 값이 아니므로 계산하지 않는다 */
const SWAP_RE = /대신|바꾸|바꿔|변경|교체|빼고|빼면|말고/;

const NATIVE_COUNT: Record<string, number> = { 한: 1, 하나: 1, 두: 2, 둘: 2, 세: 3, 셋: 3, 석: 3, 네: 4, 넷: 4, 다섯: 5, 여섯: 6, 일곱: 7, 여덟: 8, 아홉: 9, 열: 10 };
/** 품목의 이름 바로 뒤의 개수 ("3개"·"3 개"·"하나"·"두 개"·"2대"·"2세트"). compactKey 의 모양에 건다 */
const QTY_AFTER_RE = /^(?:을|를|은|는|이|가|도|만)?(\d{1,3}|하나|다섯|여섯|일곱|여덟|아홉|한|두|둘|세|셋|석|네|넷|열)(개|대|세트|장|set)?/;

export type ComboLine = { id: string; name: string; unit: number; qty: number; overlap: boolean };
export type Combo = {
  /** 품목마다의 값 (물음에 나온 차례) */
  items: ComboLine[];
  /** 가전렌탈 1년 기본 요금 (물음에 기본렌탈이 있을 때) */
  base: Record<Tier, number> | null;
  /** 손님에게 보내는 글 (AI 가 쓰지 못했을 때도 이것). FAQ 의 세금·상담의 문장을 끝에 붙인다 */
  text: string;
  /** 합계의 "값+단위" (AI 의 답에 이것이 모두 있어야 한다: 검산) */
  totals: string[];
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
 * 물음에서 품목·개수를 읽고 계산한다. 계산하지 않을 때는 null (보통의 길로):
 * - 품목(기본 요금을 넣어) 이 둘 이상이거나, 한 품목이 2개 이상일 때만 (한 품목 1개는 지금의 FAQ 답으로 된다)
 * - 둘 이상으로 읽히는 말·모르는 품목이 남았거나, 개수가 1~QTY_MAX 밖이거나, 품목이 4가지를 넘거나, 값이 FAQ 와 다르면 null
 */
export function readCombo(customerText: string, faq: string): Combo | null {
  const key = compactKey(customerText);
  if (!key || SWAP_RE.test(key)) return null;
  let rest = key;
  const lines = faqLines(faq);
  const found = new Map<string, ComboLine & { at: number }>();
  const aliases = ITEMS.flatMap((def) => def.aliases.map((a) => ({ def, alias: a }))).sort((a, b) => b.alias.length - a.alias.length);
  for (const { def, alias } of aliases) {
    for (let at = rest.indexOf(alias); at >= 0; at = rest.indexOf(alias)) {
      const tail = rest.slice(at + alias.length);
      const q = QTY_AFTER_RE.exec(tail);
      // "한"·"세"·"네" 는 낱말의 처음일 수 있다 ("한번"·"세탁기"·"네요"): 단위가 붙거나 뒤가 토씨·끝일 때만 개수로 본다
      let qty = 1;
      let used = 0;
      if (q) {
        const word = q[1];
        const n = /^\d+$/.test(word) ? Number(word) : NATIVE_COUNT[word];
        const bare = !q[2] && /^(한|세|네|두|석|열)$/.test(word);
        if (!bare) {
          qty = n;
          used = q[0].length;
        }
      }
      if (!Number.isInteger(qty) || qty < 1 || qty > QTY_MAX_LIMIT) return null;
      const unit = DEFAULT_PRICES.addons[def.id];
      if (unit == null || !faqAgrees(lines, def.faqName, unit)) return null;
      const prev = found.get(def.id);
      if (prev) prev.qty += qty;
      else found.set(def.id, { id: def.id, name: def.name, unit, qty, overlap: !!def.overlap, at: key.indexOf(alias) });
      rest = `${rest.slice(0, at)}|${rest.slice(at + alias.length + used)}`;
    }
  }
  const hasBase = BASE_RE.test(rest);
  if (hasBase) rest = rest.replace(new RegExp(BASE_RE.source, "g"), "|");
  if (AMBIGUOUS_WORDS.some((w) => rest.includes(w))) return null;
  const items = [...found.values()].sort((a, b) => a.at - b.at).map(({ at: _at, ...x }) => x);
  if (items.length === 0 || items.length > 4) return null;
  if (items.some((x) => x.qty > QTY_MAX_LIMIT)) return null;
  const many = items.some((x) => x.qty >= 2);
  // 한 품목 1개는 지금의 FAQ 답으로 된다. 개수가 2 이상이면 값을 묻지 않아도 계산해 알린다 ("전등 2개 돼요?").
  // 여러 품목(기본 요금을 넣어)은 값을 묻거나 더하는 물음일 때만 ("기본렌탈 2개에 서큘레이터 추가하면?")
  if (!many && (items.length + (hasBase ? 1 : 0) < 2 || !PRICE_ASK_RE.test(key))) return null;
  if (!lines.some((l) => l.includes(TAX_NOTE))) return null;

  let base: Record<Tier, number> | null = null;
  if (hasBase) {
    const b = DEFAULT_BASE_1Y;
    if (!b || !baseAgrees(lines, b)) return null;
    base = b;
  }
  const parts = items.map((x) => `${x.name} ${yenText(x.unit)} × ${x.qty}개 = ${yenText(x.unit * x.qty)}`);
  const sum = items.reduce((s, x) => s + x.unit * x.qty, 0);
  const sentences: string[] = [];
  let totals: string[];
  if (base) {
    sentences.push(`가전렌탈 1년 기본 요금은 기본렌탈을 몇 개 고르셔도 같고 비제휴 ${yenText(base.non_affiliate)}, 제휴 ${yenText(base.affiliate)}, 제휴+후기 ${yenText(base.affiliate_review)}입니다.`);
    const t = { non_affiliate: base.non_affiliate + sum, affiliate: base.affiliate + sum, affiliate_review: base.affiliate_review + sum };
    sentences.push(`여기에 ${parts.join(", ")}을 더하면 합계는 비제휴 ${yenText(t.non_affiliate)}, 제휴 ${yenText(t.affiliate)}, 제휴+후기 ${yenText(t.affiliate_review)}입니다.`);
    totals = [t.non_affiliate, t.affiliate, t.affiliate_review].map((v) => `${v}엔`);
  } else {
    sentences.push(`안내 기준 금액은 ${parts.join(", ")}, 합계 ${yenText(sum)}입니다.`);
    totals = [`${sum}엔`];
  }
  if (items.some((x) => x.overlap)) sentences.push(OVERLAP_NOTE);
  sentences.push(TAX_NOTE);
  return { items, base, text: sentences.join(" "), totals };
}

/** 가전렌탈 1년의 기본 요금 (값의 표에 셋 다 있을 때만) */
const DEFAULT_BASE_1Y = ((): Record<Tier, number> | null => {
  const b = DEFAULT_PRICES.terms["1y"]?.base;
  return b && b.non_affiliate != null && b.affiliate != null && b.affiliate_review != null
    ? { non_affiliate: b.non_affiliate, affiliate: b.affiliate, affiliate_review: b.affiliate_review }
    : null;
})();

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
