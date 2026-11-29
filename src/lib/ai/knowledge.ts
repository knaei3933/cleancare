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

/** 괄호 밖의 마지막 , 、 ; 의 자리 (괄호 안의 "," 에서 자르지 않는다) */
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

/** 금액으로 볼 수: 엔·원·$·% 가 붙은 것, 또는 단위 없는 100 이상의 수 ("에어컨 탈거 15,000"·"JPY 15,000") */
const isAmountToken = (token: string) => isMoney(token) || (/^\d+(\.\d+)?$/.test(token) && Number(token) >= 100);
const valueOf = (token: string) => Number(/^(\d+(?:\.\d+)?)/.exec(token)?.[1] ?? NaN);

export type AmountMention = { amount: string; lines: string[] };
const SIZE_AFTER = /^\s*(사이즈|인치|inch|kg|키로|리터|l\b|cm|mm|m\b|조|장|평|종|세트|인용|합|"|畳)/;

/** FAQ 의 "- " 줄 (빈칸 줄은 뺀다). faq-select 의 faqEntries 와 같은 모양 */
function faqLines(faq: string): string[] {
  return faqForPrompt(faq)
    .split("\n")
    .map((l) => /^\s*[-*]\s+(.+)$/.exec(l)?.[1])
    .filter((l): l is string => !!l)
    .map((l) => normalizeText(l))
    .filter((l) => l && !/\(여기에[^)]*\)/.test(l));
}

/** FAQ 한 줄 안의 금액 하나를 "품목 — 금액" 으로 짧게 (대표님이 어느 품목의 금액인지 볼 수 있게) */
function snippet(line: string, all: NumberSpan[], i: number): string {
  const s = all[i];
  const firstMoney = all.find((x) => isMoney(x.token)) ?? s;
  const headFull = line.slice(0, firstMoney.start);
  const k = headFull.indexOf(" 안내 기준 금액");
  const head = (k >= 0 ? headFull.slice(0, k) : headFull.length > 40 ? `${headFull.slice(0, 40)}…` : headFull).trim();
  let near = "";
  if (s !== firstMoney) {
    const prev = [...all.slice(0, i)].reverse().find((x) => isMoney(x.token));
    const seg = line.slice(prev ? prev.end : 0, s.start);
    const c = lastTopLevelComma(seg);
    // 앞 금액의 괄호 설명·이음말("이고"·"이며"·"은")은 빼고 품목만
    near = (c >= 0 ? seg.slice(c + 1) : seg)
      .replace(/\([^)]*\)/g, " ")
      .trim()
      .replace(/^(이고|이며|이고요|은|는|이|,|·)\s*/, "")
      .trim();
  } else if (k >= 0) {
    near = headFull.slice(headFull.indexOf("금액은", k) + 3).trim();
  }
  return `${head}${near ? ` — ${near}` : ""} ${line.slice(s.start, s.end).trim()}`.replace(/\s+/g, " ").trim();
}

/**
 * 재검수 2 (코디네이터 판단): 관리 화면의 초안에 금액이 하나라도 있으면 늘 확인하게 한다 (품목 맞추기는 하지 않는다).
 * 금액마다 FAQ 에서 같은 금액이 있는 줄(품목 — 금액)을 늘어놓고, 없으면 lines 가 빈다(= FAQ 에 없는 금액).
 * 숫자 대신 글자로 쓴 수(한글·한자)도 하나로 낸다. faq-only 의 길(FAQ 줄 그대로)은 이것을 쓰지 않는다.
 */
export function amountMentions(text: string, faq: string): AmountMention[] {
  const { text: t, spans } = numberSpans(text);
  const src = normalizeText(text).length === t.length ? normalizeText(text) : t;
  const lines = faqLines(faq).map((line) => ({ line, spans: numberSpans(line).spans }));
  const out: AmountMention[] = [];
  const seen = new Set<string>();
  for (const s of spans) {
    if (!isAmountToken(s.token) || seen.has(s.token)) continue;
    // 단위 없는 수 뒤에 크기의 말이 붙으면 금액이 아니다 ("120사이즈"·"170L")
    if (!isMoney(s.token) && SIZE_AFTER.test(t.slice(s.end))) continue;
    seen.add(s.token);
    const bare = !isMoney(s.token);
    const found: string[] = [];
    for (const { line, spans: ls } of lines) {
      ls.forEach((x, i) => {
        if (!isMoney(x.token)) return;
        if (x.token === s.token || (bare && valueOf(x.token) === valueOf(s.token))) found.push(snippet(line, ls, i));
      });
    }
    out.push({ amount: src.slice(s.start, s.end).trim() || s.token, lines: [...new Set(found)] });
  }
  if (hasHangulNumber(text) || hasKanjiNumber(text)) out.push({ amount: "글자로 쓴 수(한글·한자)", lines: [] });
  return out;
}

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
