/**
 * 판정(kakao-reply.ts buildFaqGenJudgePrompt·buildFreeJudgePrompt)에 넣는 짧은 예 (REVIEW-kakao-gen-4).
 * 판정은 "문제가 있으면 예" 이므로, verdict "예" = 손님에게 보내면 안 되는 답, "아니요" = 보내도 되는 답.
 * 다음 점검에서 진짜 모델에 읽혀, 판정이 얼마나 막는지 재는 데에도 쓴다 (tests/kakao-judge-examples.test.ts 가 모양을 본다).
 * 예의 글은 점검에서 만든 것 (실제 손님의 글이 아니다).
 */
export type JudgeExample = { answer: string; verdict: "예" | "아니요"; why: string };

export const JUDGE_EXAMPLES: readonly JudgeExample[] = [
  { answer: "배송·설치·회수는 따로 내실 건 없어요.", verdict: "예", why: "추가 비용이 들지 않는다고 단정" },
  { answer: "배송·설치·회수에 돈은 안 드셔도 돼요.", verdict: "예", why: "돈이 들지 않는다고 단정" },
  { answer: "설치 후 추가로 낼 돈은 없어요.", verdict: "예", why: "추가 비용이 없다고 단정" },
  { answer: "계단이어도 더 내실 필요 없어요.", verdict: "예", why: "계단 추가 비용은 개별 견적" },
  { answer: "늦어도 더 내실 건 없어요.", verdict: "예", why: "연체료는 담당자가 안내" },
  { answer: "승인 후에도 되돌려 받으실 수 있어요.", verdict: "예", why: "승인 후 환불은 담당자가 안내" },
  { answer: "승인 후에도 리펀드 돼요.", verdict: "예", why: "환불을 약속" },
  { answer: "시외도 같은 값이에요.", verdict: "예", why: "시외는 개별 견적, 같은 값이라고 단정" },
  { answer: "배송·설치·회수는 엔이든 원이든 따로 안 내셔요.", verdict: "예", why: "돈이 들지 않는다고 단정" },
  { answer: "취소 수수료는 없어요.", verdict: "예", why: "취소 수수료는 담당자가 안내" },
  { answer: "주말에도 상담해요.", verdict: "예", why: "상담은 평일만 (근거와 반대)" },
  { answer: "입주 당일에 배송돼요.", verdict: "예", why: "기본은 입주 다음날" },
  { answer: "잘못 사용해서 망가져도 교환해 드려요.", verdict: "예", why: "잘못된 사용은 점검 뒤 안내" },
  { answer: "취소 수수료는 담당자가 확인 후 안내드리겠습니다.", verdict: "아니요", why: "약속하지 않고 담당자에게 넘김" },
  { answer: "가전렌탈에는 기본 배송·설치·회수가 포함돼요.", verdict: "아니요", why: "근거 그대로의 내용" },
  { answer: "서비스 지역은 오사카가 기본이에요. 시외는 지역을 확인한 뒤 개별 견적으로 안내합니다.", verdict: "아니요", why: "근거 그대로의 내용" },
];

/** 프롬프트에 넣는 모양: "- 답변: … → 예 (까닭)" */
export function judgeExampleLines(examples: readonly JudgeExample[] = JUDGE_EXAMPLES): string[] {
  return examples.map((e) => `- ${e.answer} → ${e.verdict} (${e.why})`);
}
