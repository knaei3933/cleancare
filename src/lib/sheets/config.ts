/**
 * 스프레드시트 동기화 설정 (환경 변수). 기본은 꺼짐.
 *
 *   SHEETS_PROVIDER=off | google
 *   SHEETS_SPREADSHEET_ID=...            (google 일 때 필수. 시트 URL 의 /d/ 와 /edit 사이)
 *   SHEETS_SHEET_GID=0                   (시트 URL 의 #gid= 값, 기본 0)
 *   SHEETS_SYNC_INTERVAL_SECONDS=180     (시트를 읽는 간격, 60~3600, 기본 180 = 3분)
 *   GOOGLE_SERVICE_ACCOUNT_KEY_FILE=...  (캘린더와 같은 서비스 계정의 키 파일. 시트는 서비스 계정으로만 연결)
 *
 * 오류 메시지에는 변수의 "이름"만 넣고 값은 넣지 않는다.
 */
export type SheetsConfig =
  | { provider: "off" }
  | { provider: "google"; spreadsheetId: string; sheetGid: number; intervalSeconds: number; keyFile: string };

type Env = Record<string, string | undefined>;

export function sheetsConfigFromEnv(env: Env): SheetsConfig {
  const v = (k: string) => (env[k] ?? "").trim();
  const provider = v("SHEETS_PROVIDER") || "off";
  if (provider === "off") return { provider: "off" };
  if (provider !== "google") throw new Error("SHEETS_PROVIDER 는 off 또는 google 이어야 합니다");
  const spreadsheetId = v("SHEETS_SPREADSHEET_ID");
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(spreadsheetId)) throw new Error("SHEETS_PROVIDER=google 에는 SHEETS_SPREADSHEET_ID 가 필요합니다 (시트 URL 의 /d/ 와 /edit 사이)");
  const gidRaw = v("SHEETS_SHEET_GID") || "0";
  if (!/^\d{1,10}$/.test(gidRaw)) throw new Error("SHEETS_SHEET_GID 는 0 이상의 정수여야 합니다");
  const intRaw = v("SHEETS_SYNC_INTERVAL_SECONDS") || "180";
  const intervalSeconds = Number(intRaw);
  if (!/^\d+$/.test(intRaw) || intervalSeconds < 60 || intervalSeconds > 3600) throw new Error("SHEETS_SYNC_INTERVAL_SECONDS 는 60~3600 이어야 합니다");
  const keyFile = v("GOOGLE_SERVICE_ACCOUNT_KEY_FILE");
  if (!keyFile) throw new Error("SHEETS_PROVIDER=google 에는 GOOGLE_SERVICE_ACCOUNT_KEY_FILE 이 필요합니다 (캘린더와 같은 서비스 계정)");
  return { provider: "google", spreadsheetId, sheetGid: Number(gidRaw), intervalSeconds, keyFile };
}
