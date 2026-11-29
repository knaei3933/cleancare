import { chatCompletion, LlmError, type LlmConfig, type LlmErrorKind } from "./llm";
import { buildSystemPrompt, checkAnswer, HANDOFF_TEXT, screenInput, type AnswerCheck } from "./policy";

export type ReplyDeps = { llm: LlmConfig | null; faq: () => string };

export type HandoffReason = "HUMAN_REQUESTED" | "INJECTION" | Extract<AnswerCheck, { ok: false }>["reason"];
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

  let answer: string;
  try {
    answer = await chatCompletion(
      deps.llm,
      [
        { role: "system", content: buildSystemPrompt(faq) },
        { role: "user", content: customerText.trim() },
      ],
      { signal: opts.signal },
    );
  } catch (e) {
    if (e instanceof LlmError) return e.status ? { kind: "error", error: e.kind, status: e.status } : { kind: "error", error: e.kind };
    throw e;
  }

  const checked = checkAnswer(answer, faq);
  if (!checked.ok) return { kind: "handoff", text: checked.text, reason: checked.reason };
  return { kind: "answer", text: checked.text };
}
