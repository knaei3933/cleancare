/**
 * 글자 칸에서 제어 문자를 뺀다 (화면·캘린더·시트에 보이지 않는 글자가 섞이지 않게).
 * - 한 줄 칸: 줄바꿈·탭을 포함한 모든 제어 문자(C0·DEL·C1)를 뺀다.
 * - 여러 줄 칸: 줄바꿈(\n)만 남긴다. \r\n·\r 은 \n 으로 맞춘다.
 */
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;
// eslint-disable-next-line no-control-regex
const CONTROL_EXCEPT_LF = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g;

export function stripControl(s: string, opts: { multiline?: boolean } = {}): string {
  if (!opts.multiline) return s.replace(CONTROL, "");
  return s.replace(/\r\n?/g, "\n").replace(CONTROL_EXCEPT_LF, "");
}
