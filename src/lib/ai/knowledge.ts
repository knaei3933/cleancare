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
  "사이즈", "it", "costs", "cost", "is", "the", "price", "fee", "yen", "about",
]);
const ENDINGS = ["으로는", "에서는", "이에요", "입니다", "이며", "이고", "이요", "으로", "에서", "까지", "부터", "에는", "은", "는", "이", "가", "을", "를", "의", "도", "에", "로", "와", "과", "만", "요"];
/** 품목의 뒤에 붙는 "값" 의 말 ("설치비"→"설치") */
const COST_SUFFIX = ["비", "료"];

/** 금액 앞의 말(품목): 토씨를 떼고, 한 글자 말·품목이 아닌 말은 뺀다 */
function itemWords(context: string): string[] {
  const out: string[] = [];
  for (const raw of context.match(/[가-힣a-z]{2,}/g) ?? []) {
    let w = raw;
    const e = ENDINGS.find((x) => w.endsWith(x));
    if (e && w.length - e.length >= 2) w = w.slice(0, -e.length);
    else if (e && raw.length <= 2) continue; // "업은"·"년은" 처럼 한 글자 말 + 토씨는 품목으로 보지 않는다
    const c = COST_SUFFIX.find((x) => w.length >= 3 && w.endsWith(x));
    if (c && !GENERIC.has(w)) w = w.slice(0, -c.length);
    if (!GENERIC.has(w) && !GENERIC.has(raw)) out.push(w);
  }
  return out;
}

/** 수가 붙은 말 (재검수 R-M1: "1년"·"2년"·"20인치"·"6조"·"1개"·"100사이즈"·"3종") */
const QUAL_RE = /(\d+(?:\.\d+)?)\s*(개월|년|개|조|인치|사이즈|종|kg|합|층|장)/g;
function quals(context: string): string[] {
  return [...context.matchAll(QUAL_RE)].map((m) => `${Number(m[1])}${m[2]}`);
}

/** 괄호 밖의 마지막 , 、 ; 의 자리 (재검수 R-L1: 괄호 안의 ","에서 문맥을 자르지 않는다) */
function lastTopLevelComma(seg: string): number {
  let depth = 0;
  let at = -1;
  for (let i = 0; i < seg.length; i++) {
    const ch = seg[i];
    if (ch === "(" || ch === "[") depth++;
    else if ((ch === ")" || ch === "]") && depth > 0) depth--;
    else if (depth === 0 && (ch === "," || ch === "、" || ch === ";")) at = i;
  }
  return at;
}

type MoneyAt = { token: string; context: string; before: string; continues: boolean };
/** 금액마다: 품목의 문맥(앞 금액 또는 괄호 밖의 , 부터) 과 줄 처음부터 그 금액까지 */
function moneyWithContext(text: string): MoneyAt[] {
  const { text: t, spans } = numberSpans(text);
  const out: MoneyAt[] = [];
  let from = 0;
  for (const s of spans) {
    if (!isMoney(s.token)) continue;
    const seg = t.slice(from, s.start);
    const cut = lastTopLevelComma(seg);
    out.push({ token: s.token, context: cut >= 0 ? seg.slice(cut + 1) : seg, before: t.slice(0, s.start), continues: cut < 0 && from > 0 });
    from = s.end;
  }
  return out;
}

/**
 * 검수 M2 · 재검수 R-M1/R-L1: 초안의 금액(엔·원·$·%)이 FAQ 의 "같은 품목" 의 금액인지.
 * FAQ 의 금액마다 품목 문맥(ctx: 바로 앞, 첫 금액은 "…금액은"·":" 뒤)·줄의 머리(head: 첫 금액 앞 전부)·같은 줄의 다른 금액의 문맥(siblings)을 둔다.
 * 답의 금액은 품목 말(W: FAQ 어딘가에 있는 말만. 동사·FAQ 에 없는 말은 뺀다)과 수가 붙은 말(Q)로 본다. 같은 금액의 FAQ 자리 하나가 아래를 모두 채우면 통과:
 *  1. W 가 비어 있지 않다 (품목 없는 금액·계산은 걸림)
 *  2. Q 는 모두 ctx·head 의 수가 붙은 말에 있다 ("2년" 에 1년의 금액, "20인치" 에 27인치의 금액은 걸림)
 *  3. W 는 모두 ctx·head 에 낱말 그대로 있다 (앞 두 글자만 맞추지 않는다)
 *  4. W 의 하나가 ctx 에 있거나, head 의 괄호 밖에 있고 siblings 에는 없거나, Q 가 ctx 의 수와 맞는다 (같은 줄의 다른 품목을 가리키지 않게)
 *  5. ctx 에 수가 붙은 말이 있고 같은 줄의 다른 자리가 다른 수로 나뉘면, 그 자리에만 있는 말이나 맞는 수(Q)가 있어야 한다 ("제휴부동산 고객은 12,000엔"·"책상은 10,000엔")
 * 두 쪽이 부딪치면 걸리는 쪽(경고)으로 둔다. 관리 화면의 초안 경고·llm 모드의 checkAnswer 에만 쓰이고, faq-only(FAQ 줄 그대로)에는 걸리지 않는다.
 * 걸린 것: "금액:품목" (품목이 없으면 "금액:품목 없음").
 */
export function unboundAmounts(answer: string, faqBody: string): string[] {
  type Occ = { token: string; ctx: string; head: string; headOut: string; ctxQ: string[]; headQ: string[]; siblings: string; sibQ: string[] };
  const occ: Occ[] = [];
  for (const line of faqBody.split("\n")) {
    const ms = moneyWithContext(line);
    if (!ms.length) continue;
    const first = ms[0].context;
    const cut = Math.max(first.lastIndexOf(":"), first.lastIndexOf("금액은") >= 0 ? first.lastIndexOf("금액은") + 3 : -1);
    // 줄의 머리: 첫 금액의 품목 문맥 앞까지 (첫 품목의 "20인치"·"100사이즈" 를 머리에 넣지 않는다)
    const headRaw = cut >= 0 ? ms[0].before.slice(0, ms[0].before.length - first.length + cut) : ms[0].before;
    // FAQ 쪽만: 앞 금액과 "," 없이 이어지면("싱글 5,000엔·세미더블 6,000엔") 앞의 품목 문맥을 이어 붙인다
    const ctxRaw: string[] = [];
    ms.forEach((m, i) => {
      if (i === 0) ctxRaw.push(cut >= 0 ? first.slice(cut) : first);
      else ctxRaw.push(m.continues ? ctxRaw[i - 1] + m.context : m.context);
    });
    const ctxs = ctxRaw.map(compact);
    ms.forEach((m, i) =>
      occ.push({
        token: m.token,
        ctx: ctxs[i],
        head: compact(headRaw),
        headOut: compact(headRaw.replace(/\([^)]*\)/g, " ")),
        ctxQ: quals(ctxRaw[i]),
        headQ: quals(headRaw),
        siblings: ctxs.filter((_, j) => j !== i).join(" "),
        sibQ: ctxRaw.flatMap((c, j) => (j === i ? [] : quals(c))),
      }),
    );
  }
  const faqAll = compact(faqBody.toLowerCase());
  const bad: string[] = [];
  for (const m of moneyWithContext(answer)) {
    const W = itemWords(m.context).filter((w) => faqAll.includes(w));
    const Q = quals(m.context);
    const ok =
      W.length > 0 &&
      occ.some((o) => {
        if (o.token !== m.token) return false;
        if (!Q.every((q) => o.ctxQ.includes(q) || o.headQ.includes(q))) return false;
        if (!W.every((w) => o.ctx.includes(w) || o.head.includes(w))) return false;
        const inCtx = W.some((w) => o.ctx.includes(w));
        const qInCtx = Q.some((q) => o.ctxQ.includes(q));
        // 머리의 괄호 밖에 있는 말만 ("3종 세트(1인용 세탁기·…)" 의 "세탁기" 하나로는 세트의 금액이 아니다)
        const headOnly = W.some((w) => o.headOut.includes(w) && !o.siblings.includes(w));
        if (!(inCtx || headOnly || qInCtx)) return false;
        const splitByQ = o.ctxQ.length > 0 && o.sibQ.some((q) => !o.ctxQ.includes(q));
        // 수로 나뉜 줄(100사이즈/120사이즈 책상, 20/26/27인치)에서는 그 자리에만 있는 말이나 맞는 수가 있어야 한다 ("책상은 10,000엔" 은 경고)
        const ownCtxWord = W.some((w) => o.ctx.includes(w) && !o.siblings.includes(w));
        if (splitByQ && !ownCtxWord && !qInCtx) return false;
        return true;
      });
    if (!ok) bad.push(`${m.token}:${[...W, ...Q].join("·") || "품목 없음"}`);
  }
  return bad;
}

const compact = (s: string) => s.toLowerCase().replace(/[^가-힣a-z0-9]/g, "");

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
