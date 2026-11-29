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
  const t = withoutLinks(text).toLowerCase();
  const out: string[] = [];
  const re =
    /([¥$₩])?\s*(\d+(?:,\d{3})+(?!\d)|\d+(?:\.\d+)?)(?:\s*([만万천千]))?(?::(\d{2}))?\s*(엔|円|yen|jpy|원|달러|dollars?|usd|%|퍼센트|프로|시간|시|일|월|분|초|명|구|살|년|개|번|층|호|평|인)?/g;
  for (const m of t.matchAll(re)) {
    const value = Number(m[2].replace(/,/g, "")) * (m[3] ? MULT[m[3]] : 1);
    if (!Number.isFinite(value)) continue;
    const unit = (m[1] && UNIT_OF[m[1]]) || (m[5] ? (UNIT_OF[m[5]] ?? m[5]) : "");
    out.push(`${value}${m[4] ? `:${m[4]}` : ""}${unit}`);
  }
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
