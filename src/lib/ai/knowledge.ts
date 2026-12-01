import { readFileSync } from "node:fs";
import path from "node:path";
import { foldDigits, normalizeText } from "./normalize";
import { publicHostnameFromEnv } from "../public-entry.mjs";
import { fillItemPrices, fillPriceSlots } from "./item-prices";
import type { PriceSettings } from "../estimate";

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

/** FAQ 안의 신청서 링크 자리. 손으로 주소를 적지 않고 설정에서 채운다 (fillFaq). 한 문장으로 바뀐다 */
export const APPLY_URL_MARK = "{{APPLY_URL}}";
/** 빈칸·대소문자가 달라도 같은 자리로 본다 (REVIEW-faqlink L4: "{{ APPLY_URL }}") */
const APPLY_URL_MARK_RE = /\{\{\s*APPLY_URL\s*\}\}/gi;
/** 바꾸고도 남은 자리의 조각 ("{{"·"}}"·APPLY_URL: 잘못 적은 자리, 재검수 R-L4 의 "{{APPLY_URL}"). 이 줄은 손님에게 내보내지 않는다 */
export const LEFTOVER_MARK_RE = /\{\{|\}\}|APPLY_URL/i;
/** 손님이 열 수 있는 https 공개 주소가 없을 때 자리에 넣는 문장 */
export const APPLY_URL_FALLBACK = "신청서 링크는 카카오톡 채팅으로 보내 드립니다.";
/** 주소가 있을 때 자리에 넣는 문장 (주소 뒤를 띄어 써서 링크가 조사와 붙지 않게) */
export const applyUrlSentence = (url: string) => `신청서는 ${url} 에서 적어 주세요.`;
/** 문의하기: 카카오톡 채널 채팅 (고정, REVIEW-faqlink L5: https) */
export const KAKAO_CHAT_URL = "https://pf.kakao.com/_cYxleX/chat";

/** 밖에서 쓸 수 없는 이름의 끝 (RFC 6761·8375 의 특별한 이름과 사내에서 흔한 것) */
const INTERNAL_TLD_RE = /\.(local|lan|internal|home|localdomain|localhost|arpa|invalid|test|example)$/;

/** 손님이 밖에서 열 수 없는 이름. host 는 URL 이 정리한 hostname (0x0a.0.0.3 → 10.0.0.3) */
function isInternalHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (!h.includes(".") && !h.includes(":")) return true; // "nas"·"localhost"
  if (INTERNAL_TLD_RE.test(h)) return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  // REVIEW-faqlink L1·재검수 R-L1: IPv6 주소는 모두 쓰지 않는다 (::ffff:·::10.10.10.3·64:ff9b:: NAT64 처럼 사내 IPv4 를 품은 모양이 많고,
  // 손님용 링크에 IPv6 주소를 그대로 쓸 일이 없다)
  if (h.includes(":")) return true;
  return false;
}

/** URL 로 읽어 https·사용자 정보 없음·밖에서 열 수 있는 이름일 때만 (REVIEW-faqlink M1: http 는 쓰지 않는다) */
function publicHttpsOrigin(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || u.username || u.password || isInternalHost(u.hostname)) return null;
  return u.origin;
}

/**
 * 신청서(손님 화면)의 주소: PUBLIC_BASE_URL (또는 예전 이름 PUBLIC_HOSTNAME) → https://<이름>/apply, 없으면 https 의 APP_BASE_URL 의 origin + /apply (경로는 버린다, L2).
 * http·손님이 열 수 없는 주소(사내 10.10.10.3 등)·깨진 값은 쓰지 않고 null (던지지 않는다. 값은 로그에 남기지 않는다).
 */
export function applyUrlFromEnv(env: Record<string, string | undefined>): string | null {
  let host: string | null = null;
  try {
    host = publicHostnameFromEnv(env);
  } catch {
    host = null;
  }
  // PUBLIC_HOSTNAME 은 이름만: 마지막 마디가 숫자뿐이면 IP 의 모양 (0x0a.0.0.3·1.2.3.4) 이므로 쓰지 않는다 (L1)
  if (host && !/(^|\.)(\d+|0x[0-9a-f]+)$/.test(host)) {
    const origin = publicHttpsOrigin(`https://${host}`);
    if (origin) return `${origin}/apply`;
  }

  const raw = env.APP_BASE_URL?.trim();
  if (!raw) return null;
  const origin = publicHttpsOrigin(raw);
  return origin ? `${origin}/apply` : null;
}

/** FAQ 의 {{ITEM_PRICES}} 를 품목 목록으로, {{APPLY_URL}} 을 한 문장으로 (주소가 없으면 카카오톡 채팅 안내 문장). AI·카카오 자동 답에 가기 전에 부른다 */
export function fillFaq(faq: string, applyUrl: string | null, prices?: PriceSettings): string {
  const sentence = applyUrl ? applyUrlSentence(applyUrl) : APPLY_URL_FALLBACK;
  // fix/ai-items: {{ITEM_PRICES}} → 추가렌탈·가구렌탈의 품목마다의 값, {{PRICE:…}} → 그 금액 (item-prices.ts).
  // REVIEW-ai-items M1: 값은 신청서·견적과 같은 가격 설정 (prices = loadPrices(db), ai/prices.ts). 없으면 처음 값
  const filled = prices ? fillItemPrices(fillPriceSlots(faq, prices), prices.addons) : fillItemPrices(fillPriceSlots(faq));
  return filled.replace(APPLY_URL_MARK_RE, () => sentence);
}

const MULT: Record<string, number> = { 만: 10000, 万: 10000, 천: 1000, 千: 1000, 백: 100, 百: 100 };
// 한글(조사 "에서"·"으로" 등)이 오면 링크는 거기서 끝난다 (REVIEW-faqlink L3. 한글 경로는 %-인코딩으로 적는다)
const LINK_RE = /(?:https?|hxxps?):\/\/[^\s<>"')\]\u1100-\u11ff\u3130-\u318f\uac00-\ud7af]+/gi;
const DOMAIN_RE = /(?<![a-z0-9@._-])(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9](?![a-z0-9-])/gi;

/** 글 속의 링크 (FAQ 에 있는 링크만 말할 수 있다) */
export function findLinks(text: string): string[] {
  const t = normalizeText(text);
  return [...t.matchAll(LINK_RE)].map((m) => {
    // 재검수 R-L3: 한글 뒤에 경로·쿼리의 글자(/ ? # \ %)가 이어지면 조사가 아니라 링크의 이어짐 ("…/apply가/../admin").
    // 빈칸까지를 한 링크로 보아, 허락된 링크와 다르게 만든다
    const after = t.slice((m.index ?? 0) + m[0].length);
    const tail = /^[\u1100-\u11ff\u3130-\u318f\uac00-\ud7af]+[/?#\\%]\S*/.exec(after);
    return (tail ? m[0] + tail[0] : m[0]).replace(/[.,!?。]+$/, "");
  });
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

/** digits: 숫자 부분의 자릿수 (쉼표·소수점 빼고, "1.2만" 은 2) */
export type NumberSpan = { token: string; start: number; end: number; digits: number };

/** numberTokens 와 같은 것 + 자리 (자리는 돌려주는 text 기준: 링크를 지우고 소문자로 한 글) */
export function numberSpans(text: string): { text: string; spans: NumberSpan[] } {
  // REVIEW-kakao-free M1: 아랍·데바나가리 등의 숫자도 ASCII 숫자로 읽는다 (한 글자씩 바꾸므로 자리는 같다)
  const t = foldDigits(withoutLinks(text).toLowerCase());
  const spans: NumberSpan[] = [];
  const re =
    /([¥$₩])?\s*(\d+(?:,\d{3})+(?!\d)|\d+(?:\.\d+)?)(?:\s*([만万천千])(?:\s*(\d+)\s*([천千백百]))?)?(?::(\d{2}))?\s*(엔|円|yen|jpy|원|달러|dollars?|usd|%|퍼센트|프로|시간|시|일|월|분|초|명|구|살|년|개|번|층|호|평|인)?/g;
  for (const m of t.matchAll(re)) {
    // 재검수 3 R3-L1: "4만 5천엔"·"4만5천엔" 은 하나의 45000엔 (둘로 나누지 않는다)
    const second = m[4] && m[5] && MULT[m[5]] < MULT[m[3]] ? Number(m[4]) * MULT[m[5]] : 0;
    const value = Number(m[2].replace(/,/g, "")) * (m[3] ? MULT[m[3]] : 1) + second;
    if (!Number.isFinite(value)) continue;
    const unit = (m[1] && UNIT_OF[m[1]]) || (m[7] ? (UNIT_OF[m[7]] ?? m[7]) : "");
    spans.push({ token: `${value}${m[6] ? `:${m[6]}` : ""}${unit}`, start: m.index, end: m.index + m[0].length, digits: m[2].replace(/\D/g, "").length });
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

/**
 * 금액으로 볼 수 (재검수 3 R3-M1: 놓치지 않는 쪽으로 단순하게):
 * 엔·원·$·% 가 붙은 것, 숫자가 3자리 이상인 것(뒤의 말 "세트"·"사이즈"·"L"·"년" 등과 상관없이), 값이 100 이상인 것("1.2만").
 * 크기·연도에도 경고가 나는 것은 괜찮다 (초안은 대표님이 보고 보낸다).
 */
const isAmountSpan = (s: NumberSpan) => isMoney(s.token) || s.digits >= 3 || valueOf(s.token) >= 100;
const valueOf = (token: string) => Number(/^(\d+(?:\.\d+)?)/.exec(token)?.[1] ?? NaN);

/** token: 초안의 금액의 "값+단위" (글자로 쓴 수는 WORD_NUMBER) */
export type AmountMention = { token: string; amount: string; lines: string[] };
export const WORD_NUMBER = "글자로 쓴 수(한글·한자·영어)";


/** FAQ 의 "- " 줄 (빈칸 줄은 뺀다). faq-select 의 faqEntries 와 같은 모양 */
function faqLines(faq: string): string[] {
  return faqForPrompt(faq)
    .split("\n")
    .map((l) => /^\s*[-*]\s+(.+)$/.exec(l)?.[1])
    .filter((l): l is string => !!l)
    .map((l) => normalizeText(l))
    .filter((l) => l && !/\(여기에[^)]*\)/.test(l) && !LEFTOVER_MARK_RE.test(l));
}

const EN_NUM = "zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|billion|half|dozen";
const NUM_WORD_BEFORE_UNIT = new RegExp(`(\\b(${EN_NUM})\\b|\\d\\s*k\\b|(?<![\\d.]\\s*)[만천백万千百])[^.!?。\\n]{0,12}?(yen|won|jpy|krw|円|엔|원)`, "i");

/** 재검수 3 R3-M1: 금액의 단위(yen·won·円·엔·원) 가까이에 수를 나타내는 말(thousand·twenty·만·천·백 등)이 있는지. 숫자에 붙은 만·천("4만 5천엔")은 숫자로 이미 읽으므로 뺀다 */
export function hasWordNumberNearCurrency(text: string): boolean {
  return NUM_WORD_BEFORE_UNIT.test(normalizeText(text).toLowerCase());
}

/** FAQ 한 줄 안의 금액 하나를 "품목 — 금액" 으로 짧게 (대표님이 어느 품목의 금액인지 볼 수 있게) */
function snippet(line: string, all: NumberSpan[], i: number): string {
  const s = all[i];
  const money = all.filter((x) => isMoney(x.token));
  const firstMoney = money[0] ?? s;
  const headFull = line.slice(0, firstMoney.start);
  const k = headFull.indexOf(" 안내 기준 금액");
  const head = (k >= 0 ? headFull.slice(0, k) : headFull.length > 40 ? `${headFull.slice(0, 40)}…` : headFull).trim();
  const tidy = (x: string) =>
    x
      .replace(/\([^)]*\)/g, " ") // 닫힌 괄호의 설명
      .replace(/[()]/g, " ") // 닫히지 않은 괄호 ("(세율 10%")
      .trim()
      .replace(/^(이고|이며|은|는|이|,|·)\s*/, "")
      .replace(/(\S{2,})(은|는)$/, "$1") // "탈거는"→"탈거"
      .replace(/\s+/g, " ")
      .trim();
  /** 금액 바로 앞의 품목 (앞 금액 또는 괄호 밖의 , 부터) */
  const nearOf = (idx: number): string => {
    const cur = all[idx];
    if (cur === firstMoney) {
      if (k < 0) return "";
      const at = headFull.indexOf("금액은", k);
      return at >= 0 ? tidy(headFull.slice(at + 3)) : ""; // "금액 40,000엔은" 처럼 "금액은" 이 없으면 품목 없음 (재검수 3 R3-L1)
    }
    const prevIdx = all.slice(0, idx).map((x, j) => [x, j] as const).filter(([x]) => isMoney(x.token)).pop()?.[1];
    const seg = line.slice(prevIdx !== undefined ? all[prevIdx].end : 0, cur.start);
    const c = lastTopLevelComma(seg);
    const raw = c >= 0 ? seg.slice(c + 1) : seg;
    let near = tidy(raw);
    // "전기담요 싱글 5,000엔·세미더블 6,000엔": "·" 로 이어지면 앞 품목의 이름(마지막 말 빼고)을 붙인다
    if (c < 0 && /^\s*·/.test(raw) && prevIdx !== undefined) {
      const words = nearOf(prevIdx).split(" ");
      if (words.length >= 2) near = `${words.slice(0, -1).join(" ")} ${near}`;
    }
    return near;
  };
  const near = nearOf(i);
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
    if (!isAmountSpan(s) || seen.has(s.token)) continue;
    seen.add(s.token);
    const bare = !isMoney(s.token);
    const found: string[] = [];
    for (const { line, spans: ls } of lines) {
      ls.forEach((x, i) => {
        if (!isMoney(x.token)) return;
        if (x.token === s.token || (bare && valueOf(x.token) === valueOf(s.token))) found.push(snippet(line, ls, i));
      });
    }
    out.push({ token: s.token, amount: src.slice(s.start, s.end).trim() || s.token, lines: [...new Set(found)] });
  }
  if (hasHangulNumber(text) || hasKanjiNumber(text) || hasWordNumberNearCurrency(text)) out.push({ token: WORD_NUMBER, amount: WORD_NUMBER, lines: [] });
  return out;
}

/**
 * 한글로 쓴 수 (재검수 R1): 단위가 붙은 한자어 수("만이천 정도"·"이만엔"·"삼천원")와 고유어 수+시각("열 시"·"열두 시").
 * FAQ 의 금액·시간은 숫자로 적으므로, 이런 수는 늘 FAQ 밖으로 본다.
 */
export function hasHangulNumber(text: string): boolean {
  // feat/kakao-gen-loosen: "다만 시외…" 의 "다만" 은 수가 아니다 ("다만시외" 가 "만+시" 로 걸렸다)
  const c = normalizeText(text).replace(/\s+/g, "").replace(/다만/g, "다_");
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
