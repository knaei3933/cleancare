import { readFileSync } from "node:fs";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { createDbFromEnv, type Db } from "./db";
import { ApplicationService } from "./applications";
import { AdminAuth } from "./auth";
import { DevDbCalendar } from "./calendar/fake";
import { calendarConfigFromEnv } from "./calendar/config";
import { GoogleCalendarGateway, oauthRefreshTokenProvider, serviceAccountTokenProvider } from "./calendar/google";
import type { CalendarGateway } from "./calendar/types";
import { loadOptions } from "./config";
import { withSubmitLimit } from "./rate-settings";
import { buildConsentDocs, consentSettingsFromEnv, type ConsentDocs } from "./consent";
import { validateAiEnv } from "./ai/runtime";
import { validateCookieEnv } from "./cookie";
import { sheetsConfigFromEnv } from "./sheets/config";
import { GoogleSheetsClient, SHEETS_SCOPE } from "./sheets/google";
import { SheetSync } from "./sheets/sync";
import { estimateRequiredFromEnv } from "./estimate";
import { PostalRateLimit, postalLookupFromEnv, type PostalLookup } from "./postal";
import { paymentDueDaysFromEnv } from "./flow";
import { applyUrlFromEnv } from "./ai/knowledge";
import { KakaoNotifier, kakaoNotifyConfigFromEnv } from "./kakao-notify";

export const ADMIN_COOKIE = "cc_admin";

/** sheets.serviceAccountEmail: 대표가 시트를 "편집자"로 공유할 곳 (관리 화면에만 보인다. 비밀 값이 아니다) */
export type SheetsInfo = { sync: SheetSync | null; serviceAccountEmail: string | null; intervalSeconds: number };

/** devCalendar 는 CALENDAR_PROVIDER=fake 일 때만 있다 */
type Ctx = {
  db: Db;
  svc: ApplicationService;
  auth: AdminAuth;
  devCalendar: DevDbCalendar | null;
  calendarProvider: "fake" | "google";
  consent: ConsentDocs;
  sheets: SheetsInfo;
  /** 우편번호 → 주소 (POSTAL_PROVIDER). 횟수 제한은 같은 곳(IP)마다 */
  postal: { lookup: PostalLookup; limit: PostalRateLimit };
  /** 대표의 카카오톡 알림 (KAKAO_NOTIFY_REST_API_KEY 가 없으면 꺼져 있다: config = null) */
  kakaoNotify: KakaoNotifier;
};

/** 키 파일은 서버가 시작할 때만 읽는다 (저장소 밖에 두고, 값은 어디에도 찍지 않는다) */
function readServiceAccountKey(keyFile: string): { clientEmail: string; privateKey: string } {
  let key: { client_email?: string; private_key?: string };
  try {
    key = JSON.parse(readFileSync(keyFile, "utf8"));
  } catch {
    // JSON.parse 의 오류 문구는 입력 일부를 보여 줄 수 있으므로 쓰지 않는다 (키가 로그에 새지 않게)
    throw new Error("GOOGLE_SERVICE_ACCOUNT_KEY_FILE 를 읽지 못했습니다 (경로·형식 확인)");
  }
  if (!key.client_email || !key.private_key) throw new Error("GOOGLE_SERVICE_ACCOUNT_KEY_FILE 의 형식이 맞지 않습니다 (client_email/private_key)");
  return { clientEmail: key.client_email, privateKey: key.private_key };
}

const g = globalThis as unknown as { __intakeCtx?: Promise<Ctx> };

async function build(): Promise<Ctx> {
  // DATABASE_URL 이 있으면 Postgres, 없으면 PGlite (DATA_DIR)
  const db = await createDbFromEnv(process.env, process.cwd());
  const cal = calendarConfigFromEnv(process.env);
  let calendar: CalendarGateway;
  let devCalendar: DevDbCalendar | null = null;
  if (cal.provider === "google") {
    const getAccessToken =
      cal.auth.kind === "service_account"
        ? serviceAccountTokenProvider(readServiceAccountKey(cal.auth.keyFile))
        : oauthRefreshTokenProvider(cal.auth);
    calendar = new GoogleCalendarGateway({
      calendarId: cal.calendarId,
      getAccessToken,
      // 선택: 방법·eventId·상태 코드만 (토큰·캘린더 ID·내용은 남기지 않음)
      log: process.env.CALENDAR_DEBUG_LOG === "1" ? (line) => console.log(line) : undefined,
    });
  } else {
    devCalendar = new DevDbCalendar(db);
    calendar = devCalendar;
  }
  validateAiEnv(process.env); // KAKAO_REPLY_MODE=llm 등은 여기서 시작을 멈춘다
  validateCookieEnv(process.env); // ADMIN_COOKIE_SECURE 가 true/false 가 아니면 멈춘다
  const settings = consentSettingsFromEnv(process.env); // 보관 기간 값이 이상하면 여기서 시작을 멈춘다
  const consent = buildConsentDocs(settings);
  const sheetsCfg = sheetsConfigFromEnv(process.env); // 설정이 이상하면 시작을 멈춘다 (값은 찍지 않음)
  const options = withSubmitLimit(loadOptions(), process.env);
  const postal = { lookup: postalLookupFromEnv(process.env), limit: new PostalRateLimit() }; // 모르는 값이면 시작을 멈춘다
  const svc = new ApplicationService(db, calendar, options, undefined, {
    consent,
    retention: settings.retention,
    requireEstimate: estimateRequiredFromEnv(process.env),
    paymentDueDaysBefore: paymentDueDaysFromEnv(process.env), // 이상한 값이면 시작을 멈춘다
  });
  // 대표의 카카오톡 알림: 고객의 동작만. 보내기는 커밋 뒤에 따로 (실패해도 고객의 처리는 그대로)
  const kakaoNotify = new KakaoNotifier({ db, config: kakaoNotifyConfigFromEnv(process.env) }); // 키의 모양이 틀리면 시작을 멈춘다
  svc.onCustomerEvent((e) => kakaoNotify.notify(e));
  await svc.migrateLegacyTimeSlots();
  await svc.backfillRefNos(); // 예전 신청에 신청 번호 (feat/kakao-flow)

  // 스프레드시트 동기화 (SHEETS_PROVIDER=google 일 때만). 시트에 닿지 않아도 앱은 그대로 돈다 (관리 화면에 오류 코드).
  const sheets: SheetsInfo = { sync: null, serviceAccountEmail: null, intervalSeconds: 0 };
  if (sheetsCfg.provider === "google") {
    const key = readServiceAccountKey(sheetsCfg.keyFile);
    const client = new GoogleSheetsClient({
      spreadsheetId: sheetsCfg.spreadsheetId,
      sheetGid: sheetsCfg.sheetGid,
      getAccessToken: serviceAccountTokenProvider({ ...key, scope: SHEETS_SCOPE }),
    });
    const sync = new SheetSync(db, svc, client, options, { log: (line) => console.log(line) });
    svc.onChange(() => sync.schedule());
    sheets.sync = sync;
    sheets.serviceAccountEmail = key.clientEmail;
    sheets.intervalSeconds = sheetsCfg.intervalSeconds;
    void sync.run().catch(() => undefined);
    setInterval(() => void sync.run().catch(() => undefined), sheetsCfg.intervalSeconds * 1000).unref();
  }
  // 보관 기간 (RETENTION_DAYS_*): 설정했을 때만. 시작할 때 한 번, 그 뒤 1시간마다.
  if (settings.retention.doneDays !== null || settings.retention.closedDays !== null) {
    // 건수만 로그에 (신청 id·개인정보는 찍지 않는다)
    const purge = async () => {
      const r = await svc.purgeExpired();
      if (r.done || r.closed || r.keptCalendarNotRemoved) {
        console.log(`retention: deleted done=${r.done} closed=${r.closed}; kept (calendar event not removed yet)=${r.keptCalendarNotRemoved}`);
      }
    };
    await purge();
    setInterval(() => void purge().catch(() => console.error("retention purge failed")), 3600_000).unref();
  }
  const username = process.env.ADMIN_USERNAME;
  const passwordHash = process.env.ADMIN_PASSWORD_HASH;
  const auth = new AdminAuth(db, username && passwordHash ? { username, passwordHash } : null);
  return { db, svc, auth, devCalendar, calendarProvider: cal.provider, consent, sheets, postal, kakaoNotify };
}

export function ctx(): Promise<Ctx> {
  g.__intakeCtx ??= build();
  return g.__intakeCtx;
}

/** 대표 화면·동작 맨 앞에서 부른다. 로그인이 없으면 로그인 화면으로 보낸다. */
export async function requireAdminOrRedirect(): Promise<{ username: string }> {
  const { auth } = await ctx();
  const token = (await cookies()).get(ADMIN_COOKIE)?.value;
  // instanceof 대신 null 검사: 번들이 클래스를 여러 청크로 복제해도 안전하게 로그인 화면으로 보낸다
  const who = await auth.check(token);
  if (!who) redirect("/admin/login");
  return who;
}

/** server.mjs(커스텀 서버)가 정한 보낸 곳을 담는 헤더. 서버가 늘 지우고 다시 쓴다. */
export const CLIENT_HEADER = "x-intake-client";
const CUSTOM_SERVER_FLAG = Symbol.for("move-in-intake.custom-server");

/**
 * 요청을 보낸 곳 (로그인 잠금·신청 횟수 제한에 쓴다).
 * server.mjs 가 소켓 주소와 TRUSTED_PROXY_HOPS 로 정해 CLIENT_HEADER 에 넣는다 (손님이 보낸 같은 이름의 헤더는 지운다).
 * server.mjs 없이 띄웠으면(next dev / next start) 헤더를 믿지 않고 모두 "direct" 한 곳으로 센다 → 꾸며서 피할 수 없다.
 */
export async function clientSource(): Promise<string> {
  if ((globalThis as Record<symbol, unknown>)[CUSTOM_SERVER_FLAG] !== true) return "direct";
  const v = (await headers()).get(CLIENT_HEADER);
  return (v ?? "unknown").slice(0, 100);
}

/**
 * 손님 링크(카카오 카드·안내 문구)의 앞부분: 공개 주소 (PUBLIC_BASE_URL), 없으면 https 의 APP_BASE_URL. 없으면 null (링크를 넣지 않는다).
 * 손님이 열 수 없는 사내 주소(http://10.10.10.3…)는 쓰지 않는다.
 */
export function customerOrigin(env: Record<string, string | undefined> = process.env): string | null {
  const apply = applyUrlFromEnv(env);
  return apply ? apply.replace(/\/apply$/, "") : null;
}
