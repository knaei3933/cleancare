import { createSign } from "node:crypto";
import { addDays } from "../dates";
import { CalendarUnavailableError, type CalendarEvent, type CalendarGateway } from "./types";

/**
 * Google Calendar API v3 (events) 로 일정을 쓰는 구현.
 *
 * 중복 방지: 일정 id 를 신청 id 에서 정해서 만든다 ("cc" + UUID 의 16진수 32자).
 *   Google 의 id 규칙(base32hex 소문자 a–v·0–9, 5~1024자)에 맞고, 같은 신청은 늘 같은 일정이 된다.
 *   extendedProperties.private.applicationId 에도 신청 id 를 넣는다.
 * upsert : PATCH(있으면 고침, 지운 일정도 status=confirmed 로 되살림) → 404 면 POST(id 지정해 만듦) → 409(동시에 생김)면 다시 PATCH.
 * remove : DELETE. 404(없음)·410(이미 지움)은 성공.
 * 오류   : CalendarUnavailableError("GOOGLE_<상태코드>" | "GOOGLE_NETWORK" | "GOOGLE_AUTH") — 내용·토큰은 메시지에 넣지 않는다.
 */

const API = "https://www.googleapis.com/calendar/v3";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
export const CALENDAR_SCOPE = "https://www.googleapis.com/auth/calendar.events";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Fetch = typeof fetch;

export function googleEventId(applicationId: string): string {
  const [id, suffix] = applicationId.split(":");
  if (!id || !UUID.test(id) || (suffix !== undefined && suffix !== "end")) throw new Error("calendar key must be an application UUID");
  return `cc${id.replace(/-/g, "").toLowerCase()}${suffix ? "e" : ""}`;
}

/**
 * forPatch: PATCH 는 안쪽 객체(start/end)를 섞으므로, 종일 ↔ 시간대를 바꿀 때 안 쓰는 칸을 null 로 보내 지운다 (L-r3-2).
 * 처음 만드는 POST 에는 null 칸을 넣지 않는다.
 */
function eventBody(e: CalendarEvent, forPatch: boolean) {
  const timed = (t: string) =>
    forPatch ? { dateTime: `${e.date}T${t}:00`, timeZone: e.timeZone, date: null } : { dateTime: `${e.date}T${t}:00`, timeZone: e.timeZone };
  const allDay = (d: string) => (forPatch ? { date: d, dateTime: null, timeZone: null } : { date: d });
  const when = e.start && e.end ? { start: timed(e.start), end: timed(e.end) } : { start: allDay(e.date), end: allDay(addDays(e.date, 1)) };
  return {
    summary: e.title,
    description: e.description,
    ...when,
    status: "confirmed",
    extendedProperties: { private: { applicationId: e.key } },
  };
}

export class GoogleCalendarGateway implements CalendarGateway {
  private readonly fetch: Fetch;

  constructor(
    private readonly cfg: {
      calendarId: string;
      /** refresh: true 면 캐시를 버리고 새로 받는다 (401 뒤에 한 번) */
      getAccessToken: (opts?: { refresh?: boolean }) => Promise<string>;
      fetch?: Fetch;
      /** 선택: 호출마다 "방법 eventId -> 상태" 한 줄 (토큰·캘린더 ID·내용은 넣지 않음). CALENDAR_DEBUG_LOG=1 일 때 서버가 켠다 */
      log?: (line: string) => void;
    },
  ) {
    this.fetch = cfg.fetch ?? fetch;
  }

  async upsert(event: CalendarEvent): Promise<void> {
    const id = googleEventId(event.key);
    const body = eventBody(event, true);
    const patched = await this.call("PATCH", `/events/${id}`, body);
    if (patched.ok) return;
    if (patched.status !== 404) throw this.fail(patched.status);
    const created = await this.call("POST", "/events", { id, ...eventBody(event, false) });
    if (created.ok) return;
    if (created.status !== 409) throw this.fail(created.status);
    // 사이에 다른 쪽이 같은 id 로 만들었다 → 고친다
    const again = await this.call("PATCH", `/events/${id}`, body);
    if (!again.ok) throw this.fail(again.status);
  }

  async remove(key: string): Promise<void> {
    const res = await this.call("DELETE", `/events/${googleEventId(key)}`);
    if (res.ok || res.status === 404 || res.status === 410) return;
    throw this.fail(res.status);
  }

  /** 401 이면 토큰을 새로 받아 같은 요청을 한 번만 더 보낸다 (L-r3-1) */
  private async call(method: string, path: string, body?: unknown): Promise<{ ok: boolean; status: number }> {
    const first = await this.send(method, path, body, false);
    if (first.status !== 401) return first;
    return this.send(method, path, body, true);
  }

  private async send(method: string, path: string, body: unknown, refresh: boolean): Promise<{ ok: boolean; status: number }> {
    let token: string;
    try {
      token = await this.cfg.getAccessToken(refresh ? { refresh: true } : undefined);
    } catch {
      throw new CalendarUnavailableError("GOOGLE_AUTH");
    }
    const url = `${API}/calendars/${encodeURIComponent(this.cfg.calendarId)}${path}`;
    let res: Response;
    try {
      res = await this.fetch(url, {
        method,
        headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new CalendarUnavailableError("GOOGLE_NETWORK");
    }
    // 본문은 읽어서 버린다 (연결 재사용). 오류 본문도 기록하지 않는다.
    await res.arrayBuffer().catch(() => undefined);
    if (this.cfg.log) {
      const id = /\/events\/([a-v0-9]+)$/.exec(path)?.[1] ?? (body as { id?: string } | undefined)?.id ?? "-";
      this.cfg.log(`[calendar] ${method} ${id} -> ${res.status}`);
    }
    return { ok: res.ok, status: res.status };
  }

  private fail(status: number) {
    return new CalendarUnavailableError(`GOOGLE_${status}`);
  }
}

// ───────── 토큰 ─────────

type TokenResponse = { access_token?: string; expires_in?: number };

export type TokenProvider = (opts?: { refresh?: boolean }) => Promise<string>;

function cached(fetchToken: () => Promise<TokenResponse>, now: () => number): TokenProvider {
  let token: string | null = null;
  let expiresAt = 0;
  let inflight: Promise<string> | null = null;
  return async (opts) => {
    if (opts?.refresh && !inflight) token = null; // 401 을 받은 토큰은 버린다 (이미 받는 중이면 그 결과를 쓴다)
    if (token && now() < expiresAt - 60_000) return token;
    inflight ??= (async () => {
      try {
        const r = await fetchToken();
        if (!r.access_token) throw new Error("token response without access_token");
        token = r.access_token;
        expiresAt = now() + (r.expires_in ?? 3600) * 1000;
        return token;
      } finally {
        inflight = null;
      }
    })();
    return inflight;
  };
}

async function postForm(f: Fetch, form: Record<string, string>): Promise<TokenResponse> {
  const res = await f(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form).toString(),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    await res.arrayBuffer().catch(() => undefined);
    throw new Error(`token endpoint returned ${res.status}`);
  }
  return (await res.json()) as TokenResponse;
}

const b64url = (v: unknown) => Buffer.from(typeof v === "string" ? v : JSON.stringify(v)).toString("base64url");

/**
 * 서비스 계정 (권장). 대표의 캘린더를 서비스 계정 이메일에 "일정 변경" 권한으로 공유해서 쓴다.
 * sign: 기본은 RS256 으로 privateKey 서명. 테스트에서는 가짜 signer 를 넣는다 (실제 키를 만들지 않음).
 */
export function serviceAccountTokenProvider(o: {
  clientEmail: string;
  privateKey?: string;
  sign?: (data: string) => Buffer;
  fetch?: Fetch;
  now?: () => number;
  /** 기본은 캘린더 (calendar.events). 스프레드시트 동기화는 같은 서비스 계정으로 spreadsheets 를 따로 받는다 */
  scope?: string;
}): TokenProvider {
  const now = o.now ?? Date.now;
  const f = o.fetch ?? fetch;
  const sign =
    o.sign ??
    ((data: string) => {
      if (!o.privateKey) throw new Error("service account private key missing");
      return createSign("RSA-SHA256").update(data).sign(o.privateKey);
    });
  return cached(async () => {
    const iat = Math.floor(now() / 1000);
    const unsigned = `${b64url({ alg: "RS256", typ: "JWT" })}.${b64url({ iss: o.clientEmail, scope: o.scope ?? CALENDAR_SCOPE, aud: TOKEN_URL, iat, exp: iat + 3600 })}`;
    const assertion = `${unsigned}.${sign(unsigned).toString("base64url")}`;
    return postForm(f, { grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion });
  }, now);
}

/** OAuth (대표 계정으로 한 번 동의해서 받은 refresh token). 동의할 때 scope 는 calendar.events 만. */
export function oauthRefreshTokenProvider(o: { clientId: string; clientSecret: string; refreshToken: string; fetch?: Fetch; now?: () => number }) {
  const f = o.fetch ?? fetch;
  return cached(
    () => postForm(f, { grant_type: "refresh_token", refresh_token: o.refreshToken, client_id: o.clientId, client_secret: o.clientSecret }),
    o.now ?? Date.now,
  );
}
