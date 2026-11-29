/**
 * 검사 전에 글을 같은 모양으로 (REVIEW-ai H1·L2).
 * - NFKC: 전각 숫자·문자·기호(１２，０００・％・ｓｙｓｔｅｍ)를 보통 모양으로
 * - 폭이 없는 글자·제어 문자(U+200B–U+200F, U+2060–U+206F, U+FEFF, U+00AD, Cc)를 지움
 * - 공백은 하나로
 */
const INVISIBLE = /[­᠎​-‏‪-‮⁠-⁯﻿]|[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;

export function normalizeText(s: string): string {
  return s.normalize("NFKC").replace(INVISIBLE, "").replace(/\s+/g, " ").trim();
}

/** 낱말 찾기용: 정규화 + 소문자 + 공백·문장부호를 모두 뺀 모양 ("확 정"→"확정", "주 소"→"주소") */
export function compactKey(s: string): string {
  return normalizeText(s)
    .toLowerCase()
    .replace(/[\s.,!?。、!?~·・\-–—:;'"`()[\]{}<>「」『』*_/\\|]/g, "");
}
