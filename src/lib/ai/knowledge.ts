import { readFileSync } from "node:fs";
import path from "node:path";
import { normalizeText } from "./normalize";

/** 대표님이 고치는 FAQ 파일. AI_FAQ_FILE 로 바꿀 수 있다 (기본: <앱 폴더>/content/ai/faq-ko.md) */
export function faqPathFromEnv(env: Record<string, string | undefined>, cwd: string): string {
  const p = env.AI_FAQ_FILE?.trim();
  return p ? path.resolve(cwd, p) : path.join(cwd, "content", "ai", "faq-ko.md");
}

/** 질문마다 읽는다 (고친 내용이 다시 시작 없이 반영되게). 파일이 작으므로 부담이 없다. */
export function loadFaq(file: string): string {
  return readFileSync(file, "utf8");
}

/** AI 에게 보낼 부분: 대표님 메모(<!-- -->)는 뺀다 */
export function faqForPrompt(faq: string): string {
  return faq.replace(/<!--[\s\S]*?-->/g, "").trim();
}

const MULT: Record<string, number> = { 만: 10000, 万: 10000, 천: 1000, 千: 1000 };
const LINK_RE = /(?:https?|hxxps?):\/\/[^\s<>"')\]]+/gi;
const DOMAIN_RE = /(?<![a-z0-9@._-])(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9](?![a-z0-9-])/gi;

/** 글 속의 링크 (FAQ 에 있는 링크만 말할 수 있다) */
export function findLinks(text: string): string[] {
  return [...normalizeText(text).matchAll(LINK_RE)].map((m) => m[0].replace(/[.,!?。]+$/, ""));
}

/** 글 속의 도메인 모양 (scheme 이 없어도: "www.evil.example"·"open.kakao.com/o/…") — 재검수 R1 */
export function findDomains(text: string): string[] {
  return [...normalizeText(text).toLowerCase().matchAll(DOMAIN_RE)].map((m) => m[0]);
}

/** 링크·도메인을 지운 글 (낱말·숫자 검사용. 링크는 따로 검사한다) */
export function withoutLinks(text: string): string {
  return normalizeText(text).replace(LINK_RE, " ").replace(DOMAIN_RE, " ");
}

const UNIT_OF: Record<string, string> = {
  엔: "엔", 円: "엔", yen: "엔", jpy: "엔", "¥": "엔",
  원: "원", "₩": "원",
  달러: "$", dollar: "$", dollars: "$", usd: "$", $: "$",
  "%": "%", 퍼센트: "%", 프로: "%",
};

/**
 * 글 속의 숫자를 "값+단위" 로 (재검수 R1: 숫자를 낱낱이 떼지 않고 단위·시각과 묶어 FAQ 와 견준다).
 * "15,000엔"→"15000엔", "3만 엔"→"30000엔", "10:00"→"10:00", "10시"→"10시", "23구"→"23구", "1万2千円"→"10000"·"2000엔", "12000 정도"→"12000"
 */
export function numberTokens(text: string): string[] {
  return numberSpans(text).spans.map((s) => s.token);
}

export type NumberSpan = { token: string; start: number; end: number };

/** numberTokens 와 같은 것 + 자리 (자리는 돌려주는 text 기준: 링크를 지우고 소문자로 한 글) */
export function numberSpans(text: string): { text: string; spans: NumberSpan[] } {
  const t = withoutLinks(text).toLowerCase();
  const spans: NumberSpan[] = [];
  const re =
    /([¥$₩])?\s*(\d+(?:,\d{3})+(?!\d)|\d+(?:\.\d+)?)(?:\s*([만万천千]))?(?::(\d{2}))?\s*(엔|円|yen|jpy|원|달러|dollars?|usd|%|퍼센트|프로|시간|시|일|월|분|초|명|구|살|년|개|번|층|호|평|인)?/g;
  for (const m of t.matchAll(re)) {
    const value = Number(m[2].replace(/,/g, "")) * (m[3] ? MULT[m[3]] : 1);
    if (!Number.isFinite(value)) continue;
    const unit = (m[1] && UNIT_OF[m[1]]) || (m[5] ? (UNIT_OF[m[5]] ?? m[5]) : "");
    spans.push({ token: `${value}${m[4] ? `:${m[4]}` : ""}${unit}`, start: m.index, end: m.index + m[0].length });
  }
  return { text: t, spans };
}

/** 금액(엔·원·$·%) 인지 */
const isMoney = (token: string) => /(엔|원|\$|%)$/.test(token);

/** 품목을 가리키지 않는 말 (이것만 있으면 "무엇의 금액인지" 가 없는 것으로 본다) */
const GENERIC = new Set([
  "요금", "가격", "비용", "금액", "안내", "기준", "기본", "렌탈", "렌탈비", "렌탈료", "추가", "별도", "세금", "세율", "이용", "고객", "경우",
  "정도", "각각", "모두", "전부", "합계", "합쳐서", "원래", "현재", "지금", "하면", "하시면", "하고", "이며", "이고", "그리고", "또는", "에서",
  "it", "costs", "cost", "is", "the", "price", "fee", "yen", "about",
]);
const ENDINGS = ["으로는", "에서는", "이에요", "입니다", "이며", "이고", "이요", "으로", "에서", "까지", "부터", "에는", "은", "는", "이", "가", "을", "를", "의", "도", "에", "로", "와", "과", "만", "요"];

/** 금액 앞의 말(품목)만: 앞 금액 또는 , 、 ; 부터 그 금액까지 */
function itemWords(context: string): string[] {
  const out: string[] = [];
  for (const raw of context.match(/[가-힣a-z]{2,}/g) ?? []) {
    let w = raw;
    const e = ENDINGS.find((x) => w.endsWith(x));
    if (e && w.length - e.length >= 2) w = w.slice(0, -e.length);
    else if (e && raw.length <= 2) continue; // "업은"·"년은" 처럼 한 글자 말 + 토씨는 품목으로 보지 않는다
    if (!GENERIC.has(w) && !GENERIC.has(raw)) out.push(w);
  }
  return out;
}

const hasWord = (hay: string, w: string) => hay.includes(w) || (w.length >= 3 && /^[가-힣]/.test(w) && hay.includes(w.slice(0, 2)));

type MoneyAt = { token: string; context: string; words: string[] };
function moneyWithContext(text: string): MoneyAt[] {
  const { text: t, spans } = numberSpans(text);
  const out: MoneyAt[] = [];
  let from = 0;
  for (const s of spans) {
    if (!isMoney(s.token)) continue;
    const seg = t.slice(from, s.start);
    const cut = Math.max(seg.lastIndexOf(","), seg.lastIndexOf("、"), seg.lastIndexOf(";"));
    const context = cut >= 0 ? seg.slice(cut + 1) : seg;
    out.push({ token: s.token, context, words: itemWords(context) });
    from = s.end;
  }
  return out;
}

/**
 * 검수 M2: 금액이 FAQ 어딘가에 있는 것만으로는 부족하다. 답의 금액 앞의 품목 말이 모두
 * FAQ 의 한 줄에서 같은 금액의 바로 앞(품목) 또는 그 줄의 머리(첫 금액 앞)에 있어야 하고,
 * 그 줄의 다른 금액의 품목(예: 같은 줄의 "커튼 5,000엔")을 가리키면 안 된다.
 * 품목 말이 없는 금액("요금은 12,000엔"·"15,000엔에서 3,000엔 빼서")도 걸린다.
 * 걸린 것: "금액:품목" (품목이 없으면 "금액:품목 없음"). 말을 대충 보는 것이므로 관리 화면의 경고로 쓴다.
 */
export function unboundAmounts(answer: string, faqBody: string): string[] {
  type Occ = { token: string; ctx: string; head: string; siblings: string };
  const occ: Occ[] = [];
  for (const line of faqBody.split("\n")) {
    const ms = moneyWithContext(line);
    if (!ms.length) continue;
    const head = compact(ms[0].context);
    // 첫 금액의 품목은 "…금액은"·":" 뒤만 (앞은 줄의 머리)
    const first = ms[0].context;
    const cut = Math.max(first.lastIndexOf(":"), first.lastIndexOf("금액은") >= 0 ? first.lastIndexOf("금액은") + 3 : -1);
    const ctxs = ms.map((m, i) => compact(i === 0 && cut >= 0 ? first.slice(cut) : m.context));
    ms.forEach((m, i) => occ.push({ token: m.token, ctx: ctxs[i], head, siblings: ctxs.filter((_, j) => j !== i).join(" ") }));
  }
  const bad: string[] = [];
  for (const m of moneyWithContext(answer)) {
    const ok =
      m.words.length > 0 &&
      occ.some(
        (o) =>
          o.token === m.token &&
          m.words.every((w) => hasWord(o.ctx, w) || hasWord(o.head, w)) &&
          !m.words.some((w) => hasWord(o.siblings, w) && !hasWord(o.ctx, w)),
      );
    if (!ok) bad.push(`${m.token}:${m.words.join("·") || "품목 없음"}`);
  }
  return bad;
}

const compact = (s: string) => s.replace(/[^가-힣a-z0-9]/g, "");

/**
 * 한글로 쓴 수 (재검수 R1): 단위가 붙은 한자어 수("만이천 정도"·"이만엔"·"삼천원")와 고유어 수+시각("열 시"·"열두 시").
 * FAQ 의 금액·시간은 숫자로 적으므로, 이런 수는 늘 FAQ 밖으로 본다.
 */
export function hasHangulNumber(text: string): boolean {
  const c = normalizeText(text).replace(/\s+/g, "");
  return (
    /(?<![\d.])[일이삼사오육칠팔구]?[십백천만][일이삼사오육칠팔구십백천만]*(엔|원|円|정도|쯤|시|일|분|명|개|번|살|년|월|달|주|프로|퍼센트)/.test(c) ||
    /(한|두|세|네|다섯|여섯|일곱|여덟|아홉|열|열한|열두|스물|스무|서른|마흔|쉰)(시|시간|날|달)/.test(c)
  );
}

/** 한자로 쓴 수 ("一万二千円"·"二万円"·"三時") — 재검수 R1 */
export function hasKanjiNumber(text: string): boolean {
  const c = normalizeText(text).replace(/\s+/g, "");
  return /[〇一二三四五六七八九十百千万億]*[十百千万億][〇一二三四五六七八九十百千万億]*|[〇一二三四五六七八九十百千万]+(円|時|日|月|分|人|個|回)/.test(c);
}

/** FAQ 에 적힌 "값+단위" (AI 는 이것만 말할 수 있다) */
export function allowedAmounts(faq: string): Set<string> {
  return new Set(numberTokens(faqForPrompt(faq)));
}
