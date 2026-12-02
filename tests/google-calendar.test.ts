import { describe, expect, it } from "vitest";
import { GoogleCalendarGateway, googleEventId, oauthRefreshTokenProvider, serviceAccountTokenProvider } from "../src/lib/calendar/google";
import { CalendarUnavailableError, type CalendarEvent } from "../src/lib/calendar/types";
import { setup, sampleForm, approveInput } from "./helpers";
import { ApplicationService } from "../src/lib/applications";
import { loadOptions } from "../src/lib/config";

/**
 * Google Calendar API v3 의 events 동작을 흉내 내는 가짜 서버 (fetch 대신 끼운다).
 * 실제 Google 에는 한 번도 연결하지 않는다.
 * - PATCH  /calendars/{cid}/events/{id}  : 없으면 404, 있으면 고침 (지운 일정도 status 로 되살릴 수 있음 = Google 과 같음)
 * - POST   /calendars/{cid}/events        : body.id 가 이미 있으면(지운 것 포함) 409
 * - DELETE /calendars/{cid}/events/{id}  : 없으면 404, 이미 지웠으면 410
 */
type Obj = Record<string, unknown>;
function patchMerge(cur: Obj, patch: Obj): Obj {
  const out: Obj = { ...cur };
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete out[k];
    else if (typeof v === "object" && !Array.isArray(v) && typeof out[k] === "object" && out[k] !== null) out[k] = patchMerge(out[k] as Obj, v as Obj);
    else out[k] = v;
  }
  return out;
}

function fakeGoogle(opts: { failWith?: number[] } = {}) {
  const events = new Map<string, Record<string, unknown>>();
  const calls: { method: string; url: string; auth: string | null; body: unknown }[] = [];
  const failures = [...(opts.failWith ?? [])];
  const json = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  const fetchImpl = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const auth = new Headers(init?.headers).get("authorization");
    calls.push({ method, url: url.toString(), auth, body });
    if (url.host !== "www.googleapis.com") throw new Error(`unexpected host ${url.host}`);
    const failure = failures.shift();
    if (failure) return json(failure, { error: { code: failure } });
    const m = /^\/calendar\/v3\/calendars\/([^/]+)\/events(?:\/([^/]+))?$/.exec(url.pathname);
    if (!m) return json(400);
    const id = m[2] ? decodeURIComponent(m[2]) : undefined;
    if (method === "PATCH" && id) {
      const cur = events.get(id);
      if (!cur) return json(404);
      // Google 의 PATCH 처럼: 안쪽 객체는 섞고(merge), null 은 그 칸을 지운다 (L-r3-2 를 재현하려고)
      const next = patchMerge(cur, body);
      events.set(id, next);
      return json(200, next);
    }
    if (method === "POST" && !id) {
      if (events.has(body.id)) return json(409);
      events.set(body.id, { status: "confirmed", ...body });
      return json(200, events.get(body.id));
    }
    if (method === "DELETE" && id) {
      const cur = events.get(id);
      if (!cur) return json(404);
      if (cur.status === "cancelled") return json(410);
      events.set(id, { ...cur, status: "cancelled" });
      return new Response(null, { status: 204 });
    }
    return json(405);
  };
  const live = () => [...events.entries()].filter(([, e]) => e.status !== "cancelled");
  const failNext = (status: number) => failures.push(status);
  return { fetchImpl, events, calls, live, failNext };
}

const CAL_ID = "family-cal@group.calendar.google.com";
const APP_ID = "8969f8b4-e9dd-4d3a-8688-3da866adb61b";
const ev = (over: Partial<CalendarEvent> = {}): CalendarEvent => ({
  key: APP_ID,
  title: "입주 배송 #8969f8b4 오후",
  description: "주소: 架空",
  date: "2026-12-03",
  start: "13:00",
  end: "19:00",
  timeZone: "Asia/Tokyo",
  ...over,
});

function gateway(g = fakeGoogle()) {
  let tokenCalls = 0;
  const gw = new GoogleCalendarGateway({
    calendarId: CAL_ID,
    getAccessToken: async () => {
      tokenCalls++;
      return "test-access-token";
    },
    fetch: g.fetchImpl as typeof fetch,
  });
  return { gw, g, tokenCalls: () => tokenCalls };
}

describe("Google 일정 id (중복 방지 키 = 신청 id)", () => {
  it("신청 id 로 늘 같은 id 를 만든다. Google 규칙(a-v, 0-9, 5~1024자)에 맞다", () => {
    const id = googleEventId(APP_ID);
    expect(id).toBe("cc8969f8b4e9dd4d3a86883da866adb61b");
    expect(id).toMatch(/^[a-v0-9]{5,1024}$/);
    expect(googleEventId(APP_ID)).toBe(id);
  });
  it("UUID 가 아닌 키는 거절 (잘못된 id 로 남의 일정을 건드리지 않게)", () => {
    expect(() => googleEventId("../../x")).toThrow();
  });
});

describe("GoogleCalendarGateway (가짜 서버, 실제 Google 연결 없음)", () => {
  it("처음 upsert: PATCH 404 → POST 로 만든다. 시간대 일정, 신청 id 를 extendedProperties 에", async () => {
    const { gw, g } = gateway();
    await gw.upsert(ev());
    expect(g.calls.map((c) => c.method)).toEqual(["PATCH", "POST"]);
    const created = g.events.get(googleEventId(APP_ID))!;
    expect(created.summary).toBe("입주 배송 #8969f8b4 오후");
    expect(created.start).toEqual({ dateTime: "2026-12-03T13:00:00", timeZone: "Asia/Tokyo" });
    expect(created.end).toEqual({ dateTime: "2026-12-03T19:00:00", timeZone: "Asia/Tokyo" });
    expect(created.extendedProperties).toEqual({ private: { applicationId: APP_ID } });
    expect(created.status).toBe("confirmed");
    // 캘린더 id 는 URL 인코딩, 토큰은 Authorization 헤더로만
    expect(g.calls[0].url).toContain(`/calendars/${encodeURIComponent(CAL_ID)}/events/`);
    expect(g.calls.every((c) => c.auth === "Bearer test-access-token")).toBe(true);
    expect(g.calls.every((c) => !c.url.includes("test-access-token"))).toBe(true);
  });

  it("두 번째 upsert 는 PATCH 하나로 고친다 (일정은 하나)", async () => {
    const { gw, g } = gateway();
    await gw.upsert(ev());
    await gw.upsert(ev({ date: "2026-12-04", start: "08:00", end: "13:00" }));
    expect(g.live()).toHaveLength(1);
    expect(g.events.get(googleEventId(APP_ID))!.start).toEqual({ dateTime: "2026-12-04T08:00:00", timeZone: "Asia/Tokyo" });
    expect(g.calls.map((c) => c.method)).toEqual(["PATCH", "POST", "PATCH"]);
  });

  it("시간대가 없으면 종일 일정 (end 는 다음 날)", async () => {
    const { gw, g } = gateway();
    await gw.upsert(ev({ start: null, end: null, date: "2026-12-31" }));
    const e = g.events.get(googleEventId(APP_ID))!;
    expect(e.start).toEqual({ date: "2026-12-31" });
    expect(e.end).toEqual({ date: "2027-01-01" });
  });

  it("remove: DELETE. 이미 없거나(404) 이미 지웠으면(410) 성공으로 본다", async () => {
    const { gw, g } = gateway();
    await gw.remove(APP_ID); // 404
    await gw.upsert(ev());
    await gw.remove(APP_ID);
    expect(g.live()).toHaveLength(0);
    await gw.remove(APP_ID); // 410
  });

  it("지운 일정을 다시 upsert 하면 같은 id 로 되살린다 (status: confirmed)", async () => {
    const { gw, g } = gateway();
    await gw.upsert(ev());
    await gw.remove(APP_ID);
    await gw.upsert(ev({ title: "입주 배송 #8969f8b4 오전" }));
    const e = g.events.get(googleEventId(APP_ID))!;
    expect(e.status).toBe("confirmed");
    expect(e.summary).toBe("입주 배송 #8969f8b4 오전");
    expect(g.live()).toHaveLength(1);
  });

  it("동시에 만들다 POST 가 409 면 PATCH 로 고친다", async () => {
    const g = fakeGoogle();
    const { gw } = gateway(g);
    // 다른 쪽이 먼저 만든 상황: PATCH 404 를 받은 뒤 POST 직전에 생김
    const orig = g.fetchImpl;
    let first = true;
    const racing = async (input: string | URL | Request, init?: RequestInit) => {
      const r = await orig(input, init);
      if (first && init?.method === "PATCH" && r.status === 404) {
        first = false;
        g.events.set(googleEventId(APP_ID), { id: googleEventId(APP_ID), status: "confirmed", summary: "먼저 만든 것" });
      }
      return r;
    };
    const gw2 = new GoogleCalendarGateway({ calendarId: CAL_ID, getAccessToken: async () => "t", fetch: racing as typeof fetch });
    await gw2.upsert(ev());
    expect(g.calls.map((c) => c.method)).toEqual(["PATCH", "POST", "PATCH"]);
    expect(g.events.get(googleEventId(APP_ID))!.summary).toBe("입주 배송 #8969f8b4 오후");
    void gw;
  });

  it("오류는 코드만 담은 CalendarUnavailableError (내용·토큰을 메시지에 넣지 않음)", async () => {
    for (const [status, code] of [
      [401, "GOOGLE_401"],
      [403, "GOOGLE_403"],
      [500, "GOOGLE_500"],
    ] as const) {
      // 401 은 새 토큰으로 한 번 더 보내므로, 두 번 다 실패하게 둔다
      const { gw } = gateway(fakeGoogle({ failWith: [status, status] }));
      const err = await gw.upsert(ev()).catch((e) => e);
      expect(err).toBeInstanceOf(CalendarUnavailableError);
      expect(err.code).toBe(code);
      expect(String(err.message)).not.toContain("test-access-token");
      expect(String(err.message)).not.toContain("架空");
    }
  });

  it("네트워크 오류·토큰 오류도 코드만", async () => {
    const down = new GoogleCalendarGateway({
      calendarId: CAL_ID,
      getAccessToken: async () => "t",
      fetch: (async () => {
        throw new TypeError("fetch failed");
      }) as typeof fetch,
    });
    expect((await down.remove(APP_ID).catch((e) => e)).code).toBe("GOOGLE_NETWORK");
    const noToken = new GoogleCalendarGateway({
      calendarId: CAL_ID,
      getAccessToken: async () => {
        throw new Error("boom");
      },
      fetch: fakeGoogle().fetchImpl as typeof fetch,
    });
    expect((await noToken.upsert(ev()).catch((e) => e)).code).toBe("GOOGLE_AUTH");
  });

  it("앱의 서비스와 함께: 승인 → 만들기, 변경 요청 → 표시, 취소 승인 → 지움, 실패 → 재시도로 맞춤", async () => {
    const ctx = await setup();
    const g = fakeGoogle();
    const gw = new GoogleCalendarGateway({ calendarId: CAL_ID, getAccessToken: async () => "t", fetch: g.fetchImpl as typeof fetch });
    const svc = new ApplicationService(ctx.db, gw, loadOptions(), { now: () => new Date("2026-12-01T01:00:00Z") }, { requireEstimate: false, requireCustomerConfirm: false });
    const res = await svc.submit(sampleForm());
    if (!res.ok) throw new Error();
    await svc.approve(res.id, approveInput({ timeSlotId: "am" }));
    expect(g.live()).toHaveLength(2);
    const v = (await svc.getForCustomer(res.token))!.version;
    await svc.updateByCustomer(res.token, sampleForm({ roomNumber: "305" }), v);
    expect(String(g.events.get(googleEventId(res.id))!.summary).startsWith("[변경 요청")).toBe(true);
    await svc.cancelByCustomer(res.token);
    const app = (await svc.getForAdmin(res.id))!;
    // 지우는 순간 Google 이 500 → 상태는 error (코드만), 다시 시도로 지워진다
    g.failNext(500);
    await svc.approveCancel(res.id, app.version);
    expect((await svc.getForAdmin(res.id))!.calendarStatus).toBe("error");
    expect((await svc.getForAdmin(res.id))!.calendarError).toBe("GOOGLE_500");
    expect(g.live()).toHaveLength(2);
    await svc.retryCalendar(res.id);
    expect((await svc.getForAdmin(res.id))!.calendarStatus).toBe("synced");
    expect(g.live()).toHaveLength(0);
  });

  it("uses a valid Google event id for the separate operator pickup-reminder event", () => {
    expect(googleEventId(`${APP_ID}:end`)).toBe(`${googleEventId(APP_ID)}e`);
  });
});

describe("토큰 공급 (실제 키·토큰은 만들지 않는다: 서명은 가짜 signer)", () => {
  const fakeSigner = (data: string) => Buffer.from(`sig(${data.length})`);

  function tokenServer() {
    const requests: URLSearchParams[] = [];
    let n = 0;
    const fetchImpl = async (input: string | URL | Request, init?: RequestInit) => {
      expect(String(input)).toBe("https://oauth2.googleapis.com/token");
      expect(init?.method).toBe("POST");
      const form = new URLSearchParams(String(init?.body));
      requests.push(form);
      n++;
      return new Response(JSON.stringify({ access_token: `fake-token-${n}`, expires_in: 3600, token_type: "Bearer" }), { status: 200 });
    };
    return { fetchImpl, requests };
  }

  it("서비스 계정: JWT(RS256) 로 토큰을 받고, 만료 1분 전까지 다시 쓰고, 그 뒤 새로 받는다", async () => {
    const ts = tokenServer();
    let now = new Date("2026-12-01T00:00:00Z").getTime();
    const get = serviceAccountTokenProvider({
      clientEmail: "intake-bot@example-project.iam.gserviceaccount.com",
      sign: fakeSigner,
      fetch: ts.fetchImpl as typeof fetch,
      now: () => now,
    });
    expect(await get()).toBe("fake-token-1");
    expect(await get()).toBe("fake-token-1");
    now += 3600_000 - 30_000;
    expect(await get()).toBe("fake-token-2");
    expect(ts.requests).toHaveLength(2);
    const form = ts.requests[0];
    expect(form.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:jwt-bearer");
    const parts = form.get("assertion")!.split(".");
    expect(parts).toHaveLength(3);
    const [h, c] = parts.slice(0, 2).map((p) => JSON.parse(Buffer.from(p, "base64url").toString()));
    expect(Buffer.from(parts[2], "base64url").toString()).toBe(`sig(${parts[0].length + 1 + parts[1].length})`);
    expect(h).toEqual({ alg: "RS256", typ: "JWT" });
    expect(c.iss).toBe("intake-bot@example-project.iam.gserviceaccount.com");
    expect(c.scope).toBe("https://www.googleapis.com/auth/calendar.events");
    expect(c.aud).toBe("https://oauth2.googleapis.com/token");
    expect(c.exp - c.iat).toBe(3600);
  });

  it("OAuth: refresh token 으로 access token 을 받는다 (scope 는 동의할 때 calendar.events)", async () => {
    const ts = tokenServer();
    const get = oauthRefreshTokenProvider({ clientId: "cid", clientSecret: "csecret", refreshToken: "rtoken", fetch: ts.fetchImpl as typeof fetch, now: () => 0 });
    expect(await get()).toBe("fake-token-1");
    const form = ts.requests[0];
    expect(form.get("grant_type")).toBe("refresh_token");
    expect(form.get("refresh_token")).toBe("rtoken");
    expect(form.get("client_id")).toBe("cid");
  });

  it("토큰 서버가 실패하면 예외 (메시지에 비밀값 없음)", async () => {
    const get = oauthRefreshTokenProvider({
      clientId: "cid",
      clientSecret: "csecret",
      refreshToken: "rtoken",
      fetch: (async () => new Response('{"error":"invalid_grant"}', { status: 400 })) as typeof fetch,
      now: () => 0,
    });
    const err = await get().catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(String(err.message)).not.toContain("csecret");
    expect(String(err.message)).not.toContain("rtoken");
  });
});

describe("캘린더 설정 (fake / google 전환, 기본은 fake)", async () => {
  const { calendarConfigFromEnv } = await import("../src/lib/calendar/config");
  it("아무것도 없으면 fake", () => {
    expect(calendarConfigFromEnv({})).toEqual({ provider: "fake" });
  });
  it("google 인데 필요한 값이 없으면 바로 알려 준다 (어떤 이름이 빠졌는지만)", () => {
    expect(() => calendarConfigFromEnv({ CALENDAR_PROVIDER: "google" })).toThrow(/GOOGLE_CALENDAR_ID/);
    expect(() => calendarConfigFromEnv({ CALENDAR_PROVIDER: "google", GOOGLE_CALENDAR_ID: "x" })).toThrow(/GOOGLE_SERVICE_ACCOUNT_KEY_FILE|GOOGLE_OAUTH/);
  });
  it("서비스 계정 또는 OAuth 설정을 고른다", () => {
    expect(calendarConfigFromEnv({ CALENDAR_PROVIDER: "google", GOOGLE_CALENDAR_ID: "c", GOOGLE_SERVICE_ACCOUNT_KEY_FILE: "/secure/key.json" })).toEqual({
      provider: "google",
      calendarId: "c",
      auth: { kind: "service_account", keyFile: "/secure/key.json" },
    });
    expect(
      calendarConfigFromEnv({ CALENDAR_PROVIDER: "google", GOOGLE_CALENDAR_ID: "c", GOOGLE_OAUTH_CLIENT_ID: "i", GOOGLE_OAUTH_CLIENT_SECRET: "s", GOOGLE_OAUTH_REFRESH_TOKEN: "r" }),
    ).toEqual({ provider: "google", calendarId: "c", auth: { kind: "oauth", clientId: "i", clientSecret: "s", refreshToken: "r" } });
  });
  it("모르는 값은 거절", () => {
    expect(() => calendarConfigFromEnv({ CALENDAR_PROVIDER: "timetree" })).toThrow();
  });
});

describe("401 뒤에는 토큰을 버리고 한 번만 다시 받는다 (L-r3-1)", () => {
  function rotatingTokens() {
    let refreshes = 0;
    const get = async (opts?: { refresh?: boolean }) => {
      if (opts?.refresh) refreshes++;
      return refreshes === 0 ? "tok-1" : `tok-${refreshes + 1}`;
    };
    return { get, refreshes: () => refreshes };
  }

  it("옛 토큰이 401 이면 새 토큰으로 같은 요청을 한 번 더 보내 성공한다", async () => {
    const g = fakeGoogle();
    const t = rotatingTokens();
    const reject401 = (async (i: string | URL | Request, init?: RequestInit) => {
      if (new Headers(init?.headers).get("authorization") === "Bearer tok-1") {
        g.calls.push({ method: init?.method ?? "GET", url: String(i), auth: "Bearer tok-1", body: null });
        return new Response("{}", { status: 401 });
      }
      return g.fetchImpl(i, init);
    }) as typeof fetch;
    const gw = new GoogleCalendarGateway({ calendarId: CAL_ID, getAccessToken: t.get, fetch: reject401 });
    await gw.upsert(ev());
    expect(t.refreshes()).toBe(1);
    expect(g.calls.map((c) => `${c.method} ${c.auth}`)).toEqual(["PATCH Bearer tok-1", "PATCH Bearer tok-2", "POST Bearer tok-2"]);
    expect(g.live()).toHaveLength(1);
    // 그 뒤 요청은 새 토큰으로 바로 간다 (다시 받지 않음)
    await gw.remove(APP_ID);
    expect(t.refreshes()).toBe(1);
  });

  it("새 토큰도 401 이면 더 돌지 않고 GOOGLE_401 (다시 받기는 한 번뿐)", async () => {
    const t = rotatingTokens();
    let calls = 0;
    const always401 = (async () => {
      calls++;
      return new Response("{}", { status: 401 });
    }) as typeof fetch;
    const gw = new GoogleCalendarGateway({ calendarId: CAL_ID, getAccessToken: t.get, fetch: always401 });
    expect((await gw.remove(APP_ID).catch((e) => e)).code).toBe("GOOGLE_401");
    expect(calls).toBe(2);
    expect(t.refreshes()).toBe(1);
  });

  it("토큰 공급자는 refresh 요청을 받으면 캐시를 버리고 새로 받는다", async () => {
    let n = 0;
    const tokenFetch = (async () => {
      n++;
      return new Response(JSON.stringify({ access_token: `fake-token-${n}`, expires_in: 3600 }), { status: 200 });
    }) as typeof fetch;
    const get = oauthRefreshTokenProvider({ clientId: "cid", clientSecret: "cs", refreshToken: "rt", fetch: tokenFetch, now: () => 0 });
    expect(await get()).toBe("fake-token-1");
    expect(await get()).toBe("fake-token-1");
    expect(await get({ refresh: true })).toBe("fake-token-2");
    expect(await get()).toBe("fake-token-2");
  });
});

describe("종일 ↔ 시간대 바꾸기에서 안 쓰는 칸을 지운다 (L-r3-2)", () => {
  it("종일 → 시간대: PATCH 뒤 start/end 에 date 가 남지 않는다 (Google 처럼 섞는 PATCH)", async () => {
    const { gw, g } = gateway();
    await gw.upsert(ev({ start: null, end: null }));
    await gw.upsert(ev({ start: "08:00", end: "13:00" }));
    const e = g.events.get(googleEventId(APP_ID))!;
    expect(e.start).toEqual({ dateTime: "2026-12-03T08:00:00", timeZone: "Asia/Tokyo" });
    expect(e.end).toEqual({ dateTime: "2026-12-03T13:00:00", timeZone: "Asia/Tokyo" });
  });

  it("시간대 → 종일: dateTime·timeZone 이 남지 않는다", async () => {
    const { gw, g } = gateway();
    await gw.upsert(ev());
    await gw.upsert(ev({ start: null, end: null }));
    const e = g.events.get(googleEventId(APP_ID))!;
    expect(e.start).toEqual({ date: "2026-12-03" });
    expect(e.end).toEqual({ date: "2026-12-04" });
  });

  it("처음 만드는 POST 에는 null 칸을 보내지 않는다", async () => {
    const { gw, g } = gateway();
    await gw.upsert(ev());
    const post = g.calls.find((c) => c.method === "POST")!;
    expect(JSON.stringify(post.body)).not.toContain("null");
  });
});

describe("호출 기록 (CALENDAR_DEBUG_LOG, 선택)", () => {
  it("방법·eventId·상태 코드만 남기고, 토큰·캘린더 ID·일정 내용은 남기지 않는다", async () => {
    const g = fakeGoogle();
    const lines: string[] = [];
    const gw = new GoogleCalendarGateway({ calendarId: CAL_ID, getAccessToken: async () => "test-access-token", fetch: g.fetchImpl as typeof fetch, log: (l) => lines.push(l) });
    await gw.upsert(ev());
    await gw.remove(APP_ID);
    const id = googleEventId(APP_ID);
    expect(lines).toEqual([`[calendar] PATCH ${id} -> 404`, `[calendar] POST ${id} -> 200`, `[calendar] DELETE ${id} -> 204`]);
    const all = lines.join("\n");
    for (const secret of ["test-access-token", CAL_ID, encodeURIComponent(CAL_ID), "입주 배송", "架空"]) expect(all).not.toContain(secret);
  });
});
