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

/** 글 속의 링크 (FAQ 에 있는 링크만 말할 수 있다) */
export function findLinks(text: string): string[] {
  return [...normalizeText(text).matchAll(/https?:\/\/[^\s<>"')\]]+/gi)].map((m) => m[0].replace(/[.,!?。]+$/, ""));
}

/**
 * 글 속의 모든 숫자 (REVIEW-ai H1: 단위로 판단하지 않는다. 날짜·시간·퍼센트·금액 모두).
 * 정규화(전각→반각, 폭 없는 글자 지움) 뒤에 읽는다. 링크 안의 숫자는 빼고 (링크는 따로 검사).
 * "15,000"→15000, "3만"→30000, "1万2千"→10000·2000, "10:00"→10·0, "1.2만"→12000
 */
export function findNumbers(text: string): number[] {
  const t = normalizeText(text).replace(/https?:\/\/[^\s<>"')\]]+/gi, " ");
  const out: number[] = [];
  for (const m of t.matchAll(/(\d+(?:,\d{3})+(?!\d)|\d+(?:\.\d+)?)\s*([만万천千])?/g)) {
    const n = Number(m[1].replace(/,/g, "")) * (m[2] ? MULT[m[2]] : 1);
    if (Number.isFinite(n)) out.push(n);
  }
  return out;
}

/** 한글로 쓴 금액 ("만 이천 엔"·"이만엔"·"삼천원"). FAQ 의 금액은 숫자로 적으므로, 이런 금액은 늘 FAQ 밖으로 본다 */
export function hasHangulAmount(text: string): boolean {
  const c = normalizeText(text).replace(/\s+/g, "");
  return /(?<![\d.])[일이삼사오육칠팔구십백천만]*[십백천만][일이삼사오육칠팔구십백천만]*(엔|원|円)/.test(c);
}

/** FAQ 에 적힌 숫자 (AI 는 이 숫자만 말할 수 있다). "1만 5천엔" 처럼 나눠 적은 값의 합도 넣는다 */
export function allowedAmounts(faq: string): Set<number> {
  const body = faqForPrompt(faq);
  const set = new Set(findNumbers(body));
  for (const m of normalizeText(body).matchAll(/(?:\d+(?:\.\d+)?\s*[만万천千]\s*)+\d*/g)) {
    const parts = findNumbers(m[0]);
    if (parts.length > 1) set.add(parts.reduce((a, b) => a + b, 0));
  }
  return set;
}
