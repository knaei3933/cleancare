import type { Db } from "./db";
import type { ApplicationService, ApplicationView } from "./applications";
import { FLOW_LABEL_CUSTOMER, REF_RE } from "./flow";
import { yen } from "./estimate";
import { loadBank, bankLine } from "./bank";
import { botIdMatches, botIdShape, logReject, type KakaoConfig } from "./ai/kakao";
import type { RateLimiter } from "./ai/rate-limit";
import {
  botUserKeyOf,
  issueEntryToken,
  kakaoUserHash,
  redeemLinkCode,
  signViewToken,
  VIEW_TTL_KAKAO_MS,
} from "./kakao-link";

/**
 * 카카오 전용 블록의 스킬 (POST /api/kakao/account?op=…). AI 는 부르지 않는다 (AI 의 FAQ 는 /api/kakao/skill 그대로).
 * 상태를 바꾸는 것은 여기뿐: 신청 연결(link)·견적 동의(agree). 그 밖(apply·my·estimate)은 읽기와 한 번용 코드 만들기.
 *
 * 문(合言葉 헤더·bot.id·몸 64KiB·3초)은 /api/kakao/skill 과 같다 (app/api/kakao/account/route.ts).
 * 사용자는 userRequest.user.id(botUserKey) 의 HMAC 으로만 알아본다. clientExtra(버튼의 extra)는 힌트일 뿐 — 연결·견적 version 은 DB 로 다시 본다.
 * 답은 늘 200 + 스킬 2.0 (카카오는 200 밖을 '스킬 실패'로 보여 준다). 손님의 글·키는 로그에 남기지 않는다.
 */

export type AccountOp = "apply" | "my" | "estimate" | "agree" | "link";
export const ACCOUNT_OPS: readonly AccountOp[] = ["apply", "my", "estimate", "agree", "link"];

export type AccountDeps = {
  config: KakaoConfig;
  linkKey: string;
  svc: ApplicationService;
  db: Db;
  /** 손님 링크의 앞부분 (https://공개 이름). 없으면 신청서·보기 링크를 낼 수 없다 */
  origin: string | null;
  limiter: RateLimiter;
  /** 연결 코드를 틀린 횟수: 사용자마다 / 모두 합쳐 */
  linkFailUser: RateLimiter;
  linkFailTotal: RateLimiter;
  /** 지금의 ① 개인정보 동의 판 (카카오 채널 식별값을 담은 판). 이 판에 동의한 신청만 잇는다 */
  privacyVersion: string;
  now?: () => Date;
};

// ───────── 답의 모양 (카카오 스킬 2.0. 한도는 kakaoLimits 로 테스트한다) ─────────

export const KAKAO_LIMITS = { outputs: 3, quickReplies: 10, quickLabel: 14, buttons: 3, buttonLabel: 14, title: 50, description: 230, carousel: 10, simpleText: 1000 };

type Button = { label: string; action: "webLink" | "message"; webLinkUrl?: string; messageText?: string };
type QuickReply = { label: string; action: "message" | "webLink"; messageText?: string; webLinkUrl?: string; extra?: Record<string, unknown> };
type TextCard = { title: string; description: string; buttons?: Button[] };
type Output = { simpleText: { text: string } } | { textCard: TextCard } | { carousel: { type: "textCard"; items: TextCard[] } };
export type SkillResponse = { version: "2.0"; template: { outputs: Output[]; quickReplies?: QuickReply[] } };

const clip = (s: string, n: number) => (Array.from(s).length <= n ? s : `${Array.from(s).slice(0, n - 1).join("")}…`);

function card(title: string, lines: string[], buttons: Button[] = []): TextCard {
  return {
    title: clip(title, KAKAO_LIMITS.title),
    description: clip(lines.filter(Boolean).join("\n"), KAKAO_LIMITS.description),
    ...(buttons.length ? { buttons: buttons.slice(0, KAKAO_LIMITS.buttons).map((b) => ({ ...b, label: clip(b.label, KAKAO_LIMITS.buttonLabel) })) } : {}),
  };
}

function reply(outputs: Output[], quick: QuickReply[] = []): SkillResponse {
  return {
    version: "2.0",
    template: {
      outputs: outputs.slice(0, KAKAO_LIMITS.outputs),
      ...(quick.length ? { quickReplies: quick.slice(0, KAKAO_LIMITS.quickReplies).map((q) => ({ ...q, label: clip(q.label, KAKAO_LIMITS.quickLabel) })) } : {}),
    },
  };
}

const text = (t: string): Output => ({ simpleText: { text: clip(t, KAKAO_LIMITS.simpleText) } });
const q = (label: string, extra?: Record<string, unknown>): QuickReply => ({ label, action: "message", messageText: label, ...(extra ? { extra } : {}) });
const Q_MY = q("내 신청");
const Q_APPLY = q("신청하기");
const Q_LINK = q("신청 연결");
const qWeb = (label: string, url: string): QuickReply => ({ label, action: "webLink", webLinkUrl: url });

export const TEXT = {
  notLinked: "아직 이 카카오톡과 이어진 신청이 없습니다.\n· 새로 신청: [신청하기]\n· 이미 신청했다면: 내 신청 화면(/my)의 '카카오톡 연결'에서 6자리 코드를 받아 [신청 연결] 을 눌러 입력해 주세요.",
  noOrigin: "지금은 링크를 만들 수 없습니다. 담당자가 확인 후 안내드리겠습니다.",
  linkAsk: "내 신청 화면(/my)의 '카카오톡 연결'에서 받은 6자리 코드를 입력해 주세요 (10분 안).",
  linkWrong:
    "입력하신 값은 연결 코드가 아닙니다. 연결 코드는 내 신청 화면(/my)의 '카카오톡 연결'에서 받는 6자리 숫자입니다. 신청 번호(CC로 시작하는 8자)는 연결 코드가 아닙니다.",
  autoLink: "아래 [내 신청] 을 눌러 로그인하시면 자동으로 연결돼요. 6자리 코드 입력은 예비 방법입니다.",
  linkBad: "코드가 맞지 않거나 시간이 지났습니다. 내 신청 화면에서 새 코드를 받아 다시 입력해 주세요.",
  linkTaken: "이 신청은 이미 다른 카카오톡과 이어져 있습니다. 담당자가 확인 후 안내드리겠습니다.",
  linkLocked: "코드를 여러 번 틀려 잠시 연결할 수 없습니다. 10분 뒤에 다시 해 주세요.",
  linkNeedConsent: "개인정보 동의 문구가 바뀌었습니다. 내 신청 화면(/my)의 '카카오톡 연결'에서 새 문구에 동의한 뒤 코드를 다시 받아 입력해 주세요.",
  noEstimate: "지금 확인할 견적이 없습니다. 견적이 나오면 대표가 알려 드립니다.",
  pressAgree: "아래 [동의합니다] 버튼을 눌러 동의해 주세요.",
  rateLimited: "메시지가 많아 잠시 후 다시 보내 주세요.",
  unknownOp: "무엇을 도와드릴까요? 아래에서 골라 주세요.",
} as const;

// ───────── 입구 ─────────

type Parsed = { botUserKey: string | null; botId: unknown; utterance: string; params: Record<string, unknown>; extra: Record<string, unknown> };

function parse(body: string): Parsed | null {
  try {
    const j = JSON.parse(body) as {
      userRequest?: { utterance?: unknown; user?: { id?: unknown } };
      bot?: { id?: unknown };
      action?: { params?: unknown; clientExtra?: unknown };
    };
    if (!j || typeof j !== "object") return null;
    const obj = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
    return {
      botUserKey: botUserKeyOf(j.userRequest?.user?.id),
      botId: j.bot?.id,
      utterance: typeof j.userRequest?.utterance === "string" ? j.userRequest.utterance.slice(0, 1000) : "",
      params: obj(j.action?.params),
      extra: obj(j.action?.clientExtra),
    };
  } catch {
    return null;
  }
}

/** op: 스킬 URL 의 ?op= (블록마다 URL 을 다르게 등록), 없으면 action.params.op (블록의 파라미터) */
export function opOf(queryOp: string | null, params: Record<string, unknown>): AccountOp | null {
  const v = queryOp ?? (typeof params.op === "string" ? params.op : null);
  return v && (ACCOUNT_OPS as readonly string[]).includes(v) ? (v as AccountOp) : null;
}

/** 몸(문을 지난 뒤)을 받아 답을 만든다. status 는 늘 200 (몸·설정이 잘못된 것은 400/403) */
export async function handleKakaoAccount(body: string, queryOp: string | null, deps: AccountDeps): Promise<{ status: number; json?: SkillResponse }> {
  const p = parse(body);
  if (!p) {
    logReject("bad_json", 400);
    return { status: 400 };
  }
  if (deps.config.botIdInvalid) {
    logReject("bot_id_config_invalid", 403);
    return { status: 403 };
  }
  if (deps.config.botId && !botIdMatches(p.botId, deps.config.botId)) {
    logReject("bot_id_mismatch", 403, `bot.id ${botIdShape(p.botId)}`);
    return { status: 403 };
  }
  if (!p.botUserKey) {
    logReject("no_utterance", 400, "account: no user id");
    return { status: 400 };
  }
  const userHash = kakaoUserHash(deps.linkKey, p.botUserKey);
  if (!deps.limiter.take(`acct:${userHash}`).ok) return { status: 200, json: reply([text(TEXT.rateLimited)]) };
  const op = opOf(queryOp, p.params);
  const now = (deps.now ?? (() => new Date()))();
  const json = await route(op, p, userHash, now, deps);
  return { status: 200, json };
}

async function route(op: AccountOp | null, p: Parsed, userHash: string, now: Date, deps: AccountDeps): Promise<SkillResponse> {
  switch (op) {
    case "apply":
      return applyReply(userHash, now, deps);
    case "my":
      return myReply(userHash, now, deps);
    case "estimate":
      return estimateReply(userHash, now, deps, null);
    case "agree":
      return agreeReply(p, userHash, deps);
    case "link":
      return linkReply(p, userHash, now, deps);
    default:
      return reply([text(TEXT.unknownOp)], [await myEntryQuick(userHash, now, deps), await applyQuick(userHash, now, deps), Q_LINK]);
  }
}

/** 봇이 매번 내는 한 번용 자동연결 토큰. URL hash 에만 넣는다 (서버 로그·Referer 에 남지 않는다) */
async function applyQuick(userHash: string, now: Date, deps: AccountDeps): Promise<QuickReply> {
  if (!deps.origin) return Q_APPLY;
  const token = await issueEntryToken(deps.db, deps.linkKey, userHash, now);
  return qWeb("신청하기", `${deps.origin}/apply#e=${token}`);
}

/** 아직 연결되지 않았을 때의 [내 신청]. /my 에서 원래 링크로 로그인하면 그 신청이 자동으로 잇긴다 */
async function myEntryQuick(userHash: string, now: Date, deps: AccountDeps): Promise<QuickReply> {
  if (!deps.origin) return Q_MY;
  const token = await issueEntryToken(deps.db, deps.linkKey, userHash, now);
  return qWeb("내 신청", `${deps.origin}/my#e=${token}`);
}

async function autoLinkReply(userHash: string, now: Date, deps: AccountDeps): Promise<SkillResponse> {
  return reply([text(TEXT.autoLink)], [await myEntryQuick(userHash, now, deps), await applyQuick(userHash, now, deps), Q_LINK]);
}

async function applyReply(userHash: string, now: Date, deps: AccountDeps): Promise<SkillResponse> {
  if (!deps.origin) return reply([text(TEXT.noOrigin)], [Q_MY]);
  const token = await issueEntryToken(deps.db, deps.linkKey, userHash, now);
  return reply(
    [
      {
        textCard: card(
          "렌탈 신청서",
          ["아래 버튼으로 신청서를 써 주세요. 이 카카오톡과 신청이 자동으로 이어집니다.", "링크는 30분 동안 한 번만 쓸 수 있어요. 다른 사람에게 보내지 마세요."],
          [{ label: "신청서 작성", action: "webLink", webLinkUrl: `${deps.origin}/apply#e=${token}` }],
        ),
      },
    ],
    [await myEntryQuick(userHash, now, deps)],
  );
}

/** 보기 링크 (/my#v=…, 2시간). 보기와 견적 동의만 된다 */
export function viewUrl(origin: string, key: string, v: Pick<ApplicationView, "refNo" | "accessEpoch">, now: Date, ttlMs: number): string {
  return `${origin}/my#v=${signViewToken(key, v.refNo, v.accessEpoch, new Date(now.getTime() + ttlMs))}`;
}

/** 한 신청의 요약 (카드의 설명 몇 줄). 입금 대기면 금액·기한·계좌·입금자명 (이어진 본인에게만 보인다) */
export function summaryLines(v: ApplicationView, bank: string): string[] {
  const lines: string[] = [];
  if (v.approved && v.status !== "cancelled" && v.status !== "rejected") lines.push(`배송일 ${v.approved.deliveryDate}`);
  if (v.estimate && !v.estimate.stale && v.stage !== "payment_awaiting") lines.push(`견적 v${v.estimate.version} 합계 ${yen(v.estimate.total)}`);
  if (v.stage === "payment_awaiting") {
    lines.push(`입금 ${yen(v.payment.amount ?? 0)} · 기한 ${v.payment.dueDate ?? "-"}`, `계좌 ${bank}`, `입금자명 ${v.refNo} 성함`);
  }
  if (v.stage === "estimate_awaiting") lines.push("견적을 확인하고 동의해 주세요.");
  // feat/confirm-flow: 대표가 고른 날 → [자세히 보기] 에서 확정 (확정된 날을 바꾸는 제안도)
  if (v.proposal && !v.proposal.declined && !v.cancelRequested) lines.push(`배송일 ${v.proposal.deliveryDate} 확인 요청 · [자세히 보기] 에서 확정해 주세요.`);
  return lines;
}

async function myReply(userHash: string, now: Date, deps: AccountDeps): Promise<SkillResponse> {
  const apps = await deps.svc.listForKakaoUser(userHash);
  if (apps.length === 0) return reply([text(TEXT.autoLink)], [await myEntryQuick(userHash, now, deps), await applyQuick(userHash, now, deps), Q_LINK]);
  const bank = bankLine(await loadBank(deps.db));
  const items = apps.map((v) =>
    card(`${v.refNo} · ${FLOW_LABEL_CUSTOMER[v.stage]}`, summaryLines(v, bank), [
      ...(deps.origin ? [{ label: "자세히 보기", action: "webLink" as const, webLinkUrl: viewUrl(deps.origin, deps.linkKey, v, now, VIEW_TTL_KAKAO_MS) }] : []),
      ...(v.stage === "estimate_awaiting" ? [{ label: "견적 확인", action: "message" as const, messageText: "견적 확인" }] : []),
    ]),
  );
  const out: Output = items.length === 1 ? { textCard: items[0] } : { carousel: { type: "textCard", items: items.slice(0, KAKAO_LIMITS.carousel) } };
  const myQuick = deps.origin ? qWeb("내 신청", viewUrl(deps.origin, deps.linkKey, apps[0], now, VIEW_TTL_KAKAO_MS)) : Q_MY;
  return reply([out], [...(apps.some((v) => v.stage === "estimate_awaiting") ? [q("견적 확인")] : []), await applyQuick(userHash, now, deps), myQuick]);
}

/** 견적 카드 + [동의합니다] (extra 에 신청 번호와 견적 version). 여러 건이면 버튼에 번호 */
async function estimateReply(userHash: string, now: Date, deps: AccountDeps, lead: string | null): Promise<SkillResponse> {
  const apps = await deps.svc.listForKakaoUser(userHash);
  if (apps.length === 0) return autoLinkReply(userHash, now, deps);
  const waiting = apps.filter((v) => v.stage === "estimate_awaiting" && v.estimate);
  if (waiting.length === 0) return reply([text(TEXT.noEstimate)], [Q_MY]);
  const shown = waiting.slice(0, KAKAO_LIMITS.carousel);
  const cards = shown.map((v) => {
    const e = v.estimate!;
    const lines = e.lines.slice(0, 5).map((l) => `${l.label} ${yen(l.amount)}`);
    if (e.lines.length > 5) lines.push(`외 ${e.lines.length - 5}건 (자세히 보기)`);
    lines.push(`합계 ${yen(e.total)} (세금 포함)`);
    return card(`${v.refNo} 견적 v${e.version}`, lines);
  });
  const outs: Output[] = [];
  if (lead) outs.push(text(lead));
  outs.push(cards.length === 1 ? { textCard: cards[0] } : { carousel: { type: "textCard", items: cards } });
  const agrees = shown.map((v) => q(shown.length === 1 ? "동의합니다" : `${v.refNo} 동의`, { ref: v.refNo, ev: v.estimate!.version }));
  return reply(outs, [...agrees.slice(0, KAKAO_LIMITS.quickReplies - 1), Q_MY]);
}

async function agreeReply(p: Parsed, userHash: string, deps: AccountDeps): Promise<SkillResponse> {
  const ref = typeof p.extra.ref === "string" ? p.extra.ref : null;
  const ev = typeof p.extra.ev === "number" ? p.extra.ev : typeof p.extra.ev === "string" && /^\d{1,6}$/.test(p.extra.ev) ? Number(p.extra.ev) : null;
  // 버튼이 아니라 글로 "동의합니다" 를 쳤다 (extra 없음) → 견적을 다시 보여 주고 버튼을 누르게
  if (!ref || ev === null) return estimateReply(userHash, deps.now?.() ?? new Date(), deps, TEXT.pressAgree);
  const apps = await deps.svc.listForKakaoUser(userHash);
  if (apps.length === 0) return autoLinkReply(userHash, deps.now?.() ?? new Date(), deps);
  // extra 의 번호가 이 사용자에 이어진 신청이 아니면 (다른 사람의 버튼·고친 값) 거절
  const v = apps.find((a) => a.refNo === ref);
  if (!v) return reply([text("이 카카오톡과 이어진 신청이 아닙니다. [내 신청] 에서 다시 골라 주세요.")], [Q_MY]);
  const r = await deps.svc.agreeEstimateById(v.id, ev, "kakao");
  if (!r.ok) {
    const msg =
      r.code === "ESTIMATE_CONFLICT"
        ? "견적이 바뀌었거나 대표가 다시 보고 있습니다. [견적 확인] 을 다시 눌러 새 견적을 봐 주세요."
        : r.code === "CANCEL_REQUESTED"
          ? "취소를 요청한 신청이라 동의할 수 없습니다."
          : r.code === "CLOSED"
            ? "끝난 신청입니다."
            : "지금은 동의할 수 없습니다. 담당자가 확인 후 안내드리겠습니다.";
    return reply([text(msg)], [q("견적 확인"), Q_MY]);
  }
  if (!r.already) await deps.svc.logEvent(v.id, "system", "kakao_agree_reply", { ref, estimateVersion: r.version });
  return reply(
    [text(`${r.already ? "이미 " : ""}${ref} 견적 v${r.version}(합계 ${yen(r.total)})에 동의하셨습니다. 대표가 배송일을 정해 연락드립니다.`)],
    [Q_MY],
  );
}

/** 6자리 코드: 블록 파라미터 code (sys.number 등), 없으면 발화에서 숫자 6개 (사이의 공백·하이픈은 무시) */
export function linkCodeOf(params: Record<string, unknown>, utterance: string): string | null {
  // 숫자 엔티티로 오면 앞의 0 이 빠진다 (012345 → 12345) → 6자리로 채운다
  const raw =
    typeof params.code === "number" && Number.isInteger(params.code) && params.code >= 0 && params.code < 1_000_000
      ? String(params.code).padStart(6, "0")
      : typeof params.code === "string"
        ? params.code
        : utterance;
  const digits = raw.replace(/[\s-]/g, "");
  const m = /(?:^|\D)(\d{6})(?:\D|$)/.exec(digits);
  return m ? m[1] : null;
}

async function linkReply(p: Parsed, userHash: string, now: Date, deps: AccountDeps): Promise<SkillResponse> {
  const code = linkCodeOf(p.params, p.utterance);
  if (!code) {
    const given = typeof p.params.code === "string" ? p.params.code : p.utterance.trim();
    const message = given && (REF_RE.test(given.toUpperCase()) || /[A-Za-z]/.test(given)) ? TEXT.linkWrong : TEXT.linkAsk;
    return reply([text(message), text(TEXT.autoLink)], [await myEntryQuick(userHash, now, deps), Q_LINK]);
  }
  // 틀린 횟수: 사용자마다 10분에 5번, 모두 합쳐 10분에 50번 (넘으면 맞는 코드도 받지 않는다: 6자리 맞히기를 막는다)
  if (deps.linkFailUser.blocked(userHash) || deps.linkFailTotal.blocked("all")) {
    logReject("rate_limited_user", 200, "account: link locked");
    return reply([text(TEXT.linkLocked)], [Q_MY]);
  }
  const r = await redeemLinkCode(deps.db, code, userHash, now, deps.privacyVersion);
  if (!r.ok) {
    if (r.reason === "BAD_CODE") {
      deps.linkFailUser.take(userHash);
      deps.linkFailTotal.take("all");
      return reply([text(TEXT.linkBad), text(TEXT.autoLink)], [await myEntryQuick(userHash, now, deps), Q_LINK]);
    }
    if (r.reason === "NEED_CONSENT") return reply([text(TEXT.linkNeedConsent)], [Q_MY]);
    return reply([text(TEXT.linkTaken)], [Q_MY]);
  }
  const v = await deps.svc.getForAdmin(r.applicationId);
  if (!r.already) await deps.svc.logEvent(r.applicationId, "customer", "kakao_linked", { via: "link_code" });
  return reply([text(`신청 ${v?.refNo ?? ""} 과 이 카카오톡이 연결되었습니다. 이제 [내 신청] 에서 진행 상황을 볼 수 있습니다.`)], [Q_MY]);
}

// ───────── AI 답(/api/kakao/skill)에 붙이는 상태 ─────────

/**
 * 손님이 무엇을 보내든 AI 의 답 아래에 "내 신청" 카드(상태 + 보기 링크)와 [내 신청] 바로연결을 붙인다.
 * 이어진 신청이 있을 때만. 상태는 바꾸지 않는다 (읽기만). 실패·늦음(800ms)은 그냥 붙이지 않는다.
 */
export async function statusExtras(
  botUserKey: unknown,
  deps: { linkKey: string | null; svc: ApplicationService; origin: string | null; now?: () => Date },
): Promise<{ outputs: Output[]; quickReplies: QuickReply[] } | null> {
  const key = botUserKeyOf(botUserKey);
  if (!key || !deps.linkKey) return null;
  const apps = await deps.svc.listForKakaoUser(kakaoUserHash(deps.linkKey, key));
  const open = apps.filter((v) => v.status !== "cancelled" && v.status !== "rejected");
  const v = open[0] ?? apps[0];
  if (!v) return null;
  const now = (deps.now ?? (() => new Date()))();
  const title = `내 신청 ${v.refNo} · ${FLOW_LABEL_CUSTOMER[v.stage]}`;
  const more = apps.length > 1 ? [`외 ${apps.length - 1}건은 [내 신청] 에서`] : [];
  const buttons: Button[] = deps.origin ? [{ label: "내 신청 보기", action: "webLink", webLinkUrl: viewUrl(deps.origin, deps.linkKey, v, now, VIEW_TTL_KAKAO_MS) }] : [];
  const quick = deps.origin && v ? [{ ...qWeb("내 신청", viewUrl(deps.origin, deps.linkKey, v, now, VIEW_TTL_KAKAO_MS)) }] : [Q_MY];
  return { outputs: [{ textCard: card(title, [...summaryLinesShort(v), ...more], buttons) }], quickReplies: quick };
}

/**
 * AI 의 모든 답 아래에 자동연결 버튼을 둔다. 연결된 사람은 상태 카드, 아니면 한 번용 /my·/apply 토큰만 붙인다.
 * 빠른 연결이 목적이라 답 내용은 바꾸지 않는다.
 */
export async function statusOrEntryExtras(
  botUserKey: unknown,
  deps: { linkKey: string | null; svc: ApplicationService; db: Db; origin: string | null; now?: () => Date },
): Promise<{ outputs: Output[]; quickReplies: QuickReply[] } | null> {
  const key = botUserKeyOf(botUserKey);
  if (!key || !deps.linkKey) return null;
  const apps = await deps.svc.listForKakaoUser(kakaoUserHash(deps.linkKey, key));
  if (apps.length > 0) return statusExtras(botUserKey, deps);
  if (!deps.origin) return null;
  const now = (deps.now ?? (() => new Date()))();
  const userHash = kakaoUserHash(deps.linkKey, key);
  const myToken = await issueEntryToken(deps.db, deps.linkKey, userHash, now);
  const applyToken = await issueEntryToken(deps.db, deps.linkKey, userHash, now);
  return {
    outputs: [],
    quickReplies: [qWeb("내 신청", `${deps.origin}/my#e=${myToken}`), qWeb("신청하기", `${deps.origin}/apply#e=${applyToken}`)],
  };
}

function summaryLinesShort(v: ApplicationView): string[] {
  if (v.proposal && !v.proposal.declined && !v.cancelRequested) return [`배송일 ${v.proposal.deliveryDate} 확인 요청 · 확정해 주세요`];
  if (v.stage === "payment_awaiting") return [`입금 ${yen(v.payment.amount ?? 0)} · 기한 ${v.payment.dueDate ?? "-"}`];
  if (v.stage === "estimate_awaiting" && v.estimate) return [`견적 합계 ${yen(v.estimate.total)} · 확인하고 동의해 주세요`];
  if (v.approved && (v.stage === "paid" || v.stage === "approved_legacy")) return [`배송일 ${v.approved.deliveryDate}`];
  return [];
}

/** AI 의 답(스킬 2.0)에 붙인다. 말풍선은 3개까지, 바로연결은 겹치지 않게 */
export function withExtras(json: unknown, extras: { outputs: Output[]; quickReplies: QuickReply[] } | null): unknown {
  if (!extras || !json || typeof json !== "object") return json;
  const j = json as { template?: { outputs?: unknown[]; quickReplies?: QuickReply[] } };
  if (!j.template || !Array.isArray(j.template.outputs)) return json;
  const outputs = [...j.template.outputs, ...extras.outputs].slice(0, KAKAO_LIMITS.outputs);
  const replace = new Map(extras.quickReplies.map((x) => [x.label, x]));
  const base = (j.template.quickReplies ?? []).map((x) => replace.get(x.label) ?? x);
  const have = new Set(base.map((x) => x.label));
  const quickReplies = [...base, ...extras.quickReplies.filter((x) => !have.has(x.label))].slice(0, KAKAO_LIMITS.quickReplies);
  return { ...j, template: { ...j.template, outputs, quickReplies } };
}
