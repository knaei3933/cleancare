import { readFileSync } from "node:fs";
import path from "node:path";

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

const UNIT: Record<string, number> = { 만: 10000, 천: 1000 };

/**
 * 글 속의 금액을 숫자로 (예: "15,000엔"→15000, "3만 엔"→30000, "1만 5천엔"→15000, "¥8000"→8000).
 * 단위(엔·円·원·¥)가 붙은 것만 금액으로 본다.
 */
export function findAmounts(text: string): number[] {
  const out: number[] = [];
  const suffix = /((?:\d[\d,]*(?:\.\d+)?\s*[만천]?\s*)+)(엔|円|원|yen\b)/gi;
  for (const m of text.matchAll(suffix)) out.push(parseKoreanNumber(m[1]));
  const prefix = /[¥￥]\s*(\d[\d,]*(?:\.\d+)?)/g;
  for (const m of text.matchAll(prefix)) out.push(Number(m[1].replace(/,/g, "")));
  return out.filter((n) => Number.isFinite(n) && n > 0);
}

function parseKoreanNumber(s: string): number {
  let total = 0;
  for (const m of s.matchAll(/(\d[\d,]*(?:\.\d+)?)\s*([만천]?)/g)) {
    total += Number(m[1].replace(/,/g, "")) * (UNIT[m[2]] ?? 1);
  }
  return total;
}

/** FAQ 에 적힌 금액 (AI 는 이 금액만 말할 수 있다) */
export function allowedAmounts(faq: string): Set<number> {
  return new Set(findAmounts(faqForPrompt(faq)));
}
