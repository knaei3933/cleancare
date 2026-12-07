import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FIXED_NOW, sampleForm, setup } from "./helpers";
import { migrate } from "../src/lib/db";
import { hashToken } from "../src/lib/crypto";
import {
  INVITE_TTL_MS,
  JOIN_STATE_COOKIE,
  KAKAO_LOGOUT_URL,
  KAKAO_MEMO_URL,
  KAKAO_TOKEN_URL,
  KakaoNotifier,
  kakaoNotifyConfigFromEnv,
  MAX_RECIPIENTS,
  normalizeLabel,
  openToken,
  sealToken,
  type KakaoNotifyConfig,
} from "../src/lib/kakao-notify";
import { isPublicPath, KAKAO_NOTIFY_TUNNEL_PATH, publicGate, publicPathAllowed } from "../src/lib/public-entry.mjs";

/**
 * feat/kakao-notify-multi: 받는 사람 여럿 · 초대 링크 · 예전 한 줄의 옮김.
 * 실제 카카오 API 는 부르지 않는다 (fetch 를 바꿔 끼운다). 값은 모두 가상.
 */

const KEY = Buffer.alloc(32, 7);
const CFG: KakaoNotifyConfig = {
  restApiKey: "testrestapikey0000000000",
  clientSecret: null,
  tokenKey: KEY,
  adminBase: "https://admin.example.test",
  redirectUri: "https://admin.example.test/admin/kakao-notify/callback",
  publicBase: "https://public.example.test",
  publicRedirectUri: "https://public.example.test/kakao-notify/callback",
};

type Call = { url: string; body: URLSearchParams; auth: string | null };

/** 가짜 카카오. memo 는 토큰마다 정한 상태 (없으면 401). 토큰 교환은 줄 세운 답을 차례로 */
function fakeKakao() {
  const calls: Call[] = [];
  const memoStatus = new Map<string, number>([
    ["access-a", 200],
    ["access-b", 200],
  ]);
  const tokenQueue: Record<string, unknown>[] = [];
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const body = new URLSearchParams(typeof init?.body === "string" ? init.body : "");
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({ url, body, auth: headers.authorization ?? null });
    if (url === KAKAO_MEMO_URL) {
      const token = (headers.authorization ?? "").replace(/^Bearer /, "");
      return new Response("{}", { status: memoStatus.get(token) ?? 401 });
    }
    if (url === KAKAO_TOKEN_URL) {
      const j = tokenQueue.shift() ?? { error: "invalid_grant" };
      if (typeof j.access_token === "string") memoStatus.set(j.access_token, 200);
      return new Response(JSON.stringify(j), { status: typeof j.access_token === "string" ? 200 : 400 });
    }
    if (url === KAKAO_LOGOUT_URL) return new Response("{}", { status: 200 });
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  const memos = () => calls.filter((c) => c.url === KAKAO_MEMO_URL);
  const grant = (access: string, refresh: string) =>
    tokenQueue.push({ access_token: access, expires_in: 21599, refresh_token: refresh, refresh_token_expires_in: 5183999, scope: "talk_message" });
  return { fn, calls, memoStatus, tokenQueue, memos, grant };
}

type DbOf = Awaited<ReturnType<typeof setup>>["db"];

async function addRecipient(db: DbOf, label: string, access: string, refresh: string, now = FIXED_NOW): Promise<number> {
  const [r] = await db.query<{ id: number }>(
    `insert into kakao_notify_recipients (label, access_token_enc, access_expires_at, refresh_token_enc, refresh_expires_at, connected_at)
     values ($1, $2, $3, $4, $5, $6) returning id`,
    [
      label,
      sealToken(KEY, access, "kakao-notify:access"),
      new Date(now.getTime() + 3600_000),
      sealToken(KEY, refresh, "kakao-notify:refresh"),
      new Date(now.getTime() + 60 * 86400_000),
      now,
    ],
  );
  return r.id;
}

async function world() {
  const w = await setup(FIXED_NOW, { requireEstimate: true, requireCustomerConfirm: true });
  const k = fakeKakao();
  const logs: string[] = [];
  let now = FIXED_NOW;
  const notifier = new KakaoNotifier({ db: w.db, config: CFG, fetch: k.fn, now: () => now, log: (l) => logs.push(l), coalesceMs: 0 });
  w.svc.onCustomerEvent((e) => notifier.notify(e));
  return { ...w, k, logs, notifier, setClock: (d: Date) => ((now = d), w.setNow(d)) };
}
type W = Awaited<ReturnType<typeof world>>;

const stateOf = (url: string) => new URL(url).searchParams.get("state")!;
const tokenOf = (url: string) => new URL(url).searchParams.get("t")!;

/** 초대를 만들고 [카카오로 연결하기] 까지 (state·쿠키) */
async function joinFlow(w: W, label = "지인") {
  const inv = await w.notifier.createInvite(label);
  if (!inv.ok) throw new Error(inv.code);
  const start = await w.notifier.startInvite(tokenOf(inv.url));
  if (!start.ok) throw new Error(start.code);
  return { inv, start, state: stateOf(start.url) };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("예전의 한 줄(대표의 연결)은 1 번 사람으로 한 번만 옮긴다 (다시 연결하지 않아도 된다)", () => {
  async function legacyRow(db: DbOf) {
    await db.query(
      `insert into kakao_notify (id, access_token_enc, access_expires_at, refresh_token_enc, refresh_expires_at, connected_at, needs_reconnect,
         last_send_at, last_send_ok, last_send_code, moved_at)
       values (1, $1, $2, $3, $4, $5, false, $5, true, null, null)`,
      [
        sealToken(KEY, "access-a", "kakao-notify:access"),
        new Date(FIXED_NOW.getTime() + 3600_000),
        sealToken(KEY, "refresh-a", "kakao-notify:refresh"),
        new Date(FIXED_NOW.getTime() + 60 * 86400_000),
        FIXED_NOW,
      ],
    );
  }

  it("옮긴 뒤 '대표' 로 보이고, 그 토큰으로 바로 보낸다. 다시 돌려도 겹치지 않고, 끊은 뒤 다시 돌려도 살아나지 않는다", async () => {
    const w = await world();
    await legacyRow(w.db);
    await migrate(w.db);
    const s = await w.notifier.status();
    expect(s.recipients).toHaveLength(1);
    expect(s.recipients[0]).toMatchObject({ label: "대표", connected: true, needsReconnect: false, lastSendOk: true });
    expect(new Date(s.recipients[0].connectedAt!).getTime()).toBe(FIXED_NOW.getTime());
    const id = s.recipients[0].id;
    expect(await w.notifier.sendTest(id)).toEqual({ ok: true });
    expect(w.k.memos()[0].auth).toBe("Bearer access-a");

    await migrate(w.db);
    expect((await w.notifier.status()).recipients).toHaveLength(1);
    // 예전의 줄은 지우지 않는다 (되돌릴 때 예전 판이 쓴다). 옮긴 표시만
    const [old] = await w.db.query<{ refresh_token_enc: string | null; moved_at: Date | null }>("select refresh_token_enc, moved_at from kakao_notify where id = 1");
    expect(old.refresh_token_enc).not.toBeNull();
    expect(old.moved_at).not.toBeNull();

    await w.notifier.disconnect(id);
    await migrate(w.db);
    expect((await w.notifier.status()).recipients).toHaveLength(0);
  });

  it("예전 줄에 토큰이 없으면(끊긴 상태) 사람을 만들지 않는다", async () => {
    const w = await world();
    await w.db.query("insert into kakao_notify (id, needs_reconnect) values (1, false)");
    await migrate(w.db);
    expect((await w.notifier.status()).recipients).toHaveLength(0);
  });

  it("추가만: 예전의 표·칸은 그대로 (kakao_notify 의 칸이 다 있다)", async () => {
    const w = await world();
    const cols = await w.db.query<{ column_name: string }>(
      "select column_name from information_schema.columns where table_name = 'kakao_notify' order by column_name",
    );
    expect(cols.map((c) => c.column_name)).toEqual(
      expect.arrayContaining(["id", "access_token_enc", "access_expires_at", "refresh_token_enc", "refresh_expires_at", "connected_at", "needs_reconnect", "last_send_at", "last_send_ok", "last_send_code"]),
    );
  });
});

describe("여럿에게 보내기", () => {
  it("고객의 소식은 이어진 모두에게 한 통씩. 마지막 보내기는 사람마다", async () => {
    const w = await world();
    const a = await addRecipient(w.db, "대표", "access-a", "refresh-a");
    const b = await addRecipient(w.db, "지인", "access-b", "refresh-b");
    expect((await w.svc.submit(sampleForm())).ok).toBe(true);
    await w.notifier.flushAll();
    expect(w.k.memos().map((m) => m.auth).sort()).toEqual(["Bearer access-a", "Bearer access-b"]);
    const texts = w.k.memos().map((m) => JSON.parse(m.body.get("template_object")!).text);
    expect(texts[0]).toBe(texts[1]);
    const s = await w.notifier.status();
    expect(s.recipients.map((p) => [p.id, p.label, p.lastSendOk])).toEqual([
      [a, "대표", true],
      [b, "지인", true],
    ]);
    expect(w.logs).toEqual([]);
  });

  it("한 사람이 실패(동의를 거둠 → 403)해도 다른 사람에게는 보낸다. 실패한 사람만 '다시 연결', 로그는 사람 번호만", async () => {
    const w = await world();
    const a = await addRecipient(w.db, "대표", "access-a", "refresh-a");
    const b = await addRecipient(w.db, "지인", "access-b", "refresh-b");
    w.k.memoStatus.set("access-b", 403);
    expect((await w.svc.submit(sampleForm())).ok).toBe(true);
    await w.notifier.flushAll();
    expect(w.k.memos().filter((m) => m.auth === "Bearer access-a")).toHaveLength(1);
    const s = await w.notifier.status();
    expect(s.recipients.find((p) => p.id === a)).toMatchObject({ connected: true, lastSendOk: true });
    expect(s.recipients.find((p) => p.id === b)).toMatchObject({ connected: false, needsReconnect: true, lastSendOk: false, lastSendCode: "reconnect_needed" });
    expect(w.logs).toEqual([`kakao-notify: send failed kind=submitted recipient=${b} code=reconnect_needed`]);
    expect(w.logs.join()).not.toMatch(/지인|access|refresh/);
    // 다음 소식: 끊긴 사람에게는 카카오를 부르지 않고, 다른 사람에게는 그대로
    const before = w.k.memos().length;
    expect((await w.svc.submit(sampleForm())).ok).toBe(true);
    await w.notifier.flushAll();
    expect(w.k.memos().length - before).toBe(1);
  });

  it("한 사람의 토큰이 끝나(refresh 거절) 실패해도 다른 사람에게는 보낸다", async () => {
    const w = await world();
    await addRecipient(w.db, "대표", "access-a", "refresh-a");
    const b = await addRecipient(w.db, "지인", "expired-access", "refresh-b");
    const rs = await w.notifier.sendTestAll();
    expect(rs.map((r) => [r.label, r.result])).toEqual([
      ["대표", { ok: true }],
      ["지인", { ok: false, code: "reconnect_needed" }],
    ]);
    expect((await w.notifier.status()).recipients.find((p) => p.id === b)!.needsReconnect).toBe(true);
  });

  it("한 사람에게만 테스트: 그 사람만", async () => {
    const w = await world();
    await addRecipient(w.db, "대표", "access-a", "refresh-a");
    const b = await addRecipient(w.db, "지인", "access-b", "refresh-b");
    expect(await w.notifier.sendTest(b)).toEqual({ ok: true });
    expect(w.k.memos().map((m) => m.auth)).toEqual(["Bearer access-b"]);
    expect(await w.notifier.sendTest(9999)).toEqual({ ok: false, code: "not_connected" });
  });

  it("아무도 없으면 보내지 않고 로그 한 줄", async () => {
    const w = await world();
    expect((await w.svc.submit(sampleForm())).ok).toBe(true);
    await w.notifier.flushAll();
    expect(w.k.calls).toHaveLength(0);
    expect(w.logs).toEqual(["kakao-notify: send failed kind=submitted code=not_connected"]);
    expect(await w.notifier.sendTestAll()).toEqual([]);
  });

  it("한 사람을 끊으면 그 사람의 토큰만 로그아웃하고, 다른 사람은 그대로", async () => {
    const w = await world();
    const a = await addRecipient(w.db, "대표", "access-a", "refresh-a");
    const b = await addRecipient(w.db, "지인", "access-b", "refresh-b");
    expect(await w.notifier.disconnect(b)).toBe(true);
    expect(w.k.calls.map((c) => [c.url, c.auth])).toEqual([[KAKAO_LOGOUT_URL, "Bearer access-b"]]);
    expect((await w.notifier.status()).recipients.map((p) => p.id)).toEqual([a]);
    expect(await w.notifier.disconnect(b)).toBe(false);
    expect(await w.notifier.disconnect("1 or 1=1")).toBe(false);
  });
});

describe("관리 화면에서 연결 (지금의 길)", () => {
  it("새 사람: 부르는 이름으로. 다시 연결: 그 사람의 줄에 (새 사람을 만들지 않는다)", async () => {
    const w = await world();
    const r = await w.notifier.startConnect({ label: "  대표  " });
    if (!r.ok) throw new Error(r.code);
    expect(new URL(r.url).searchParams.get("redirect_uri")).toBe(CFG.redirectUri);
    w.k.grant("access-a", "refresh-a");
    const done = await w.notifier.finishConnect("admin", "code-1", stateOf(r.url));
    expect(done).toMatchObject({ ok: true });
    const id = done.ok ? done.recipientId : 0;
    expect((await w.notifier.status()).recipients).toMatchObject([{ id, label: "대표", connected: true }]);

    await w.db.query("update kakao_notify_recipients set needs_reconnect = true where id = $1", [id]);
    const again = await w.notifier.startConnect({ recipientId: id });
    if (!again.ok) throw new Error(again.code);
    w.k.grant("access-a2", "refresh-a2");
    expect(await w.notifier.finishConnect("admin", "code-2", stateOf(again.url))).toEqual({ ok: true, recipientId: id });
    const s = await w.notifier.status();
    expect(s.recipients).toHaveLength(1);
    expect(s.recipients[0]).toMatchObject({ id, connected: true });
    const [row] = await w.db.query<{ refresh_token_enc: string }>("select refresh_token_enc from kakao_notify_recipients");
    expect(openToken(KEY, row.refresh_token_enc, "kakao-notify:refresh")).toBe("refresh-a2");
  });

  it("부르는 이름: 1~20자, 한 줄. 사람은 10명까지", async () => {
    expect(normalizeLabel(" 대\n표 ")).toBe("대 표");
    expect(normalizeLabel("")).toBeNull();
    expect(normalizeLabel("   ")).toBeNull();
    expect(normalizeLabel("가".repeat(21))).toBeNull();
    expect(normalizeLabel(123)).toBeNull();
    const w = await world();
    expect(await w.notifier.startConnect({ label: "" })).toEqual({ ok: false, code: "bad_label" });
    expect(await w.notifier.startConnect({ recipientId: 77 })).toEqual({ ok: false, code: "recipient_gone" });
    for (let i = 0; i < MAX_RECIPIENTS; i++) await addRecipient(w.db, `p${i}`, `x${i}`, `y${i}`);
    expect(await w.notifier.startConnect({ label: "하나 더" })).toEqual({ ok: false, code: "too_many" });
    expect(await w.notifier.createInvite("하나 더")).toEqual({ ok: false, code: "too_many" });
  });

  it("관리의 state 는 공개 콜백에서, 초대의 state 는 관리 콜백에서 받지 않는다", async () => {
    const w = await world();
    const r = await w.notifier.startConnect({ label: "대표" });
    if (!r.ok) throw new Error(r.code);
    const s = stateOf(r.url);
    expect(await w.notifier.finishConnect("invite", "code", s, s)).toEqual({ ok: false, code: "bad_state" });
    const { state } = await joinFlow(w);
    expect(await w.notifier.finishConnect("admin", "code", state)).toEqual({ ok: false, code: "bad_state" });
    expect(w.k.calls.filter((c) => c.url === KAKAO_TOKEN_URL)).toHaveLength(0);
  });
});

describe("초대 링크", () => {
  it("만들기: 공개 주소의 /kakao-notify/join?t=<43자>. DB 에는 해시만 (원문 없음)", async () => {
    const w = await world();
    const inv = await w.notifier.createInvite("지인");
    if (!inv.ok) throw new Error(inv.code);
    const u = new URL(inv.url);
    expect(`${u.origin}${u.pathname}`).toBe("https://public.example.test/kakao-notify/join");
    const t = tokenOf(inv.url);
    expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(inv.expiresAt.getTime()).toBe(FIXED_NOW.getTime() + INVITE_TTL_MS);
    const rows = await w.db.query<Record<string, unknown>>("select * from kakao_notify_invites");
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain(t);
    expect(rows[0].token_hash).toBe(hashToken(`kakao-notify-invite:${t}`));
    expect((await w.notifier.status()).openInvites).toMatchObject([{ label: "지인" }]);
  });

  it("초대로 연결: 공개 Redirect URI 로 카카오 로그인 → 콜백에서 그 이름으로 사람이 생기고, 초대는 쓰인 것", async () => {
    const w = await world();
    await addRecipient(w.db, "대표", "access-a", "refresh-a");
    const { inv, start, state } = await joinFlow(w, "지인");
    const auth = new URL(start.url);
    expect(auth.searchParams.get("redirect_uri")).toBe(CFG.publicRedirectUri);
    expect(auth.searchParams.get("scope")).toBe("talk_message");
    expect(start.state).toBe(state);
    // 링크를 열거나 버튼을 눌러도 초대는 아직 쓰이지 않는다 (링크 미리보기 대비)
    expect(await w.notifier.checkInvite(tokenOf(inv.url))).not.toBeNull();
    w.k.grant("access-b", "refresh-b");
    const done = await w.notifier.finishConnect("invite", "code-b", state, state);
    expect(done).toMatchObject({ ok: true });
    const tokenCall = w.k.calls.find((c) => c.url === KAKAO_TOKEN_URL)!.body;
    expect(tokenCall.get("redirect_uri")).toBe(CFG.publicRedirectUri);
    const s = await w.notifier.status();
    expect(s.recipients.map((p) => p.label)).toEqual(["대표", "지인"]);
    expect(s.openInvites).toEqual([]);
    // 이제 둘 다 받는다
    expect((await w.svc.submit(sampleForm())).ok).toBe(true);
    await w.notifier.flushAll();
    expect(w.k.memos().map((m) => m.auth).sort()).toEqual(["Bearer access-a", "Bearer access-b"]);
  });

  it("한 번만: 쓴 초대는 다시 열리지 않는다. 쓰기 전에 받아 둔 다른 state 로도 두 번째 사람을 만들 수 없다 (받은 토큰은 로그아웃)", async () => {
    const w = await world();
    const { inv, state } = await joinFlow(w);
    const second = await w.notifier.startInvite(tokenOf(inv.url));
    if (!second.ok) throw new Error(second.code);
    w.k.grant("access-b", "refresh-b");
    expect(await w.notifier.finishConnect("invite", "code-1", state, state)).toMatchObject({ ok: true });
    expect(await w.notifier.checkInvite(tokenOf(inv.url))).toBeNull();
    expect(await w.notifier.startInvite(tokenOf(inv.url))).toEqual({ ok: false, code: "bad_invite" });
    const tokenCalls = w.k.calls.filter((c) => c.url === KAKAO_TOKEN_URL).length;
    expect(await w.notifier.finishConnect("invite", "code-2", second.state, second.state)).toEqual({ ok: false, code: "bad_invite" });
    // 쓰인 초대는 카카오에 토큰을 받으러 가기 전에 거른다
    expect(w.k.calls.filter((c) => c.url === KAKAO_TOKEN_URL).length).toBe(tokenCalls);
    expect((await w.notifier.status()).recipients).toHaveLength(1);
    // 같은 state 도 두 번은 안 된다
    expect(await w.notifier.finishConnect("invite", "code-1", state, state)).toEqual({ ok: false, code: "bad_state" });
  });

  it("동시에 두 콜백이 토큰을 받아도 사람은 하나 (늦은 쪽은 저장하지 않고 카카오 로그아웃)", async () => {
    const w = await world();
    const { inv, state } = await joinFlow(w);
    const second = await w.notifier.startInvite(tokenOf(inv.url));
    if (!second.ok) throw new Error(second.code);
    w.k.grant("access-b", "refresh-b");
    w.k.grant("access-c", "refresh-c");
    const rs = await Promise.all([
      w.notifier.finishConnect("invite", "code-1", state, state),
      w.notifier.finishConnect("invite", "code-2", second.state, second.state),
    ]);
    expect(rs.filter((r) => r.ok)).toHaveLength(1);
    expect((await w.notifier.status()).recipients).toHaveLength(1);
    const lost = rs.find((r) => !r.ok);
    expect(lost).toEqual({ ok: false, code: "bad_invite" });
    expect(w.k.calls.filter((c) => c.url === KAKAO_LOGOUT_URL)).toHaveLength(1);
  });

  it("기한: 24시간이 지나면 열리지 않는다. 기한 안에 시작했어도 콜백이 기한 뒤면 받지 않는다", async () => {
    const w = await world();
    const a = await w.notifier.createInvite("지인");
    if (!a.ok) throw new Error(a.code);
    w.setClock(new Date(FIXED_NOW.getTime() + INVITE_TTL_MS + 1));
    expect(await w.notifier.checkInvite(tokenOf(a.url))).toBeNull();
    expect(await w.notifier.startInvite(tokenOf(a.url))).toEqual({ ok: false, code: "bad_invite" });
    expect((await w.notifier.status()).openInvites).toEqual([]);

    w.setClock(FIXED_NOW);
    const { state } = await joinFlow(w);
    w.setClock(new Date(FIXED_NOW.getTime() + INVITE_TTL_MS + 1));
    w.k.grant("access-b", "refresh-b");
    // state 도 10분이 지났다 → 어느 쪽이든 받지 않는다
    expect((await w.notifier.finishConnect("invite", "code", state, state)).ok).toBe(false);
    expect((await w.notifier.status()).recipients).toHaveLength(0);
  });

  it("기한 직전에 시작해 state 는 살아 있어도, 초대가 끝났으면 받지 않는다", async () => {
    const w = await world();
    w.setClock(new Date(FIXED_NOW.getTime()));
    const inv = await w.notifier.createInvite("지인");
    if (!inv.ok) throw new Error(inv.code);
    w.setClock(new Date(FIXED_NOW.getTime() + INVITE_TTL_MS - 60_000));
    const start = await w.notifier.startInvite(tokenOf(inv.url));
    if (!start.ok) throw new Error(start.code);
    w.setClock(new Date(FIXED_NOW.getTime() + INVITE_TTL_MS + 60_000));
    w.k.grant("access-b", "refresh-b");
    expect(await w.notifier.finishConnect("invite", "code", start.state, start.state)).toEqual({ ok: false, code: "bad_invite" });
    expect(w.k.calls.filter((c) => c.url === KAKAO_TOKEN_URL)).toHaveLength(0);
  });

  it("쿠키(그 브라우저에서 연 증거)가 없거나 다르면 받지 않고, state 는 쓰지 않는다 (맞는 브라우저는 그 뒤에도 끝낼 수 있다)", async () => {
    const w = await world();
    const { state } = await joinFlow(w);
    expect(await w.notifier.finishConnect("invite", "code", state)).toEqual({ ok: false, code: "bad_state" });
    expect(await w.notifier.finishConnect("invite", "code", state, "B".repeat(43))).toEqual({ ok: false, code: "bad_state" });
    expect(await w.notifier.finishConnect("invite", "code", state, "short")).toEqual({ ok: false, code: "bad_state" });
    expect(w.k.calls).toHaveLength(0);
    w.k.grant("access-b", "refresh-b");
    expect(await w.notifier.finishConnect("invite", "code", state, state)).toMatchObject({ ok: true });
  });

  it("거둔 초대는 열리지 않는다. 쓴 초대는 거둘 수 없다", async () => {
    const w = await world();
    const inv = await w.notifier.createInvite("지인");
    if (!inv.ok) throw new Error(inv.code);
    const [{ id }] = await w.db.query<{ id: number }>("select id from kakao_notify_invites");
    expect(await w.notifier.revokeInvite(id)).toBe(true);
    expect(await w.notifier.checkInvite(tokenOf(inv.url))).toBeNull();
    expect(await w.notifier.revokeInvite(id)).toBe(false);
    expect(await w.notifier.revokeInvite("x")).toBe(false);
  });

  it("모양이 틀린 토큰·모르는 토큰은 DB 를 보기 전에/보고 거절", async () => {
    const w = await world();
    for (const t of [undefined, "", "<script>", "a".repeat(42), "a".repeat(44), "' or 1=1 --"]) {
      expect(await w.notifier.checkInvite(t)).toBeNull();
      expect(await w.notifier.startInvite(t)).toEqual({ ok: false, code: "bad_invite" });
    }
    expect(await w.notifier.checkInvite("A".repeat(43))).toBeNull();
  });

  it("열린 초대는 10개까지. 부르는 이름이 틀리면 만들지 않는다. 설정이 없으면 만들지 않는다", async () => {
    const w = await world();
    expect(await w.notifier.createInvite("")).toEqual({ ok: false, code: "bad_label" });
    for (let i = 0; i < 10; i++) expect((await w.notifier.createInvite(`p${i}`)).ok).toBe(true);
    expect(await w.notifier.createInvite("p10")).toEqual({ ok: false, code: "too_many_invites" });
    const off = new KakaoNotifier({ db: w.db, config: null });
    expect(await off.createInvite("x")).toEqual({ ok: false, code: "not_configured" });
    expect(await off.checkInvite("A".repeat(43))).toBeNull();
  });

  it("talk_message 동의가 없으면 사람을 만들지 않고, 받은 토큰은 로그아웃. 초대는 남는다 (다시 동의할 수 있게)", async () => {
    const w = await world();
    const { inv, state } = await joinFlow(w);
    w.k.tokenQueue.push({ access_token: "access-x", expires_in: 100, refresh_token: "r", refresh_token_expires_in: 1000, scope: "profile_nickname" });
    expect(await w.notifier.finishConnect("invite", "code", state, state)).toEqual({ ok: false, code: "scope_missing" });
    expect(w.k.calls.filter((c) => c.url === KAKAO_LOGOUT_URL).map((c) => c.auth)).toEqual(["Bearer access-x"]);
    expect((await w.notifier.status()).recipients).toHaveLength(0);
    expect(await w.notifier.checkInvite(tokenOf(inv.url))).not.toBeNull();
  });
});

describe("설정: KAKAO_NOTIFY_PUBLIC_BASE", () => {
  const base = { KAKAO_NOTIFY_REST_API_KEY: "abcdef0123456789abcdef01", KAKAO_NOTIFY_TOKEN_KEY: "ab".repeat(32) };
  it("없으면 https://cleancare.package-lab.com. https 의 origin 만 쓰고, http·모양이 틀린 값은 기본", () => {
    expect(kakaoNotifyConfigFromEnv(base)!.publicRedirectUri).toBe("https://cleancare.package-lab.com/kakao-notify/callback");
    expect(kakaoNotifyConfigFromEnv({ ...base, KAKAO_NOTIFY_PUBLIC_BASE: "https://x.example.test/a/b?c" })!.publicBase).toBe("https://x.example.test");
    expect(kakaoNotifyConfigFromEnv({ ...base, KAKAO_NOTIFY_PUBLIC_BASE: "http://x.example.test" })!.publicBase).toBe("https://cleancare.package-lab.com");
    expect(kakaoNotifyConfigFromEnv({ ...base, KAKAO_NOTIFY_PUBLIC_BASE: "nope" })!.publicBase).toBe("https://cleancare.package-lab.com");
    expect(kakaoNotifyConfigFromEnv({ ...base, KAKAO_NOTIFY_PUBLIC_BASE: "https://u:p@x.example.test" })!.publicBase).toBe("https://cleancare.package-lab.com");
    // 관리 쪽은 그대로
    expect(kakaoNotifyConfigFromEnv(base)!.redirectUri).toBe("https://cleancare-admin.package-lab.com/admin/kakao-notify/callback");
  });
});

describe("공개 입구: 초대와 콜백 두 길만 (GET), 관리 화면은 404 그대로", () => {
  it("문지기: /kakao-notify/join · /kakao-notify/callback 의 GET·HEAD 만. POST·서버 액션·그 밖의 길은 닫힘", () => {
    for (const url of ["/kakao-notify/join", "/kakao-notify/join?t=abc", "/kakao-notify/callback", "/kakao-notify/callback?code=a&state=b"]) {
      expect([url, publicPathAllowed({ method: "GET", url })]).toEqual([url, true]);
      expect([url, publicPathAllowed({ method: "HEAD", url })]).toEqual([url, true]);
      expect([url, publicPathAllowed({ method: "POST", url })]).toEqual([url, false]);
      expect([url, publicPathAllowed({ method: "POST", url, nextAction: "abc" })]).toEqual([url, false]);
      expect([url, publicPathAllowed({ method: "GET", url, nextAction: "abc" })]).toEqual([url, false]);
    }
    for (const url of ["/kakao-notify", "/kakao-notify/", "/kakao-notify/join/", "/kakao-notify/x", "/admin/kakao-notify", "/admin/kakao-notify/callback", "/admin", "/admin/login"]) {
      expect([url, publicPathAllowed({ method: "GET", url })]).toEqual([url, false]);
    }
    const cfg = { hostname: "apply.example.jp", actionIds: new Set<string>() };
    expect(publicGate({ method: "GET", url: "/kakao-notify/join?t=x", host: "apply.example.jp" }, cfg)).toBe(true);
    expect(publicGate({ method: "GET", url: "/admin/kakao-notify", host: "apply.example.jp" }, cfg)).toBe(false);
  });

  it("터널 대시보드의 경로 규칙 = app 의 문지기와 같은 답", () => {
    const re = new RegExp(KAKAO_NOTIFY_TUNNEL_PATH);
    for (const p of ["/kakao-notify/join", "/kakao-notify/callback"]) expect([p, re.test(p), isPublicPath(p)]).toEqual([p, true, true]);
    for (const p of ["/kakao-notify", "/kakao-notify/joinx", "/x/kakao-notify/join", "/admin/kakao-notify/callback", "/kakao-notify/join/x"]) {
      expect([p, re.test(p), isPublicPath(p)]).toEqual([p, false, false]);
    }
  });

  it("middleware: 공개 입구로 온 /kakao-notify/join 은 통과, /admin/kakao-notify 는 404", async () => {
    const { middleware } = await import("../middleware");
    const { NextRequest } = await import("next/server");
    const req = (path: string, method = "GET") => new NextRequest(`http://apply.example.jp${path}`, { method, headers: { "x-intake-entry": "public" } });
    expect(middleware(req("/kakao-notify/join?t=x")).headers.get("x-middleware-next")).toBe("1");
    expect(middleware(req("/kakao-notify/callback?r=connected")).headers.get("x-middleware-next")).toBe("1");
    expect(middleware(req("/kakao-notify/join", "POST")).status).toBe(404);
    expect(middleware(req("/admin/kakao-notify")).status).toBe(404);
    expect(middleware(req("/admin/kakao-notify/callback?code=a&state=b")).status).toBe(404);
    expect(middleware(req("/admin")).status).toBe(404);
  });
});

// ───── 공개 쪽 route (ctx 는 바꿔 끼운다) ─────

type Store = { w?: W };
const store = ((globalThis as typeof globalThis & { __knMulti?: Store }).__knMulti ??= {});
vi.mock("@/src/lib/server", () => ({
  ctx: async () => ({ kakaoNotify: store.w!.notifier }),
  requireAdminOrRedirect: async () => {
    throw new Error("ADMIN_ONLY");
  },
}));

describe("공개 쪽 화면 (/kakao-notify/join · /kakao-notify/callback)", () => {
  beforeEach(async () => {
    store.w = await world();
  });
  afterEach(() => {
    store.w = undefined;
  });
  const BASE = "https://public.example.test";

  it("join: 토큰이 없으면 400, 맞지 않으면 404 (내용 없이 같은 문구). 캐시·Referer·검색을 막는다", async () => {
    const { GET } = await import("../app/kakao-notify/join/route");
    const none = await GET(new Request(`${BASE}/kakao-notify/join`));
    expect(none.status).toBe(400);
    const bad = await GET(new Request(`${BASE}/kakao-notify/join?t=${"A".repeat(43)}`));
    expect(bad.status).toBe(404);
    const junk = await GET(new Request(`${BASE}/kakao-notify/join?t=%3Cscript%3E`));
    expect(junk.status).toBe(404);
    const body = await bad.text();
    expect(body).not.toContain("A".repeat(43));
    expect(body).not.toMatch(/지인|대표님이 보낸/);
    for (const r of [none, bad]) {
      expect(r.headers.get("cache-control")).toContain("no-store");
      expect(r.headers.get("referrer-policy")).toBe("no-referrer");
      expect(r.headers.get("x-robots-tag")).toContain("noindex");
      expect(r.headers.get("content-security-policy")).toContain("default-src 'none'");
    }
  });

  it("join: 맞는 토큰 → 안내와 버튼만 (초대는 쓰지 않음). 버튼(&go=1) → 쿠키에 state, 카카오 로그인으로 303", async () => {
    const { GET } = await import("../app/kakao-notify/join/route");
    const inv = await store.w!.notifier.createInvite("지인");
    if (!inv.ok) throw new Error(inv.code);
    const t = tokenOf(inv.url);
    const page = await GET(new Request(inv.url));
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain(`/kakao-notify/join?t=${t}&amp;go=1`);
    expect(html).not.toContain("지인"); // 부르는 이름은 화면에 내지 않는다
    expect(await store.w!.db.query("select state_hash from kakao_notify_oauth_states")).toEqual([]);

    const go = await GET(new Request(`${inv.url}&go=1`));
    expect(go.status).toBe(303);
    const loc = new URL(go.headers.get("location")!);
    expect(loc.searchParams.get("redirect_uri")).toBe(CFG.publicRedirectUri);
    const cookie = go.headers.get("set-cookie")!;
    expect(cookie).toContain(`${JOIN_STATE_COOKIE}=${loc.searchParams.get("state")};`);
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/Secure/);
    expect(cookie).toMatch(/SameSite=Lax/);
    expect(cookie).toMatch(/Path=\/kakao-notify;/);
    expect(go.headers.get("referrer-policy")).toBe("no-referrer");
    expect(await store.w!.notifier.checkInvite(t)).not.toBeNull();
  });

  it("callback: 쿠키와 state 가 맞으면 연결하고 결과 화면(?r=connected)으로. code 는 주소에 남기지 않는다. 쿠키는 지운다", async () => {
    const join = (await import("../app/kakao-notify/join/route")).GET;
    const { GET } = await import("../app/kakao-notify/callback/route");
    const inv = await store.w!.notifier.createInvite("지인");
    if (!inv.ok) throw new Error(inv.code);
    const go = await join(new Request(`${inv.url}&go=1`));
    const state = new URL(go.headers.get("location")!).searchParams.get("state")!;
    store.w!.k.grant("access-b", "refresh-b");
    const res = await GET(
      new Request(`${BASE}/kakao-notify/callback?code=abc&state=${state}`, { headers: { cookie: `other=1; ${JOIN_STATE_COOKIE}=${state}` } }),
    );
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/kakao-notify/callback?r=connected");
    expect(res.headers.get("set-cookie")).toContain(`${JOIN_STATE_COOKIE}=;`);
    expect((await store.w!.notifier.status()).recipients.map((p) => p.label)).toEqual(["지인"]);
    const page = await GET(new Request(`${BASE}/kakao-notify/callback?r=connected`));
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("연결했습니다");
  });

  it("callback: 쿠키가 없으면 bad_state. 거절(error)은 denied. 아무것도 없으면 400. 모르는 결과 코드는 일반 문구", async () => {
    const { GET } = await import("../app/kakao-notify/callback/route");
    const { state } = await joinFlow(store.w!);
    const noCookie = await GET(new Request(`${BASE}/kakao-notify/callback?code=abc&state=${state}`));
    expect(noCookie.headers.get("location")).toBe("/kakao-notify/callback?r=bad_state");
    const denied = await GET(new Request(`${BASE}/kakao-notify/callback?error=access_denied&state=${state}`));
    expect(denied.headers.get("location")).toBe("/kakao-notify/callback?r=denied");
    expect((await GET(new Request(`${BASE}/kakao-notify/callback`))).status).toBe(400);
    for (const r of ["constructor", "__proto__", "<script>"]) {
      const p = await GET(new Request(`${BASE}/kakao-notify/callback?r=${encodeURIComponent(r)}`));
      expect(p.status).toBe(200);
      const html = await p.text();
      expect(html).toContain("연결하지 못했습니다");
      expect(html).not.toContain("<script>");
    }
    expect((await store.w!.notifier.status()).recipients).toHaveLength(0);
  });
});
