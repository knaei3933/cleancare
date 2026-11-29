import { normalizeText } from "./normalize";
import { chatCompletion, LlmError, type LlmConfig, type LlmErrorKind } from "./llm";
import { buildJudgePrompt, buildSystemPrompt, checkAnswer, HANDOFF_TEXT, judgeSaysNo, screenInput, type AnswerCheck } from "./policy";

/**
 * 답 + 판정을 합친 전체 마감 (재검수 R2). 카카오 callbackUrl 은 5분만 유효하므로, 콜백 보내기(10초)를 더해도 남게 4분.
 * 넘으면 넘기는 글 (reason DEADLINE).
 */
export const REPLY_DEADLINE_MS = 240_000;

export type ReplyDeps = { llm: LlmConfig | null; faq: () => string; deadlineMs?: number };

export type HandoffReason = "HUMAN_REQUESTED" | "INJECTION" | "JUDGE" | "DEADLINE" | "NO_MATCH" | Extract<AnswerCheck, { ok: false }>["reason"];
export type ReplyResult =
  | { kind: "answer"; text: string }
  | { kind: "handoff"; text: string; reason: HandoffReason }
  | { kind: "invalid"; reason: "empty" | "too_long" }
  | { kind: "error"; error: "NOT_CONFIGURED" | "FAQ_MISSING" | LlmErrorKind; status?: number };

/**
 * 손님 글 → (거르기) → AI → (답의 검사) → 답 또는 담당자에게 넘기는 글.
 * 손님 글·답은 저장하지도, 로그에 찍지도 않는다.
 */
export async function generateReply(customerText: string, deps: ReplyDeps, opts: { signal?: AbortSignal } = {}): Promise<ReplyResult> {
  const screen = screenInput(customerText);
  if (screen.kind === "empty" || screen.kind === "too_long") return { kind: "invalid", reason: screen.kind };
  if (screen.kind === "handoff") return { kind: "handoff", text: HANDOFF_TEXT, reason: screen.reason };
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
      { signal, maxTokens: 200 },
    );
  } catch (e) {
    if (deadline.aborted) return late();
    if (!(e instanceof LlmError)) throw e;
  }
  if (!judgeSaysNo(verdict)) return { kind: "handoff", text: HANDOFF_TEXT, reason: "JUDGE" };
  return { kind: "answer", text: checked.text };
}
