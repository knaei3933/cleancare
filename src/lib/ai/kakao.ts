import { createHash, timingSafeEqual } from "node:crypto";
import { HANDOFF_TEXT, isHumanRequestedInput, isPureHumanRequestInput, MAX_ANSWER_CHARS } from "./policy";
import type { RateLimiter } from "./rate-limit";
import type { FaqPick } from "./faq-select";
import { KAKAO_REPLY_BUDGET_MS, kakaoReply, type KakaoStep } from "./kakao-reply";
import { AI_FIRST_NOTE, type ReplyDeps, type ReplyResult } from "./reply";

/**
 * 카카오 i 오픈빌더 스킬 (POST /api/kakao/skill).
 * - KAKAO_SKILL_ENABLED=true 일 때만 동작 (기본은 꺼짐 → 404). 비즈니스 인증을 받은 뒤에 켠다.
 * - 오픈빌더의 스킬 설정에서 헤더 SECRET_HEADER 에 KAKAO_SKILL_SECRET 과 같은 값을 넣는다.
 * - 스킬의 제한 시간은 5초 (고정). deadlineMs(기본 4초) 안에 답이 나오면 그대로,
 *   늦으면 useCallback:true 를 돌려주고 뒤에서 callbackUrl 로 답을 보낸다 (블록의 Callback 설정을 켠 경우).
 * - 기본 답은 손님 글·답·사용자 키를 저장하지도, 로그에 찍지도 않는다.
 *   contactLink 는 연결되지 않은 상담만 마스크한 최소 모형을 저장할 수 있다 (원문은 저장하지 않는다).
 */
export const SECRET_HEADER = "x-cleancare-skill-secret";
export const CALLBACK_WAIT_TEXT = "답변을 준비하고 있어요. 잠시만 기다려 주세요.";
export const RATE_LIMITED_TEXT = "메시지가 많아 잠시 후 다시 보내 주세요.";
const DEFAULT_CALLBACK_HOSTS = ["bot-api.kakao.com"];
export const MAX_BODY_BYTES = 64 * 1024;
const DEFAULT_DEADLINE_MS = 4000;
export const CALLBACK_POST_TIMEOUT_MS = 10_000;
/** 카카오의 발화 글자 수 위. 넘으면 AI 에 보내지 않고 정해진 답 */
export const MAX_UTTERANCE_CHARS = 1000;
/**
 * 카카오 스킬의 몸 읽기 시간. 카카오는 5초 안에 답을 받아야 하므로, 몸을 3초에 다 못 보내는 상대는 카카오가 아니다.
 * (BODY_READ_TIMEOUT_MS 10초는 다른 곳에서 쓰는 기본값)
 */
export const KAKAO_BODY_READ_TIMEOUT_MS = 3000;

/**
 * 카카오의 자동 답 (kakao-reply.ts kakaoReply): 인사는 정해진 글, 그 밖은 AI 가 FAQ 항목 번호를 고르고,
 * 맞으면 그 항목을 근거로 AI 가 답을 쓴다 (걸리면 그 항목의 문장 그대로). 맞는 항목이 없으면 FAQ 를 근거로 짧게 자유롭게 답한다
 * (오너의 결정 11/30. 검사에 걸리면 넘기는 글). 서비스와 관계없는 이야기는 정해진 안내.
 * KAKAO_REPLY_MODE 는 예전처럼 비우거나 faq-only (llm 은 시작할 때 거절): 자유 답은 이 설정과 상관없이 위의 좁은 길로만 간다.
 */
/**
 * REVIEW-tunnel 재검수 L5: 공개(PUBLIC_BASE_URL)했을 때 비밀의 최소 길이.
 * 틀린 비밀의 잠금은 맞는 비밀을 막지 않으므로(M1), 밖에서는 비밀의 길이가 맞히기 어려움의 전부다.
 * README-ko 11장의 만드는 법(randomBytes(24) 의 base64url)이 딱 32자.
 */
export const PUBLIC_SECRET_MIN_CHARS = 32;
export const BOT_ID_INVALID_LOG =
  "kakao skill: KAKAO_BOT_ID is set but empty after normalizing (only \"!\" or spaces) or longer than 64 characters; /api/kakao/skill answers 403 until it is fixed or emptied";
export const WEAK_SECRET_LOG =
  "kakao skill: KAKAO_SKILL_SECRET is shorter than 32 characters while PUBLIC_BASE_URL is set; /api/kakao/skill answers 503 until it is replaced";

export type KakaoConfig = {
  enabled: boolean;
  secret: string | null;
  callbackHosts: string[];
  botId?: string | null;
  /** 켜져 있고 공개했는데 비밀이 32자보다 짧다 → 스킬은 503 (값은 어디에도 남기지 않는다) */
  secretTooShort?: boolean;
  /**
   * REVIEW-kakao-fix L1: KAKAO_BOT_ID 에 무엇인가 적었는데 맞춘 뒤에 남는 것이 없다("!"·"!!")·너무 길다 → 설정의 잘못.
   * 확인을 끄지 않고, 모든 요청을 403 으로 (거절하는 쪽으로 넘어진다)
   */
  botIdInvalid?: boolean;
};

/** 공개했는가: PUBLIC_BASE_URL(또는 예전 이름 PUBLIC_HOSTNAME)에 무엇이든 적혀 있으면 (모양이 틀린 값은 서버 시작이 따로 멈춘다) */
function isPublic(env: Record<string, string | undefined>): boolean {
  return (env.PUBLIC_BASE_URL ?? "").trim() !== "" || (env.PUBLIC_HOSTNAME ?? "").trim() !== "";
}

export function kakaoConfigFromEnv(env: Record<string, string | undefined>): KakaoConfig {
  const mode = env.KAKAO_REPLY_MODE?.trim().toLowerCase() ?? "";
  if (mode === "llm") {
    throw new Error("KAKAO_REPLY_MODE=llm 은 쓸 수 없습니다. 카카오 자동 답은 faq-only 뿐입니다 (.env 에서 비우거나 faq-only 로). AI 가 쓴 답은 관리 화면의 'AI 답변 초안' 에서만 씁니다.");
  }
  if (mode !== "" && mode !== "faq-only") throw new Error("KAKAO_REPLY_MODE 는 비우거나 faq-only 로 적습니다.");
  const secret = env.KAKAO_SKILL_SECRET?.trim() ?? "";
  const hosts = (env.KAKAO_CALLBACK_HOSTS ?? "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  const enabled = env.KAKAO_SKILL_ENABLED?.trim().toLowerCase() === "true";
  const rawBotId = env.KAKAO_BOT_ID?.trim() ?? "";
  const botId = normalizeBotId(rawBotId);
  return {
    enabled,
    secret: secret.length >= 16 ? secret : null,
    secretTooShort: enabled && isPublic(env) && secret.length < PUBLIC_SECRET_MIN_CHARS,
    callbackHosts: hosts.length ? hosts : DEFAULT_CALLBACK_HOSTS,
    // 선택: 오픈빌더의 봇 ID. 적으면 몸의 bot.id 가 같을 때만 답한다 (비밀이 새어도 다른 봇에서 부르지 못하게)
    // 오픈빌더 화면의 ID(24자리 16진)를 그대로 적어도 되게, 몸의 bot.id 와 같은 모양으로 맞춘다 (normalizeBotId)
    // 비우면(공백뿐 포함) 확인하지 않는다. 적었는데 맞춘 뒤에 비면 botIdInvalid (모두 403)
    botId,
    botIdInvalid: rawBotId !== "" && botId === null,
  };
}

/** bot.id 의 길이 위 (카카오의 bot.id 는 25자 안팎). 넘으면 맞추지 않고 그대로 맞지 않음(403) */
export const MAX_BOT_ID_CHARS = 64;

/**
 * bot.id 를 같은 모양으로: 앞뒤 공백을 지우고 끝의 "!" 를 뗀다 (카카오가 몸에 보내는 bot.id 는 화면의 ID 끝에 "!" 가 붙는 등 모양이 다르다).
 * 문자열이 아니거나, MAX_BOT_ID_CHARS 보다 길거나, 남는 것이 없으면 null.
 * REVIEW-kakao-fix M1: 정규식(/!+$/)은 "!" 가 이어진 뒤 다른 글자가 오면 시간이 길이의 제곱으로 늘었다. 길이를 먼저 보고, 끝에서부터 세어 뗀다.
 */
export function normalizeBotId(v: unknown): string | null {
  if (typeof v !== "string" || v.length > MAX_BOT_ID_CHARS) return null;
  const t = v.trim();
  let end = t.length;
  while (end > 0 && t.charCodeAt(end - 1) === 0x21 /* ! */) end--;
  return t.slice(0, end).trim() || null;
}

/** 몸의 bot.id 와 설정의 봇 ID 가 같은가 (둘 다 normalizeBotId 한 뒤에 비교. 설정이 없으면 늘 false) */
export function botIdMatches(given: unknown, expected: string | null | undefined): boolean {
  const a = normalizeBotId(given);
  const b = normalizeBotId(expected);
  return a !== null && b !== null && a === b;
}

/** 로그용: bot.id 의 모양만 (길이와 끝 글자의 종류). 값 자체는 남기지 않는다 */
export function botIdShape(v: unknown): string {
  if (v === undefined || v === null) return "missing";
  if (typeof v !== "string") return `type=${typeof v}`;
  const last = v.at(-1);
  const kind =
    last === undefined ? "none"
    : last === "!" ? "bang"
    : /[0-9]/.test(last) ? "digit"
    : /[a-f]/i.test(last) ? "hex-letter"
    : /[a-z]/i.test(last) ? "letter"
    : /\s/.test(last) ? "space"
    : "other";
  return `len=${v.length} last=${kind}`;
}

export type RejectReason =
  | "bot_id_mismatch"
  | "bot_id_config_invalid"
  | "rate_limited_user"
  | "rate_limited_total"
  | "auth_fail_locked"
  | "body_too_large"
  | "bad_json"
  | "no_utterance";

/**
 * 거절의 한 줄 로그: 이유의 종류와 상태(+ 정해진 모양의 detail)만.
 * 몸·발화·사용자 키·헤더의 값·보낸 곳(IP)은 넣지 않는다 (detail 은 이 파일·route 가 만든 고정 모양만 넘긴다).
 * REVIEW-kakao-fix L2: 이유마다 1분에 한 줄까지 (그 사이의 수는 다음 줄에). 횟수 제한·400·403 도 429 와 같다.
 * 상태는 이유의 종류(고정된 몇 개)마다 두 수뿐이라 늘지 않는다.
 */
export const REJECT_LOG_EVERY_MS = 60_000;
const rejectLog = new Map<RejectReason, { at: number; suppressed: number }>();

/** 같은 손님에게 "AI 가 먼저 답한다" 는 말을 도마다 붙이지 않게 하는 짧은 기억 (재시작하면 다시 한 번) */
const BOT_FIRST_REPEAT_MS = 12 * 3600_000;
const BOT_FIRST_MEMORY_MAX = 1_000;
const botFirstSeen = new Map<string, number>();

function botFirstSeenRecently(key: string, now: number): boolean {
  const at = botFirstSeen.get(key);
  return at !== undefined && now - at < BOT_FIRST_REPEAT_MS;
}

function markBotFirstSeen(key: string, now: number): void {
  botFirstSeen.set(key, now);
  if (botFirstSeen.size <= BOT_FIRST_MEMORY_MAX) return;
  const cutoff = now - BOT_FIRST_REPEAT_MS;
  for (const [k, at] of botFirstSeen) {
    if (at < cutoff) botFirstSeen.delete(k);
  }
  while (botFirstSeen.size > BOT_FIRST_MEMORY_MAX) {
    const oldest = [...botFirstSeen.entries()].sort((a, b) => a[1] - b[1])[0];
    if (!oldest) break;
    botFirstSeen.delete(oldest[0]);
  }
}

/** 테스트용: "AI 가 먼저 답한다" 의 한마디 기억을 지운다 */
export function resetBotFirstSeen(): void {
  botFirstSeen.clear();
}
export function logReject(reason: RejectReason, status: number, detail?: string, now: number = Date.now()): void {
  const st = rejectLog.get(reason) ?? { at: Number.NEGATIVE_INFINITY, suppressed: 0 };
  rejectLog.set(reason, st);
  if (now - st.at < REJECT_LOG_EVERY_MS) {
    st.suppressed++;
    return;
  }
  const more = st.suppressed ? `${st.suppressed} more since the last line` : "";
  st.at = now;
  st.suppressed = 0;
  const extra = [detail, more].filter(Boolean).join("; ");
  console.warn(`kakao skill: rejected ${reason} status=${status}${extra ? ` (${extra})` : ""}`);
}

/** 비밀을 계속 틀려 잠근 곳의 429 (밖의 누구나 끝없이 만들 수 있다) */
export function logAuthFailLocked(now: number = Date.now()): void {
  logReject("auth_fail_locked", 429, undefined, now);
}
/** 테스트용: 거절 로그의 간격을 처음으로 */
export function resetRejectLog(): void {
  rejectLog.clear();
}

/** 길이와 상관없이 시간이 일정한 비교 (두 값의 SHA-256 을 비교) */
export function secretMatches(given: string | null | undefined, expected: string | null | undefined): boolean {
  if (!given || !expected) return false;
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

/** 콜백 주소: https, 허용한 호스트와 똑같은 이름, 기본 포트, 아이디·비밀번호 없음, IP 주소 아님 */
export function isAllowedCallbackUrl(raw: unknown, hosts: string[]): raw is string {
  if (typeof raw !== "string" || !raw) return false;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" || u.port !== "" || u.username || u.password) return false;
  const host = u.hostname.toLowerCase();
  if (host.startsWith("[") || /^\d+(\.\d+){3}$/.test(host)) return false;
  return hosts.includes(host);
}

/** 몸을 다 받기까지의 시간 제한 (재검수 L6: 비밀을 아는 상대가 몸을 보내다 멈춰도 연결을 오래 잡지 않게) */
export const BODY_READ_TIMEOUT_MS = 10_000;

/**
 * 몸을 max 바이트까지만, timeoutMs 안에 읽는다 (REVIEW-ai M1·재검수 L6).
 * 넘치면 413, 늦으면 408. 어느 쪽이든 읽기를 멈춘다(cancel). content-length 가 없는 chunked 몸에도 듣는다.
 */
export async function readBodyLimited(
  body: ReadableStream<Uint8Array> | null,
  max: number,
  timeoutMs = BODY_READ_TIMEOUT_MS,
): Promise<{ ok: true; text: string } | { ok: false; status: 408 | 413 }> {
  if (!body) return { ok: true, text: "" };
  const reader = body.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<"timeout">((r) => (timer = setTimeout(() => r("timeout"), timeoutMs)));
  try {
    for (;;) {
      const next = await Promise.race([reader.read(), timeout]);
      if (next === "timeout") {
        // 재검수 2 L6': 진짜 서버의 몸(IncomingMessage 를 감싼 것)은 멈춘 채로 cancel 이 끝나지 않는다. 기다리지 않고 바로 408.
        void reader.cancel().catch(() => {});
        return { ok: false, status: 408 };
      }
      if (next.done) break;
      total += next.value.byteLength;
      if (total > max) {
        void reader.cancel().catch(() => {}); // 같은 까닭으로 기다리지 않는다
        return { ok: false, status: 413 };
      }
      parts.push(next.value);
    }
  } finally {
    clearTimeout(timer);
  }
  return { ok: true, text: Buffer.concat(parts).toString("utf8") };
}

export function skillText(text: string) {
  return { version: "2.0", template: { outputs: [{ simpleText: { text } }] } };
}
type SkillQuickReply = { label: string; action: "message"; messageText: string };

/**
 * 내용 없이 사람만 찾는 글의 정해진 답. 담당자 응답으로 넘어간다는 약속(HANDOFF_TEXT)은 하지 않는다.
 * 바로연결은 카카오 전용 블록에 이미 있는 [신청하기]·[내 신청] 과 같은 모양으로 둔다.
 */
export const BOT_FIRST_REPLY_TEXT =
  "AI 상담봇이 먼저 안내해 드려요. 궁금한 내용(가격·신청 방법·일정 등)을 말씀해 주시면 바로 답변드릴게요. 필요한 경우 담당자가 이어서 답변드립니다.";
export const BOT_FIRST_QUICK_REPLIES: readonly SkillQuickReply[] = [
  { label: "신청하기", action: "message", messageText: "신청하기" },
  { label: "내 신청", action: "message", messageText: "내 신청" },
];
export function botFirstSkillText() {
  return {
    version: "2.0" as const,
    template: {
      outputs: [{ simpleText: { text: BOT_FIRST_REPLY_TEXT } }],
      quickReplies: BOT_FIRST_QUICK_REPLIES,
    },
  };
}
function callbackAck() {
  return { version: "2.0", useCallback: true, data: { text: CALLBACK_WAIT_TEXT } };
}

/** 카카오 simpleText 의 글자 수 위 (policy.ts 의 MAX_ANSWER_CHARS 와 같은 값) */
export const KAKAO_TEXT_MAX_CHARS = MAX_ANSWER_CHARS;
/** 잘랐을 때 끝에 붙이는 한 줄 */
export const KAKAO_CUT_NOTE = "자세한 내용은 담당자가 안내드리겠습니다.";
const CUT_MARKS = "。．.!?\n";

/**
 * 손님에게 가는 글을 카카오의 1000자 안으로 (즉시 답·콜백 둘 다).
 * 1000자 이하는 그대로 (HANDOFF 등 정해진 글은 짧아서 바뀌지 않는다).
 * 넘으면 앞쪽을 문장의 끝(。．.!?\n)에서 자르고, 끝에 KAKAO_CUT_NOTE 를 한 줄로 붙인다.
 * 앞쪽 절반 안에 문장의 끝이 없으면 그 자리에서 자른다 (서로게이트 쌍은 쪼개지 않는다).
 */
export function fitKakaoText(text: string): string {
  if (text.length <= KAKAO_TEXT_MAX_CHARS) return text;
  const budget = KAKAO_TEXT_MAX_CHARS - KAKAO_CUT_NOTE.length - 1;
  let head = text.slice(0, budget);
  let cut = -1;
  for (let i = head.length - 1; i >= Math.floor(budget / 2); i--) {
    if (CUT_MARKS.includes(head[i])) {
      cut = i;
      break;
    }
  }
  if (cut >= 0) head = head.slice(0, cut + 1);
  else if (/[\uD800-\uDBFF]$/.test(head)) head = head.slice(0, -1);
  return `${head.trimEnd()}\n${KAKAO_CUT_NOTE}`;
}

/** 콜백 응답의 몸은 이만큼만 읽는다 */
export const CALLBACK_RESPONSE_MAX_BYTES = 4096;
/** 로그에 남기는 status·message 의 길이 위 */
const CALLBACK_LOG_FIELD_MAX = 200;

/** 콜백이 실패했을 때. message 에는 카카오가 돌려준 status·message 만 (주소·손님 글·답은 넣지 않는다) */
export class CallbackError extends Error {}

async function readPrefix(body: ReadableStream<Uint8Array> | null, max: number): Promise<string> {
  if (!body) return "";
  const reader = body.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < max) {
      const next = await reader.read();
      if (next.done) return Buffer.concat(parts).toString("utf8");
      parts.push(next.value);
      total += next.value.byteLength;
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
  return Buffer.concat(parts).subarray(0, max).toString("utf8");
}

function logField(v: unknown): string {
  const s = typeof v === "string" ? v : v === undefined ? "(none)" : JSON.stringify(v) ?? "(none)";
  return s.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, CALLBACK_LOG_FIELD_MAX);
}

/**
 * 콜백 주소로 답을 보낸다. 주소를 다시 확인하고, 다른 곳으로 보내는 응답(3xx)은 따라가지 않는다.
 * 카카오는 실패해도 HTTP 200 에 몸의 "status":"FAIL" 로 답할 때가 있다 → 몸을 4KiB 까지 읽고, status 가 SUCCESS 가 아니면 던진다.
 */
export async function postToCallback(url: string, payload: unknown, hosts: string[], fetchImpl: typeof fetch = fetch): Promise<void> {
  if (!isAllowedCallbackUrl(url, hosts)) throw new Error("callback url not allowed");
  const res = await fetchImpl(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
    redirect: "manual",
    signal: AbortSignal.timeout(CALLBACK_POST_TIMEOUT_MS),
  });
  if (res.status < 200 || res.status >= 300) {
    await res.body?.cancel().catch(() => {});
    throw new CallbackError(`http ${res.status}`);
  }
  const text = await readPrefix(res.body, CALLBACK_RESPONSE_MAX_BYTES);
  let parsed: { status?: unknown; message?: unknown } | null = null;
  try {
    const v: unknown = JSON.parse(text);
    if (v && typeof v === "object") parsed = v as { status?: unknown; message?: unknown };
  } catch {
    parsed = null;
  }
  if (!parsed) throw new CallbackError("status=(unreadable body)");
  if (parsed.status !== "SUCCESS") throw new CallbackError(`status=${logField(parsed.status)} message=${logField(parsed.message)}`);
}

export type KakaoDeps = {
  config: KakaoConfig;
  reply: ReplyDeps;
  limiter: RateLimiter;
  /** 모두 합친 횟수 (사용자 키를 바꿔 가며 부르는 것 막기). 없으면 보지 않는다 */
  totalLimiter?: RateLimiter;
  deadlineMs?: number;
  /** 요청이 닿은 때 (ms). 몸을 읽는 데 쓴 시간도 카카오의 5초에 들어가므로, 남은 시간만 AI 를 기다린다 */
  startedAt?: number;
  now?: () => number;
  postCallback?: (url: string, payload: unknown) => Promise<void>;
  /**
   * 사람을 찾는 글이 오면 대표 화면의 "새 소식"으로 정해진 한 줄만 남긴다 (손님 글은 DB 에 넘기지 않는다).
   * utterance 는 대표의 카카오 알림(앞 60자)에만 쓴다.
   */
  onHumanRequested?: (userId: unknown, utterance: string) => Promise<void>;
  /**
   * feat/kakao-flow: 답(스킬 2.0)에 붙일 것 (이어진 신청의 상태 카드·[내 신청]). 사용자 키를 받아 "답을 고치는 함수"를 돌려준다.
   * AI 의 답 자체는 바꾸지 않는다. 늦으면(EXTRAS_WAIT_MS) 붙이지 않고, 실패해도 답은 그대로.
   */
  extras?: (userId: unknown) => Promise<((json: unknown) => unknown) | null>;
  /**
   * feat/kakao-autolink-2: 아직 연결되지 않은 손님이 신청번호·전화·이름 같은 연결 단서를 보낼 때 먼저 답한다.
   * null 이면 기존 AI 답을 그대로 쓴다. 실패를 AI 흐름이 막지 않게 여기서 잡는다.
   */
  contactLink?: (userId: unknown, utterance: string) => Promise<unknown | null>;
};
/** 상태 카드를 기다리는 최대 시간 (DB 만 본다) */
export const EXTRAS_WAIT_MS = 800;
export type KakaoResult = { status: number; json?: unknown; background?: Promise<void> };

function textOf(r: ReplyResult): string {
  if (r.kind === "answer" || r.kind === "handoff") return fitKakaoText(r.text);
  return HANDOFF_TEXT;
}

/**
 * 손님에게 무엇을 왜 돌려주었는가의 한 줄 로그 (카카오에 답할 때마다, 즉시 답·콜백 둘 다).
 * 넣는 것은 정해진 코드뿐: 종류(answer|handoff|error)·이유의 코드·길(sync|callback)·걸린 ms,
 * faq-select 를 거쳤으면 AI 가 고른 FAQ 번호와 AI 의 생 답의 모양.
 * 손님 글·답·AI 의 글·사용자 키·콜백 주소·비밀은 넣지 않는다.
 */
export type KakaoReplyLog = {
  kind: "answer" | "handoff" | "error";
  reason: string;
  path: "sync" | "callback";
  ms: number;
  pick?: FaqPick;
  status?: number;
  /** FAQ_FALLBACK 의 까닭 (정해진 코드: AMOUNT·RISK·DEADLINE·TIMEOUT·AI_HANDOFF 등), 자유 답을 다시 쓰게 한 까닭 (RETRY_<코드>) */
  cause?: string;
};
/**
 * 단계에 따른 이유의 코드: 인사 → GREETING, AI 를 거치지 않은 FAQ 그대로(가격 안내 줄) → FAQ,
 * FAQ 를 근거로 AI 가 쓴 답 → FAQ_GEN, 그 답이 검사에 걸리거나 AI 가 실패해 고른 FAQ 의 문장 그대로 → FAQ_FALLBACK (cause=까닭의 코드),
 * AI 의 자유 답 → FREE, 서비스와 관계없는 이야기의 정해진 안내 → OFF_TOPIC.
 * 자유 답의 단계에서 넘기거나 오류가 나면 이유 앞에 FREE_ 를 붙인다 (FREE_AMOUNT·FREE_RISK·FREE_DEADLINE·FREE_AI_HANDOFF·FREE_TIMEOUT 등).
 */
const ANSWER_REASON: Record<KakaoStep, string> = {
  greeting: "GREETING",
  faq: "FAQ",
  faq_gen: "FAQ_GEN",
  faq_fallback: "FAQ_FALLBACK",
  free: "FREE",
  off_topic: "OFF_TOPIC",
};
export function logKakaoReply(l: KakaoReplyLog): void {
  const parts = [`kakao skill: reply kind=${l.kind} reason=${l.reason} path=${l.path} ms=${Math.max(0, Math.round(l.ms))}`];
  if (l.status) parts.push(`status=${l.status}`);
  if (l.cause) parts.push(`cause=${l.cause}`);
  if (l.pick) {
    if (l.pick.faq !== undefined) parts.push(`faq=${l.pick.faq}`);
    parts.push(`ai=${l.pick.shape}`);
  }
  const line = parts.join(" ");
  if (l.kind === "error") console.error(line);
  else console.log(line);
}

/** 답의 결과 → 로그의 종류·이유. invalid(빈 글·긴 글)는 넘기는 글을 보내므로 handoff */
function replyLogOf(r: ReplyResult, step: KakaoStep): Pick<KakaoReplyLog, "kind" | "reason" | "status"> {
  const pre = step === "free" ? "FREE_" : "";
  switch (r.kind) {
    case "answer":
      return { kind: "answer", reason: ANSWER_REASON[step] };
    case "handoff":
      return { kind: "handoff", reason: `${pre}${r.reason}` };
    case "invalid":
      return { kind: "handoff", reason: r.reason === "empty" ? "EMPTY_INPUT" : "INPUT_TOO_LONG" };
    case "error":
      return { kind: "error", reason: `${pre}${r.error}`, status: r.status };
  }
}

export async function handleKakaoSkill(input: { secretHeader: string | null | undefined; body: string }, deps: KakaoDeps): Promise<KakaoResult> {
  const { config } = deps;
  if (!config.enabled) return { status: 404 };
  if (config.secretTooShort) return { status: 503 };
  if (!config.secret) return { status: 404 };
  if (!secretMatches(input.secretHeader, config.secret)) return { status: 401 };
  if (Buffer.byteLength(input.body) > MAX_BODY_BYTES) {
    logReject("body_too_large", 413);
    return { status: 413 };
  }

  let utterance: unknown, callbackUrl: unknown, userId: unknown, botId: unknown;
  try {
    const parsed = JSON.parse(input.body) as { userRequest?: { utterance?: unknown; callbackUrl?: unknown; user?: { id?: unknown } }; bot?: { id?: unknown } };
    const req = parsed?.userRequest;
    utterance = req?.utterance;
    callbackUrl = req?.callbackUrl;
    userId = req?.user?.id;
    botId = parsed?.bot?.id;
  } catch {
    logReject("bad_json", 400);
    return { status: 400 };
  }
  if (typeof utterance !== "string") {
    logReject("no_utterance", 400);
    return { status: 400 };
  }
  if (config.botIdInvalid) {
    logReject("bot_id_config_invalid", 403);
    return { status: 403 };
  }
  if (config.botId && !botIdMatches(botId, config.botId)) {
    // 값은 남기지 않는다. 몸의 bot.id 의 모양(길이·끝 글자의 종류)만: KAKAO_BOT_ID 를 맞추는 데 쓴다
    // REVIEW-kakao-fix L3: 설정의 ID 의 모양은 남기지 않는다
    logReject("bot_id_mismatch", 403, `bot.id ${botIdShape(botId)}`);
    return { status: 403 };
  }
  const now = deps.now ?? Date.now;
  const t0 = deps.startedAt ?? now();
  const elapsed = () => now() - t0;
  // 이어진 신청의 상태 (AI 와 함께 돌린다)
  let extrasTimer: NodeJS.Timeout | undefined;
  const extrasP: Promise<((json: unknown) => unknown) | null> = deps.extras
    ? Promise.race([
        deps.extras(userId).catch(() => null),
        new Promise<null>((r) => {
          extrasTimer = setTimeout(() => r(null), EXTRAS_WAIT_MS);
          extrasTimer.unref?.();
        }),
      ]).finally(() => clearTimeout(extrasTimer))
    : Promise.resolve(null);
  const decorate = async (json: unknown) => {
    const f = await extrasP;
    if (!f) return json;
    try {
      return f(json);
    } catch {
      return json;
    }
  };
  if (utterance.length > MAX_UTTERANCE_CHARS) {
    logKakaoReply({ kind: "handoff", reason: "UTTERANCE_TOO_LONG", path: "sync", ms: elapsed() });
    return { status: 200, json: await decorate(skillText(HANDOFF_TEXT)) };
  }

  const who = createHash("sha256").update(`kakao:${typeof userId === "string" ? userId : "anon"}`).digest("hex");
  const humanRequested = isHumanRequestedInput(utterance);
  const mentionBotFirst = humanRequested && !botFirstSeenRecently(who, now());
  const customerTextOf = (r: ReplyResult): string => {
    const base = textOf(r);
    if (r.kind !== "answer" || !mentionBotFirst) return base;
    const noted = `${AI_FIRST_NOTE} ${base}`;
    // 카카오 simpleText 의 위(1000자)를 넘기면 한마디는 붙이지 않는다 (답 자체를 자르지 않게)
    if (noted.length > KAKAO_TEXT_MAX_CHARS) return base;
    markBotFirstSeen(who, now());
    return noted;
  };
  // 횟수 제한은 카카오에 200 + 기다려 달라는 글로 답한다 (로그의 status 는 실제로 돌려준 200)
  if (!deps.limiter.take(who).ok) {
    logReject("rate_limited_user", 200);
    return { status: 200, json: skillText(RATE_LIMITED_TEXT) };
  }
  if (deps.totalLimiter && !deps.totalLimiter.take("all").ok) {
    logReject("rate_limited_total", 200);
    return { status: 200, json: skillText(RATE_LIMITED_TEXT) };
  }
  if (deps.contactLink) {
    try {
      const direct = await deps.contactLink(userId, utterance);
      if (direct) return { status: 200, json: direct };
    } catch {
      console.error("kakao skill: contact link check failed");
    }
  }
  // 횟수 제한에 걸린 글로는 DB 를 건드리지 않는다 (소식은 같은 신청에 12시간에 한 번)
  if (humanRequested && deps.onHumanRequested) {
    void deps.onHumanRequested(userId, utterance).catch(() => {
      console.error("kakao skill: human request notice failed");
    });
  }
  if (isPureHumanRequestInput(utterance)) {
    logKakaoReply({ kind: "answer", reason: "BOT_FIRST", path: "sync", ms: elapsed() });
    markBotFirstSeen(who, now());
    return { status: 200, json: await decorate(botFirstSkillText()) };
  }

  const ac = new AbortController();
  // 던져진 오류(생각하지 못한 것)는 넘기는 글로. 로그의 이유는 THROWN (오류의 글은 남기지 않는다)
  let thrown = false;
  let pick: FaqPick | undefined;
  let step: KakaoStep = "faq";
  let cause: string | undefined;
  const spent = deps.startedAt === undefined ? 0 : Math.max(0, now() - deps.startedAt);
  // 전체 KAKAO_REPLY_BUDGET_MS (50초) 안에서: 5초 안이면 바로, 넘으면 아래의 callbackUrl 로
  const pending = kakaoReply(utterance, deps.reply, {
    signal: ac.signal,
    budgetMs: KAKAO_REPLY_BUDGET_MS - spent,
    onPick: (p) => (pick = p),
    onStep: (s) => (step = s),
    onCause: (c) => (cause = /^[A-Z_]{1,40}$/.test(c) ? c : "OTHER"),
  }).catch((): ReplyResult => {
    thrown = true;
    return { kind: "error", error: "BAD_RESPONSE" };
  });
  const logOf = (r: ReplyResult) => ({ ...(thrown ? { kind: "error" as const, reason: "THROWN" } : replyLogOf(r, step)), pick, ...(cause && !thrown ? { cause } : {}) });
  let timer: NodeJS.Timeout | undefined;
  const wait = Math.max(0, (deps.deadlineMs ?? DEFAULT_DEADLINE_MS) - spent);
  const late = new Promise<"late">((r) => (timer = setTimeout(() => r("late"), wait)));
  const first = await Promise.race([pending, late]);
  clearTimeout(timer);
  if (first !== "late") {
    logKakaoReply({ ...logOf(first), path: "sync", ms: elapsed() });
    return { status: 200, json: await decorate(skillText(customerTextOf(first))) };
  }

  if (!isAllowedCallbackUrl(callbackUrl, config.callbackHosts)) {
    ac.abort(); // 기다릴 곳이 없으니 AI 도 멈춘다
    // L1: 호스트만 남긴다 (경로·쿼리에는 콜백 토큰이 있으므로 남기지 않는다). KAKAO_CALLBACK_HOSTS 를 맞추는 데 쓴다.
    const noUrl = callbackUrl === undefined || callbackUrl === null;
    console.warn(noUrl ? "kakao skill: no callbackUrl (check the block's Callback setting)" : `kakao skill: callback not allowed: ${originOnly(callbackUrl)}`);
    logKakaoReply({ kind: "handoff", reason: noUrl ? "LATE_NO_CALLBACK" : "LATE_CALLBACK_NOT_ALLOWED", path: "sync", ms: elapsed() });
    return { status: 200, json: await decorate(skillText(HANDOFF_TEXT)) };
  }
  const url = callbackUrl;
  const host = new URL(url).host;
  const send = deps.postCallback ?? ((u: string, p: unknown) => postToCallback(u, p, config.callbackHosts));
  const background = pending
    .then((r) => {
      logKakaoReply({ ...logOf(r), path: "callback", ms: elapsed() });
      return decorate(skillText(customerTextOf(r))).then((payload) => send(url, payload));
    })
    .then(
      () => console.log(`kakao skill: callback sent to ${host}`),
      // 카카오가 돌려준 status·message 만 (CallbackError). 다른 오류는 종류만. 주소·손님 글·답은 남기지 않는다
      (e: unknown) => console.error(`kakao skill: callback to ${host} failed${e instanceof CallbackError ? ` (${e.message})` : ""}`),
    );
  return { status: 200, json: callbackAck(), background };
}

/** 로그용: "<scheme>//<host>" 만 (경로·쿼리·아이디는 빼고). URL 이 아니면 (invalid url) */
function originOnly(raw: unknown): string {
  if (typeof raw !== "string") return "(invalid url)";
  try {
    const u = new URL(raw);
    return `${u.protocol}//${u.host}`.slice(0, 300);
  } catch {
    return "(invalid url)";
  }
}
