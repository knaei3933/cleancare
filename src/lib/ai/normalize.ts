/**
 * 검사 전에 글을 같은 모양으로 (REVIEW-ai H1·L2).
 * - NFKC: 전각 숫자·문자·기호(１２，０００・％・ｓｙｓｔｅｍ)를 보통 모양으로
 * - 보이지 않는 글자(Default_Ignorable_Code_Point)·제어 문자를 지움
 * - 공백은 하나로
 */
/** 보이지 않는 글자 (REVIEW-ai 재검수 R1): Default_Ignorable_Code_Point 전부(초성 채움 U+115F·CGJ·이체자 선택자·태그 문자 등) + 제어 문자 (공백류는 남겨 아래에서 하나로) */
const INVISIBLE = /(?![\t\n\r ])[\p{Default_Ignorable_Code_Point}\p{Cc}]/gu;

export function normalizeText(s: string): string {
  return s.normalize("NFKC").replace(INVISIBLE, "").replace(/\s+/g, " ").trim();
}

/**
 * 보여 줄 글 (直し 4 S3): 줄바꿈·빈 줄은 남기고, 보이지 않는 글자만 지운다 (\r\n → \n).
 * 검사는 normalizeText·compactKey 로 따로 한다.
 */
export function cleanForDisplay(s: string): string {
  return s.replace(/\r\n?/g, "\n").replace(INVISIBLE, "").trim();
}

/** 낱말 찾기용: 정규화 + 소문자 + 공백·문장부호를 모두 뺀 모양 ("확 정"→"확정", "주 소"→"주소") */
export function compactKey(s: string): string {
  return normalizeText(s)
    .toLowerCase()
    .replace(/[\s.,!?。、!?~·・\-–—:;'"`()[\]{}<>「」『』*_/\\|]/g, "");
}
