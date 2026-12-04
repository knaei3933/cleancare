import type { RateLimiter } from "./rate-limit";
import { generateDraft, type DraftWarning, type HandoffReason, type ReplyDeps } from "./reply";
import { AI_FIRST_NOTE } from "./reply";
import { isHumanRequestedInput, MAX_INPUT_CHARS } from "./policy";

/** warnings 가 있으면 화면은 "확인했습니다" 를 누른 뒤에만 복사할 수 있다 */
export type DraftState = { ok: true; draft: string; note?: string; warnings?: string[] } | { ok: false; message: string };

const q = (xs: string[]) => xs.map((x) => `「${x}」`).join(" ");
/** 초안의 경고 (直し 3): 글은 그대로 두고, 무엇에 걸렸는지 대표님께 */
function warningText(w: DraftWarning): string {
  switch (w.reason) {
    case "PROMISE":
      return `예약·확정·할인·무료·환불 같은 말이 있습니다: ${q(w.found)}. 약속이 되지 않는지 확인해 주세요.`;
    case "PERSONAL_INFO":
      return `개인 정보에 관한 말이 있습니다: ${q(w.found)}. 채팅으로 개인 정보를 달라고 하지 않는지 확인해 주세요.`;
    case "AMOUNT":
      return `FAQ 에 없는 숫자(금액·날짜·시간)가 있습니다: ${q(w.found)}. 맞는지 확인해 주세요.`;
    case "LINK":
      return `FAQ 에 없는 링크·주소가 있습니다: ${q(w.found)}. 보내도 되는 곳인지 확인해 주세요.`;
    case "PLACEHOLDER":
      return "FAQ 의 빈칸 '(여기에 적어 주세요)' 가 들어 있습니다. 실제 내용으로 바꿔 주세요.";
    case "TOO_LONG":
      return `글이 깁니다 (${w.found.join("")}). 카카오톡에는 1000자까지 들어갑니다.`;
    case "JUDGE":
      return "2단째 검사(AI)가 약속·확정·개인 정보 요구가 있다고 보았거나, 확실하지 않다고 했습니다. 확인해 주세요.";
    case "DEADLINE":
      return "2단째 검사가 시간 안에 끝나지 않았습니다. 확인해 주세요.";
    case "AMOUNT_CHECK": {
      const [amount, ...lines] = w.found;
      return lines.length
        ? `금액 「${amount}」: FAQ 에서 같은 금액이 있는 줄은 ${q(lines)} 입니다. 손님이 물은 품목·기간·크기의 금액인지 확인해 주세요.`
        : `금액 「${amount}」: FAQ 에 없는 금액입니다. 보내기 전에 확인해 주세요.`;
    }
  }
}

const NOTES: Record<HandoffReason, string> = {
  HUMAN_REQUESTED: "손님이 사람을 찾고 있습니다",
  INJECTION: "손님 글에 AI 의 규칙을 바꾸려는 말(지시 무시 등)이 있어, AI 에게 보내지 않았습니다. 직접 답해 주세요.",
  PROMISE: "AI 의 답에 예약·확정·할인·무료·환불 같은 말이 있어 넘기는 글로 바꿨습니다 (FAQ 의 문장을 그대로 옮긴 것은 괜찮습니다).",
  AMOUNT: "AI 의 답에 FAQ 에 없는 숫자(금액·날짜·시간·퍼센트)가 있어 넘기는 글로 바꿨습니다. FAQ(content/ai/faq-ko.md)를 확인해 주세요.",
  LINK: "AI 의 답에 FAQ 에 없는 링크가 있어 넘기는 글로 바꿨습니다.",
  DEADLINE: "AI 가 정해진 시간(4분) 안에 답과 검사를 끝내지 못해 넘기는 글로 바꿨습니다.",
  NO_MATCH: "FAQ 에서 맞는 답을 찾지 못해 넘기는 글을 냈습니다.",
  JUDGE: "AI 의 답을 다시 검사(2단째)해 보니 약속·확정·개인 정보 요구가 있거나 확실하지 않아, 넘기는 글로 바꿨습니다.",
  PERSONAL_INFO: "AI 의 답에 주소·전화번호 같은 개인 정보의 말이 있어 넘기는 글로 바꿨습니다.",
  PLACEHOLDER: "FAQ 에 아직 '(여기에 적어 주세요)' 인 항목이 있어 AI 가 답할 수 없었습니다. FAQ 를 채워 주세요.",
  EMPTY: "AI 의 답이 비어 있어 넘기는 글로 바꿨습니다.",
  TOO_LONG: "AI 의 답이 너무 길어 넘기는 글로 바꿨습니다.",
  // 아래 넷은 카카오의 자동 답(kakao-reply.ts·faq-select.ts)에서만 나온다 (초안에서는 나오지 않는다)
  OFF_TOPIC: "손님 글이 서비스와 관계없는 이야기라 정해진 안내를 냈습니다.",
  AI_HANDOFF: "AI 가 스스로 담당자에게 넘겼습니다.",
  RISK: "AI 의 답에 취소·수수료·보증·가능 여부 같은 단정이 있어 넘기는 글로 바꿨습니다.",
  NOT_KOREAN: "AI 의 답이 한국어가 아니어서 넘기는 글로 바꿨습니다.",
  LEAK: "AI 의 답에 <근거>·FAQ 같은 프롬프트 안의 말(태그·제목)이 있어 넘기는 글로 바꿨습니다.",
};

/**
 * 관리 화면(/admin/reply-draft)에서: 손님 글 → 답변 초안.
 * 손님 글·초안은 저장하지도, 로그에 찍지도 않는다. 대표 1명당 1분에 limiter.max 번.
 */
export async function draftForAdmin(username: string, text: string, deps: { reply: ReplyDeps; limiter: RateLimiter }): Promise<DraftState> {
  if (!text.trim()) return { ok: false, message: "손님 메시지를 붙여 넣어 주세요." };
  const take = deps.limiter.take(`admin:${username}`);
  if (!take.ok) {
    return { ok: false, message: `너무 자주 눌렀습니다 (1분에 ${deps.limiter.max}번까지). 약 ${Math.ceil(take.retryAfterMs / 1000)}초 뒤에 다시 해 주세요.` };
  }
  const r = await generateDraft(text, deps.reply);
  switch (r.kind) {
    case "draft":
      return r.warnings.length
        ? { ok: true, draft: r.text, note: isHumanRequestedInput(text) ? NOTES.HUMAN_REQUESTED : undefined, warnings: r.warnings.map(warningText) }
        : { ok: true, draft: r.text, note: isHumanRequestedInput(text) ? NOTES.HUMAN_REQUESTED : undefined };
    case "handoff":
      return { ok: true, draft: r.text, note: NOTES[r.reason] };
    case "invalid":
      return r.reason === "empty"
        ? { ok: false, message: "손님 메시지를 붙여 넣어 주세요." }
        : { ok: false, message: `메시지가 너무 깁니다 (${MAX_INPUT_CHARS}자까지). 나눠서 넣어 주세요.` };
    case "error":
      switch (r.error) {
        case "NOT_CONFIGURED":
          return { ok: false, message: "AI 연결 설정(LLM_BASE_URL·LLM_MODEL)이 없거나 잘못되었습니다. README-ko 의 「대표님 PC 의 AI 연결」 장을 보세요." };
        case "UNREACHABLE":
          return {
            ok: false,
            message: "대표님 PC 의 AI 에 연결하지 못했습니다. PC 가 켜져 있는지, Ollama·LM Studio 가 실행 중인지, Windows 방화벽에서 NAS 주소를 허용했는지 확인해 주세요.",
          };
        case "TIMEOUT":
          return {
            ok: false,
            message: `AI 가 ${Math.ceil((deps.reply.llm?.timeoutMs ?? 0) / 1000)}초 안에 답하지 않았습니다. 잠시 뒤 다시 해 보거나, PC 가 바쁜지(다른 프로그램) 확인해 주세요.`,
          };
        case "BAD_RESPONSE":
          return r.status
            ? { ok: false, message: `AI 가 오류를 돌려주었습니다 (HTTP ${r.status}). 모델 이름(LLM_MODEL)이 PC 에 받은 모델과 같은지 확인해 주세요.` }
            : { ok: false, message: "AI 의 답을 읽지 못했습니다. 다시 해 보고, 계속되면 모델을 바꿔 보세요." };
        case "FAQ_MISSING":
          return { ok: false, message: "FAQ 파일(content/ai/faq-ko.md)을 읽지 못했습니다. 파일이 있는지 확인해 주세요." };
        case "TRUNCATED":
          return {
            ok: false,
            message: "AI 가 생각(추론)에 글자 수를 다 써서 답을 쓰지 못했습니다. .env 의 LLM_REASONING 을 off(기본)로 두거나, LLM_MAX_TOKENS 를 늘려 주세요.",
          };
        case "ABORTED":
          return { ok: false, message: "중단되었습니다. 다시 해 주세요." };
      }
  }
}
