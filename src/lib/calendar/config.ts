/**
 * 캘린더 설정 (환경 변수). 기본은 fake (개발용 가짜, DB 표에 저장).
 *
 *   CALENDAR_PROVIDER=fake | google
 *   GOOGLE_CALENDAR_ID=...                       (google 일 때 필수)
 *   서비스 계정(권장): GOOGLE_SERVICE_ACCOUNT_KEY_FILE=/저장소 밖/key.json
 *   OAuth          : GOOGLE_OAUTH_CLIENT_ID / GOOGLE_OAUTH_CLIENT_SECRET / GOOGLE_OAUTH_REFRESH_TOKEN
 *
 * 오류 메시지에는 빠진 변수의 "이름"만 넣고 값은 넣지 않는다.
 */
export type CalendarConfig =
  | { provider: "fake" }
  | {
      provider: "google";
      calendarId: string;
      auth: { kind: "service_account"; keyFile: string } | { kind: "oauth"; clientId: string; clientSecret: string; refreshToken: string };
    };

type Env = Record<string, string | undefined>;

export function calendarConfigFromEnv(env: Env): CalendarConfig {
  const provider = (env.CALENDAR_PROVIDER ?? "fake").trim() || "fake";
  if (provider === "fake") return { provider: "fake" };
  if (provider !== "google") throw new Error(`CALENDAR_PROVIDER 는 fake 또는 google 이어야 합니다`);

  const v = (k: string) => (env[k] ?? "").trim();
  if (!v("GOOGLE_CALENDAR_ID")) throw new Error("CALENDAR_PROVIDER=google 에는 GOOGLE_CALENDAR_ID 가 필요합니다");
  const calendarId = v("GOOGLE_CALENDAR_ID");

  if (v("GOOGLE_SERVICE_ACCOUNT_KEY_FILE")) {
    return { provider: "google", calendarId, auth: { kind: "service_account", keyFile: v("GOOGLE_SERVICE_ACCOUNT_KEY_FILE") } };
  }
  const oauth = ["GOOGLE_OAUTH_CLIENT_ID", "GOOGLE_OAUTH_CLIENT_SECRET", "GOOGLE_OAUTH_REFRESH_TOKEN"];
  if (oauth.every((k) => v(k))) {
    return {
      provider: "google",
      calendarId,
      auth: { kind: "oauth", clientId: v(oauth[0]), clientSecret: v(oauth[1]), refreshToken: v(oauth[2]) },
    };
  }
  throw new Error("CALENDAR_PROVIDER=google 에는 GOOGLE_SERVICE_ACCOUNT_KEY_FILE 또는 GOOGLE_OAUTH_CLIENT_ID·GOOGLE_OAUTH_CLIENT_SECRET·GOOGLE_OAUTH_REFRESH_TOKEN 이 필요합니다");
}
