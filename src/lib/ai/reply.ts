import type { PriceSettings } from "../estimate";
import { cleanForDisplay, normalizeText } from "./normalize";
import { chatCompletion, LlmError, type LlmConfig, type LlmErrorKind } from "./llm";
import { amountMentions, WORD_NUMBER } from "./knowledge";
import { answerIssues, buildJudgePrompt, buildSystemPrompt, checkAnswer, HANDOFF_TEXT, isHumanRequestedInput, judgeSaysNo, screenInput, type AnswerCheck, type AnswerIssue } from "./policy";

/**
 * 답 + 판정을 합친 전체 마감 (재검수 R2). 카카오 callbackUrl 은 5분만 유효하므로, 콜백 보내기(10초)를 더해도 남게 4분.
 * 넘으면 넘기는 글 (reason DEADLINE).
 */
export const REPLY_DEADLINE_MS = 240_000;

/** 사람을 찾는 글에도 AI 가 먼저 답할 때, 손님 답의 앞에 한 번만 붙이는 문장 */
export const AI_FIRST_NOTE = "먼저 AI 상담봇이 안내드리고, 필요한 경우 담당자가 이어서 답변드려요.";

/** applyUrl: 신청서의 주소 (knowledge.ts applyUrlFromEnv. 없으면 null). 카카오의 인사 답에 쓴다 */
/**
 * prices: REVIEW-ai-items M1 — 신청서·견적과 같은 가격 설정 (loadPrices(db), ai/prices.ts). faq() 의 금액도 이 값으로 채운다.
 * 없으면 처음 값 (DEFAULT_PRICES)
 */
export type ReplyDeps = { llm: LlmConfig | null; faq: () => string; deadlineMs?: number; applyUrl?: string | null; prices?: PriceSettings };

/** AI_HANDOFF: AI 가 스스로 넘기는 글만 답했다 (카카오의 자유 답). OFF_TOPIC: 서비스와 관계없는 이야기 (카카오는 정해진 안내로 바꾼다) */
export type HandoffReason = "HUMAN_REQUESTED" | "INJECTION" | "JUDGE" | "DEADLINE" | "NO_MATCH" | "AI_HANDOFF" | "OFF_TOPIC" | Extract<AnswerCheck, { ok: false }>["reason"];
export type ReplyResult =
  | { kind: "answer"; text: string }
  | { kind: "handoff"; text: string; reason: HandoffReason }
  | { kind: "invalid"; reason: "empty" | "too_long" }
  | { kind: "error"; error: "NOT_CONFIGURED" | "FAQ_MISSING" | LlmErrorKind; status?: number };

/**
 * 손님 글 → (거르기) → AI → (답의 검사) → 답 또는 담당자에게 넘기는 글.
 * 손님 글·답은 저장하지도, 로그에 찍지도 않는다.
 */
export async function generateReply(
  customerText: string,
  deps: ReplyDeps,
  opts: { signal?: AbortSignal } = {},
): Promise<ReplyResult> {
  const screen = screenInput(customerText);
  if (screen.kind === "empty" || screen.kind === "too_long") return { kind: "invalid", reason: screen.kind };
  if (screen.kind === "handoff" && screen.reason === "INJECTION") return { kind: "handoff", text: HANDOFF_TEXT, reason: screen.reason };
  if (!deps.llm) return { kind: "error", error: "NOT_CONFIGURED" };

  let faq: string;
  try {
    faq = deps.faq();
  } catch {
    return { kind: "error", error: "FAQ_MISSING" };
  }

  const deadline = AbortSignal.timeout(deps.deadlineMs ?? REPLY_DEADLINE_MS);
  const signal = opts.signal ? AbortSignal.any([deadline, opts.signal]) : deadline;
  const late = (): ReplyResult => ({ kind: "handoff", text: HANDOFF_TEXT, reason: "DEADLINE" });

  let answer: string;
  try {
    answer = await chatCompletion(
      deps.llm,
      [
        { role: "system", content: buildSystemPrompt(faq) },
        { role: "user", content: normalizeText(customerText) },
      ],
      { signal },
    );
  } catch (e) {
    if (deadline.aborted) return late();
    if (e instanceof LlmError) return e.status ? { kind: "error", error: e.kind, status: e.status } : { kind: "error", error: e.kind };
    throw e;
  }

  const checked = checkAnswer(answer, faq);
  if (!checked.ok) return { kind: "handoff", text: checked.text, reason: checked.reason };
  if (checked.text === HANDOFF_TEXT) return { kind: "answer", text: checked.text };

  // 2단째 (REVIEW-ai H1): 규칙을 지난 답을 같은 LLM 에 예/아니요 로 묻는다. 예·모름·시간 초과·오류 → 넘긴다.
  // 판정에는 답만 보낸다 (FAQ·손님 글은 보내지 않는다: 손님 글의 지시가 판정에 섞이지 않게).
  let verdict = "";
  try {
    verdict = await chatCompletion(
      deps.llm,
      [
        { role: "system", content: buildJudgePrompt() },
        { role: "user", content: `<답변>\n${checked.text}\n</답변>` },
      ],
      { signal },
    );
  } catch (e) {
    if (deadline.aborted) return late();
    if (!(e instanceof LlmError)) throw e;
  }
  if (!judgeSaysNo(verdict)) return { kind: "handoff", text: HANDOFF_TEXT, reason: "JUDGE" };
  return { kind: "answer", text: checked.text };
}

/**
 * AMOUNT_CHECK (재검수 2): 초안의 금액 하나마다 하나. found[0] = 초안의 금액, found[1..] = FAQ 에서 같은 금액이 있는 줄(품목 — 금액).
 * found 가 금액 하나뿐이면 FAQ 에 없는 금액.
 */
export type DraftWarning = AnswerIssue | { reason: "JUDGE" | "DEADLINE" | "AMOUNT_CHECK"; found: string[] };
export type DraftResult =
  | { kind: "draft"; text: string; warnings: DraftWarning[] }
  | Exclude<ReplyResult, { kind: "answer" }>;

/**
 * 관리 화면의 초안 (直し 3): AI 가 쓴 글을 바꾸지 않고, 검사(규칙 + 2단째 판정)에 걸린 것을 경고로 붙인다.
 * 대표님이 읽고 보내므로. 손님 글이 지시를 바꾸려 하면 AI 를 부르지 않는다 (넘기는 글 + 이유).
 * 사람을 찾는 글은 AI 가 보통으로 답하고, 앞에 AI 먼저 안내의 한마디를 붙인다.
 */
export async function generateDraft(customerText: string, deps: ReplyDeps): Promise<DraftResult> {
  const screen = screenInput(customerText);
  if (screen.kind === "empty" || screen.kind === "too_long") return { kind: "invalid", reason: screen.kind };
  if (screen.kind === "handoff" && screen.reason === "INJECTION") return { kind: "handoff", text: HANDOFF_TEXT, reason: screen.reason };
  if (!deps.llm) return { kind: "error", error: "NOT_CONFIGURED" };
  let faq: string;
  try {
    faq = deps.faq();
  } catch {
    return { kind: "error", error: "FAQ_MISSING" };
  }
  const deadline = AbortSignal.timeout(deps.deadlineMs ?? REPLY_DEADLINE_MS);
  let answer: string;
  try {
    answer = await chatCompletion(
      deps.llm,
      [
        { role: "system", content: buildSystemPrompt(faq) },
        { role: "user", content: normalizeText(customerText) },
      ],
      { signal: deadline },
    );
  } catch (e) {
    if (deadline.aborted) return { kind: "handoff", text: HANDOFF_TEXT, reason: "DEADLINE" };
    if (e instanceof LlmError) return e.status ? { kind: "error", error: e.kind, status: e.status } : { kind: "error", error: e.kind };
    throw e;
  }
  // S3: 초안은 줄바꿈을 남긴 글, 검사(answerIssues)는 그 안에서 정규화한 글로
  const raw = cleanForDisplay(answer);
  const text = isHumanRequestedInput(customerText) ? `${AI_FIRST_NOTE} ${raw}` : raw;
  // 재검수 2: 금액은 품목을 맞추지 않고, 하나라도 있으면 늘 확인 (금액마다 FAQ 의 같은 금액의 줄을 늘어놓는다)
  const mentions = amountMentions(text, faq);
  const warnings: DraftWarning[] = answerIssues(text, faq).flatMap((w): DraftWarning[] => {
    if (w.reason !== "AMOUNT") return [w];
    // 금액(과 글자로 쓴 수)은 아래 AMOUNT_CHECK 가 맡는다. 남는 것(날짜·시간 등 FAQ 에 없는 숫자)만 둔다
    // 재검수 3 R3-M1: 지우는 것은 AMOUNT_CHECK 가 같은 금액을 낸 것만 (어디에도 안 나오는 일이 없게)
    const covered = new Set(mentions.map((m) => m.token));
    const words = mentions.some((m) => m.token === WORD_NUMBER);
    const rest = w.found.filter((f) => !(covered.has(f) || (words && /로 쓴 수$/.test(f))));
    return rest.length ? [{ ...w, found: rest }] : [];
  });
  for (const m of mentions) warnings.push({ reason: "AMOUNT_CHECK", found: [m.amount, ...m.lines] });
  if (normalizeText(text) === HANDOFF_TEXT) return { kind: "draft", text, warnings };
  let verdict = "";
  try {
    verdict = await chatCompletion(
      deps.llm,
      [
        { role: "system", content: buildJudgePrompt() },
        { role: "user", content: `<답변>\n${text}\n</답변>` },
      ],
      { signal: deadline },
    );
  } catch (e) {
    if (deadline.aborted) warnings.push({ reason: "DEADLINE", found: [] });
    else if (!(e instanceof LlmError)) throw e;
  }
  if (!deadline.aborted && !judgeSaysNo(verdict)) warnings.push({ reason: "JUDGE", found: [] });
  return { kind: "draft", text, warnings };
}
