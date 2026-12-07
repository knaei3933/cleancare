import { afterEach, describe, expect, it, vi } from "vitest";
import { approveInput, FIXED_NOW, sampleForm, setup } from "./helpers";
import { loadTerms } from "../src/lib/confirm-terms";
import type { CustomerEvent } from "../src/lib/customer-events";
import {
  formatNotice,
  KAKAO_AUTH_URL,
  KAKAO_LOGOUT_URL,
  KAKAO_MEMO_URL,
  KAKAO_TOKEN_URL,
  KakaoNotifier,
  kakaoNotifyConfigFromEnv,
  openToken,
  sealToken,
  type KakaoNotifyConfig,
} from "../src/lib/kakao-notify";
import { publicPathAllowed } from "../src/lib/public-entry.mjs";
import { issueLinkCode, kakaoUserHash, redeemLinkCode } from "../src/lib/kakao-link";
import { handleKakaoSkill, resetBotFirstSeen } from "../src/lib/ai/kakao";
import { RateLimiter } from "../src/lib/ai/rate-limit";

/**
 * feat/kakao-notify: 고객의 동작 → 대표의 카카오톡 "나와의 채팅".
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
const LINES = [{ label: "기본 가전렌탈 (비제휴, 1년)", amount: 45000 }];

type Call = { url: string; body: URLSearchParams; auth: string | null };

/** 가짜 카카오. memo 는 Bearer 가 valid 목록에 있으면 200, 아니면 401 */
function fakeKakao() {
  const calls: Call[] = [];
  const state = {
    validAccess: new Set<string>(["access-1"]),
    memoStatus: 200,
    tokenStatus: 200,
    tokenJson: { access_token: "access-2", expires_in: 21599 } as Record<string, unknown>,
    throwMemo: false,
  };
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const body = new URLSearchParams(typeof init?.body === "string" ? init.body : "");
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({ url, body, auth: headers.authorization ?? null });
    if (url === KAKAO_MEMO_URL) {
      if (state.throwMemo) throw new Error("network down");
      const token = (headers.authorization ?? "").replace(/^Bearer /, "");
      return new Response("{}", { status: state.validAccess.has(token) ? state.memoStatus : 401 });
    }
    if (url === KAKAO_TOKEN_URL) {
      if (state.tokenStatus === 200 && typeof state.tokenJson.access_token === "string") state.validAccess.add(state.tokenJson.access_token);
      return new Response(JSON.stringify(state.tokenJson), { status: state.tokenStatus });
    }
    if (url === KAKAO_LOGOUT_URL) return new Response("{}", { status: 200 });
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  const memos = () => calls.filter((c) => c.url === KAKAO_MEMO_URL);
  const memoText = (i: number) => JSON.parse(memos()[i].body.get("template_object")!) as { text: string; link: { web_url: string }; button_title: string };
  return { fn, calls, state, memos, memoText };
}

/** 연결된 상태로 (access-1 은 1시간, refresh 는 60일) */
async function connect(
  db: Awaited<ReturnType<typeof setup>>["db"],
  now: Date,
  over: { accessExp?: Date; refreshExp?: Date; label?: string; access?: string; refresh?: string } = {},
): Promise<number> {
  const [r] = await db.query<{ id: number }>(
    `insert into kakao_notify_recipients (label, access_token_enc, access_expires_at, refresh_token_enc, refresh_expires_at, connected_at, needs_reconnect)
     values ($1, $2, $3, $4, $5, $6, false) returning id`,
    [
      over.label ?? "대표",
      sealToken(KEY, over.access ?? "access-1", "kakao-notify:access"),
      over.accessExp ?? new Date(now.getTime() + 3600_000),
      sealToken(KEY, over.refresh ?? "refresh-1", "kakao-notify:refresh"),
      over.refreshExp ?? new Date(now.getTime() + 60 * 86400_000),
      now,
    ],
  );
  return r.id;
}

/** 관리 화면의 연결 주소. 기본은 1 번 사람의 다시 연결 */
async function startUrl(n: KakaoNotifier, opts: { label?: string; recipientId?: number } = { recipientId: 1 }): Promise<string> {
  const r = await n.startConnect(opts);
  if (!r.ok) throw new Error(r.code);
  return r.url;
}

/** 한 사람(1 번)일 때의 상태 (없으면 끊긴 것) */
async function st(n: KakaoNotifier) {
  const s = await n.status();
  const p = s.recipients[0];
  return p ? { configured: s.configured, ...p } : { configured: s.configured, connected: false, needsReconnect: false, lastSendAt: null as Date | null };
}

async function world(opts: { coalesceMs?: number; connected?: boolean } = {}) {
  const w = await setup(FIXED_NOW, { requireEstimate: true, requireCustomerConfirm: true });
  const k = fakeKakao();
  const logs: string[] = [];
  let now = FIXED_NOW;
  const notifier = new KakaoNotifier({ db: w.db, config: CFG, fetch: k.fn, now: () => now, log: (l) => logs.push(l), coalesceMs: opts.coalesceMs ?? 0 });
  const events: CustomerEvent[] = [];
  w.svc.onCustomerEvent((e) => {
    events.push(e);
    notifier.notify(e);
  });
  if (opts.connected !== false) await connect(w.db, now);
  return { ...w, k, logs, notifier, events, setClock: (d: Date) => ((now = d), w.setNow(d)) };
}
type W = Awaited<ReturnType<typeof world>>;

async function submitted(w: W) {
  const r = await w.svc.submit(sampleForm({ phone: "090-0000-0000" }));
  if (!r.ok) throw new Error(r.message);
  return r;
}
const viewOf = async (w: W, id: string) => (await w.svc.getForAdmin(id))!;

afterEach(() => {
  vi.useRealTimers();
});

describe("알리는 곳: 고객의 동작만", () => {
  it("새 신청 → 한 통. 문구에 접수번호·이름, 버튼은 관리 화면의 그 신청", async () => {
    const w = await world();
    const r = await submitted(w);
    await w.notifier.flushAll();
    expect(w.events.map((e) => e.kind)).toEqual(["submitted"]);
    expect(w.k.memos()).toHaveLength(1);
    const m = w.k.memoText(0);
    expect(m.text).toBe(`[클린케어] 새 신청 · 접수번호 ${r.refNo} · 테스트 홍길동님`);
    expect(m.link.web_url).toBe(`https://admin.example.test/admin/${r.id}`);
    expect(m.button_title).toBe("관리 화면에서 보기");
    expect(w.k.memos()[0].auth).toBe("Bearer access-1");
  });

  it("/my 의 변경 → 바뀐 칸의 이름만 (주소·전화의 값은 보내지 않는다)", async () => {
    const w = await world();
    const r = await submitted(w);
    const v = await viewOf(w, r.id);
    const res = await w.svc.updateByCustomer(r.token, sampleForm({ addressJa: "東京都架空区別町9-9-9", phone: "080-1111-2222", moveInDate: "2026-12-04" }), v.version);
    expect(res.ok).toBe(true);
    await w.notifier.flushAll();
    expect(w.events.map((e) => e.kind)).toEqual(["submitted", "changed"]);
    const text = w.k.memoText(1).text;
    expect(text).toMatch(/^\[클린케어\] 신청 변경 · 접수번호 CC[A-Z0-9]{6} · 테스트 홍길동님 · 변경: /);
    expect(text).toContain("주소");
    expect(text).toContain("전화번호");
    expect(text).toContain("입주일");
    expect(text).not.toContain("別町");
    expect(text).not.toContain("080");
    expect(text).not.toContain("2026-12-04");
  });

  it("바뀐 것이 없으면 보내지 않는다", async () => {
    const w = await world();
    const r = await submitted(w);
    const v = await viewOf(w, r.id);
    await w.svc.updateByCustomer(r.token, sampleForm({ phone: "090-0000-0000" }), v.version);
    await w.notifier.flushAll();
    expect(w.events.map((e) => e.kind)).toEqual(["submitted"]);
  });

  it("현관 비밀번호를 바꿔도 칸 이름만", async () => {
    const w = await world();
    const r = await submitted(w);
    await w.svc.updateByCustomer(r.token, sampleForm({ phone: "090-0000-0000", doorCode: "4821" }), (await viewOf(w, r.id)).version);
    await w.notifier.flushAll();
    const text = w.k.memoText(1).text;
    expect(text).toContain("현관 비밀번호");
    expect(text).not.toContain("4821");
  });

  it("취소 (승인 전) / 취소 요청·철회 (승인 후)", async () => {
    const w = await world();
    const a = await submitted(w);
    expect(await w.svc.cancelByCustomer(a.token)).toEqual({ ok: true });
    const b = await submitted(w);
    await w.svc.saveEstimate(b.id, 0, { tier: "non_affiliate", lines: LINES });
    await w.svc.agreeEstimate(b.token, 1);
    await w.svc.approve(b.id, approveInput({ expectedVersion: (await viewOf(w, b.id)).version }));
    const t = await loadTerms(w.db);
    expect(await w.svc.confirmByCustomer(b.token, { seq: (await viewOf(w, b.id)).proposal!.seq, termsVersion: t.version, agreed: true })).toEqual({ ok: true });
    expect(await w.svc.cancelByCustomer(b.token)).toEqual({ ok: true });
    // 두 번 눌러도 소식은 한 번 (이미 요청 중)
    expect(await w.svc.cancelByCustomer(b.token)).toEqual({ ok: true });
    expect(await w.svc.withdrawCancelRequest(b.token)).toEqual({ ok: true });
    await w.notifier.flushAll();
    expect(w.events.map((e) => e.kind)).toEqual([
      "submitted",
      "cancelled",
      "submitted",
      "estimate_agreed",
      "date_confirmed",
      "cancel_requested",
      "cancel_withdrawn",
    ]);
    const texts = w.k.memos().map((_, i) => w.k.memoText(i).text);
    expect(texts.some((t) => t.startsWith("[클린케어] 신청 취소 ·"))).toBe(true);
    expect(texts.some((t) => t.startsWith("[클린케어] 취소 요청 ·"))).toBe(true);
    expect(texts.some((t) => t.startsWith("[클린케어] 취소 요청 철회 ·"))).toBe(true);
    expect(texts.some((t) => t.startsWith("[클린케어] 배송일 확정 ·"))).toBe(true);
  });

  it("견적 동의: web·보기 링크·카카오 버튼 모두 (같은 견적에 두 번째 동의는 보내지 않는다)", async () => {
    const w = await world();
    const a = await submitted(w);
    await w.svc.saveEstimate(a.id, 0, { tier: "non_affiliate", lines: LINES });
    expect(await w.svc.agreeEstimate(a.token, 1)).toEqual({ ok: true });
    const b = await submitted(w);
    await w.svc.saveEstimate(b.id, 0, { tier: "non_affiliate", lines: LINES });
    expect((await w.svc.agreeEstimateById(b.id, 1, "link")).ok).toBe(true);
    const c = await submitted(w);
    await w.svc.saveEstimate(c.id, 0, { tier: "non_affiliate", lines: LINES });
    expect(await w.svc.agreeEstimateById(c.id, 1, "kakao")).toMatchObject({ ok: true, already: false });
    expect(await w.svc.agreeEstimateById(c.id, 1, "kakao")).toMatchObject({ ok: true, already: true });
    await w.notifier.flushAll();
    const agreed = w.events.filter((e) => e.kind === "estimate_agreed");
    expect(agreed.map((e) => e.via)).toEqual(["web", "link", "kakao"]);
    const texts = w.k.memos().map((_, i) => w.k.memoText(i).text).filter((t) => t.includes("견적 동의"));
    expect(texts).toHaveLength(3);
    expect(texts[2]).toContain("견적 동의 (카카오톡)");
  });

  it("문의: 본문은 앞 60자까지, 줄바꿈은 한 줄로", async () => {
    const w = await world();
    const r = await submitted(w);
    await w.svc.saveEstimate(r.id, 0, { tier: "non_affiliate", lines: LINES });
    const long = `첫 줄입니다\n${"가".repeat(100)}`;
    expect(await w.svc.inquireEstimate(r.token, long)).toEqual({ ok: true });
    await w.notifier.flushAll();
    const text = w.k.memoText(1).text;
    expect(text).toContain('견적 문의');
    const quoted = /"(.*)"$/.exec(text)![1];
    expect(Array.from(quoted)).toHaveLength(60);
    expect(quoted.startsWith("첫 줄입니다 가")).toBe(true);
    expect(quoted.endsWith("…")).toBe(true);
  });

  it("배송일 거절 (다른 날 요청) → 한 통. 고객의 글은 넣지 않는다", async () => {
    const w = await world();
    const r = await submitted(w);
    await w.svc.saveEstimate(r.id, 0, { tier: "non_affiliate", lines: LINES });
    await w.svc.agreeEstimate(r.token, 1);
    await w.svc.approve(r.id, approveInput({ expectedVersion: (await viewOf(w, r.id)).version }));
    expect(await w.svc.declineByCustomer(r.token, (await viewOf(w, r.id)).proposal!.seq, "가상: 9일이 좋아요")).toEqual({ ok: true });
    await w.notifier.flushAll();
    expect(w.events.at(-1)!.kind).toBe("date_declined");
    const last = w.k.memoText(w.k.memos().length - 1).text;
    expect(last).toContain("배송일 거절");
    expect(last).not.toContain("9일이");
  });

  it("대표의 동작(견적 저장·승인·메모·거절)은 보내지 않는다", async () => {
    const w = await world();
    const r = await submitted(w);
    await w.notifier.flushAll();
    const before = w.k.memos().length;
    await w.svc.saveEstimate(r.id, 0, { tier: "non_affiliate", lines: LINES });
    await w.svc.updateAdminNote(r.id, "", "가상 메모");
    await w.svc.agreeEstimate(r.token, 1);
    await w.notifier.flushAll();
    const afterAgree = w.k.memos().length;
    await w.svc.approve(r.id, approveInput({ expectedVersion: (await viewOf(w, r.id)).version }));
    await w.svc.reject(r.id, (await viewOf(w, r.id)).version, "가상 거절");
    await w.notifier.flushAll();
    expect(afterAgree - before).toBe(1); // 고객의 동의 한 통만
    expect(w.k.memos().length).toBe(afterAgree);
    expect(w.events.map((e) => e.kind)).toEqual(["submitted", "estimate_agreed"]);
  });
});

describe("묶기: 같은 신청의 같은 종류가 1분 안에 이어지면 한 통", () => {
  it("변경 세 번 → 한 통, 바뀐 칸은 모두, ×3", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const w = await world({ coalesceMs: 60_000 });
    const r = await submitted(w);
    for (const over of [{ addressJa: "東京都架空区別町1-1-1" }, { roomNumber: "202" }, { phone: "080-0000-1111" }]) {
      const res = await w.svc.updateByCustomer(r.token, sampleForm({ phone: "090-0000-0000", ...over }), (await viewOf(w, r.id)).version);
      expect(res.ok).toBe(true);
    }
    expect(w.k.memos()).toHaveLength(0); // 아직 기다리는 중
    await vi.advanceTimersByTimeAsync(60_000);
    await w.notifier.flushAll();
    expect(w.k.memos()).toHaveLength(2); // 새 신청 1 + 변경 1
    const text = w.k.memoText(1).text;
    expect(text).toContain("신청 변경 ×3");
    expect(text).toContain("주소");
    expect(text).toContain("호실");
    expect(text).toContain("전화번호");
  });

  it("다른 신청·다른 종류는 따로", async () => {
    const w = await world({ coalesceMs: 60_000 });
    const a = await submitted(w);
    const b = await submitted(w);
    await w.svc.cancelByCustomer(a.token);
    await w.notifier.flushAll();
    expect(w.k.memos()).toHaveLength(3);
    void b;
  });

  it("1분이 지난 뒤의 같은 종류는 새 한 통", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const w = await world({ coalesceMs: 60_000 });
    const r = await submitted(w);
    await w.svc.updateByCustomer(r.token, sampleForm({ phone: "090-0000-0000", roomNumber: "202" }), (await viewOf(w, r.id)).version);
    await vi.advanceTimersByTimeAsync(60_000);
    await w.svc.updateByCustomer(r.token, sampleForm({ phone: "090-0000-0000", roomNumber: "303" }), (await viewOf(w, r.id)).version);
    await vi.advanceTimersByTimeAsync(60_000);
    await w.notifier.flushAll();
    expect(w.k.memos().map((_, i) => w.k.memoText(i).text).filter((t) => t.includes("신청 변경"))).toHaveLength(2);
  });
});

describe("보내기에 실패해도 고객의 동작은 그대로", () => {
  it("카카오에 닿지 않음 → 신청은 받고, 로그는 한 줄 (토큰·이름 없이), 상태에 실패", async () => {
    const w = await world();
    w.k.state.throwMemo = true;
    const r = await w.svc.submit(sampleForm());
    expect(r.ok).toBe(true);
    await w.notifier.flushAll();
    expect(w.logs).toEqual(["kakao-notify: send failed kind=submitted recipient=1 code=network"]);
    expect(w.logs.join()).not.toMatch(/access-1|홍길동|refresh/);
    const s = await st(w.notifier);
    expect(s).toMatchObject({ connected: true, lastSendOk: false, lastSendCode: "network" });
    expect(s.lastSendAt).toEqual(FIXED_NOW);
  });

  it("연결하지 않았으면 보내지 않고 고객의 동작은 그대로", async () => {
    const w = await world({ connected: false });
    expect((await w.svc.submit(sampleForm())).ok).toBe(true);
    await w.notifier.flushAll();
    expect(w.k.calls).toHaveLength(0);
    expect(w.logs).toEqual(["kakao-notify: send failed kind=submitted code=not_connected"]);
  });

  it("알림 쪽이 던져도 (DB 오류 등) 고객의 동작은 그대로", async () => {
    const w = await world();
    w.svc.onCustomerEvent(() => {
      throw new Error("boom");
    });
    expect((await w.svc.submit(sampleForm())).ok).toBe(true);
  });

  it("설정이 없으면(KAKAO_NOTIFY_REST_API_KEY 없음) 아무것도 하지 않는다", async () => {
    const w = await setup();
    const k = fakeKakao();
    const n = new KakaoNotifier({ db: w.db, config: null, fetch: k.fn, coalesceMs: 0 });
    w.svc.onCustomerEvent((e) => n.notify(e));
    expect((await w.svc.submit(sampleForm())).ok).toBe(true);
    await n.flushAll();
    expect(k.calls).toHaveLength(0);
    expect(await n.sendTest(1)).toEqual({ ok: false, code: "not_configured" });
    expect((await n.status()).configured).toBe(false);
  });
});

describe("토큰: access 가 끝나면 refresh 로", () => {
  it("access 가 끝났으면 refresh 로 새 access 를 받아 보내고, 새 access 는 암호화해 둔다", async () => {
    const w = await world({ connected: false });
    await connect(w.db, FIXED_NOW, { accessExp: new Date(FIXED_NOW.getTime() - 1000) });
    expect(await w.notifier.sendTest(1)).toEqual({ ok: true });
    expect(w.k.calls.map((c) => c.url)).toEqual([KAKAO_TOKEN_URL, KAKAO_MEMO_URL]);
    const tokenCall = w.k.calls[0].body;
    expect(tokenCall.get("grant_type")).toBe("refresh_token");
    expect(tokenCall.get("refresh_token")).toBe("refresh-1");
    expect(tokenCall.get("client_id")).toBe(CFG.restApiKey);
    expect(w.k.calls[1].auth).toBe("Bearer access-2");
    const [row] = await w.db.query<{ access_token_enc: string; refresh_token_enc: string }>("select access_token_enc, refresh_token_enc from kakao_notify_recipients");
    expect(row.access_token_enc).not.toContain("access-2");
    expect(openToken(KEY, row.access_token_enc, "kakao-notify:access")).toBe("access-2");
    expect(openToken(KEY, row.refresh_token_enc, "kakao-notify:refresh")).toBe("refresh-1"); // 새 refresh 를 주지 않으면 그대로
    // 두 번째는 refresh 없이
    expect(await w.notifier.sendTest(1)).toEqual({ ok: true });
    expect(w.k.calls.filter((c) => c.url === KAKAO_TOKEN_URL)).toHaveLength(1);
  });

  it("카카오가 401 을 주면 한 번 refresh 하고 다시 보낸다", async () => {
    const w = await world();
    w.k.state.validAccess.delete("access-1");
    expect(await w.notifier.sendTest(1)).toEqual({ ok: true });
    expect(w.k.calls.map((c) => c.url)).toEqual([KAKAO_MEMO_URL, KAKAO_TOKEN_URL, KAKAO_MEMO_URL]);
  });

  it("refresh 의 남은 기간이 1개월 미만이라 카카오가 새 refresh 를 주면 그것을 저장한다", async () => {
    const w = await world({ connected: false });
    await connect(w.db, FIXED_NOW, { accessExp: new Date(FIXED_NOW.getTime() - 1000), refreshExp: new Date(FIXED_NOW.getTime() + 20 * 86400_000) });
    w.k.state.tokenJson = { access_token: "access-3", expires_in: 21599, refresh_token: "refresh-2", refresh_token_expires_in: 5183999 };
    expect(await w.notifier.sendTest(1)).toEqual({ ok: true });
    const [row] = await w.db.query<{ refresh_token_enc: string; refresh_expires_at: Date }>("select refresh_token_enc, refresh_expires_at from kakao_notify_recipients");
    expect(openToken(KEY, row.refresh_token_enc, "kakao-notify:refresh")).toBe("refresh-2");
    expect(new Date(row.refresh_expires_at).getTime()).toBe(FIXED_NOW.getTime() + 5183999 * 1000);
  });

  it("refresh 가 거절되면(400) '다시 연결' 표시, 그 뒤에는 카카오를 부르지 않는다", async () => {
    const w = await world({ connected: false });
    await connect(w.db, FIXED_NOW, { accessExp: new Date(FIXED_NOW.getTime() - 1000) });
    w.k.state.tokenStatus = 400;
    w.k.state.tokenJson = { error: "invalid_grant", error_code: "KOE322" };
    expect(await w.notifier.sendTest(1)).toEqual({ ok: false, code: "reconnect_needed" });
    const s = await st(w.notifier);
    expect(s).toMatchObject({ connected: false, needsReconnect: true, lastSendOk: false, lastSendCode: "reconnect_needed" });
    const n = w.k.calls.length;
    expect(await w.notifier.sendTest(1)).toEqual({ ok: false, code: "reconnect_needed" });
    expect(w.k.calls.length).toBe(n);
  });

  it("refresh 의 기한이 지났으면 카카오를 부르지 않고 '다시 연결'", async () => {
    const w = await world({ connected: false });
    await connect(w.db, FIXED_NOW, { accessExp: new Date(FIXED_NOW.getTime() - 1000), refreshExp: new Date(FIXED_NOW.getTime() - 1) });
    expect(await w.notifier.sendTest(1)).toEqual({ ok: false, code: "reconnect_needed" });
    expect(w.k.calls).toHaveLength(0);
    expect((await st(w.notifier)).needsReconnect).toBe(true);
  });

  it("refresh 가 5xx·네트워크면 다시 연결 표시는 하지 않는다 (다음에 다시)", async () => {
    const w = await world({ connected: false });
    await connect(w.db, FIXED_NOW, { accessExp: new Date(FIXED_NOW.getTime() - 1000) });
    w.k.state.tokenStatus = 503;
    expect(await w.notifier.sendTest(1)).toEqual({ ok: false, code: "refresh_http_503" });
    expect((await st(w.notifier))).toMatchObject({ connected: true, needsReconnect: false });
  });

  it("동시에 여러 통이 나가도 refresh 는 한 번", async () => {
    const w = await world({ connected: false });
    await connect(w.db, FIXED_NOW, { accessExp: new Date(FIXED_NOW.getTime() - 1000) });
    await Promise.all([w.notifier.sendTest(1), w.notifier.sendTest(1), w.notifier.sendTest(1)]);
    expect(w.k.calls.filter((c) => c.url === KAKAO_TOKEN_URL)).toHaveLength(1);
    expect(w.k.memos()).toHaveLength(3);
  });
});

describe("연결 (OAuth): state 확인, 암호화 저장, 끊기", () => {
  it("연결 주소: talk_message·Redirect URI·state. 콜백에서 state 를 한 번만 받아 토큰을 암호화해 둔다", async () => {
    const w = await world({ connected: false });
    const url = new URL(await startUrl(w.notifier, { label: "대표" }));
    expect(`${url.origin}${url.pathname}`).toBe(KAKAO_AUTH_URL);
    expect(url.searchParams.get("scope")).toBe("talk_message");
    expect(url.searchParams.get("redirect_uri")).toBe(CFG.redirectUri);
    expect(url.searchParams.get("response_type")).toBe("code");
    const state = url.searchParams.get("state")!;
    expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const [saved] = await w.db.query<{ state_hash: string }>("select state_hash from kakao_notify_oauth_states");
    expect(saved.state_hash).not.toContain(state);

    w.k.state.tokenJson = { access_token: "access-9", expires_in: 21599, refresh_token: "refresh-9", refresh_token_expires_in: 5183999, scope: "talk_message profile_nickname" };
    expect(await w.notifier.finishConnect("admin", "code-abc", state)).toMatchObject({ ok: true });
    const call = w.k.calls.find((c) => c.url === KAKAO_TOKEN_URL)!.body;
    expect(call.get("grant_type")).toBe("authorization_code");
    expect(call.get("redirect_uri")).toBe(CFG.redirectUri);
    expect(call.get("code")).toBe("code-abc");
    const [row] = await w.db.query<{ access_token_enc: string; refresh_token_enc: string }>("select access_token_enc, refresh_token_enc from kakao_notify_recipients");
    expect(row.access_token_enc).not.toContain("access-9");
    expect(row.refresh_token_enc).not.toContain("refresh-9");
    expect(await st(w.notifier)).toMatchObject({ configured: true, connected: true, needsReconnect: false });
    // 같은 state 는 두 번 쓰지 못한다
    expect(await w.notifier.finishConnect("admin", "code-abc", state)).toEqual({ ok: false, code: "bad_state" });
  });

  it("모르는 state·기한이 지난 state·talk_message 동의가 없는 토큰은 받지 않는다", async () => {
    const w = await world({ connected: false });
    expect(await w.notifier.finishConnect("admin", "code", "A".repeat(43))).toEqual({ ok: false, code: "bad_state" });
    expect(await w.notifier.finishConnect("admin", "code", "<script>")).toEqual({ ok: false, code: "bad_state" });
    const old = new URL(await startUrl(w.notifier, { label: "대표" })).searchParams.get("state")!;
    w.setClock(new Date(FIXED_NOW.getTime() + 11 * 60_000));
    expect(await w.notifier.finishConnect("admin", "code", old)).toEqual({ ok: false, code: "bad_state" });
    const s = new URL(await startUrl(w.notifier, { label: "대표" })).searchParams.get("state")!;
    w.k.state.tokenJson = { access_token: "a", expires_in: 100, refresh_token: "r", refresh_token_expires_in: 1000, scope: "profile_nickname" };
    expect(await w.notifier.finishConnect("admin", "code", s)).toEqual({ ok: false, code: "scope_missing" });
    expect((await st(w.notifier)).connected).toBe(false);
  });

  it("다시 연결하면 '다시 연결' 표시가 풀린다", async () => {
    const w = await world({ connected: false });
    await connect(w.db, FIXED_NOW, { refreshExp: new Date(FIXED_NOW.getTime() - 1) });
    expect((await st(w.notifier)).needsReconnect).toBe(true);
    const s = new URL(await startUrl(w.notifier)).searchParams.get("state")!;
    w.k.state.tokenJson = { access_token: "a2", expires_in: 100, refresh_token: "r2", refresh_token_expires_in: 1000, scope: "talk_message" };
    expect(await w.notifier.finishConnect("admin", "code", s)).toMatchObject({ ok: true });
    expect(await st(w.notifier)).toMatchObject({ connected: true, needsReconnect: false });
  });

  it("연결 끊기: 카카오 로그아웃을 부르고 그 사람의 줄(토큰)을 지운다", async () => {
    const w = await world();
    expect(await w.notifier.disconnect(1)).toBe(true);
    expect(w.k.calls.map((c) => c.url)).toEqual([KAKAO_LOGOUT_URL]);
    expect(w.k.calls[0].auth).toBe("Bearer access-1");
    expect(await w.db.query("select id from kakao_notify_recipients")).toEqual([]);
    expect(await st(w.notifier)).toMatchObject({ connected: false, needsReconnect: false });
    expect(await w.notifier.sendTest(1)).toEqual({ ok: false, code: "not_connected" });
  });

  it("콜백은 관리 쪽에만: 공개 입구는 /admin/kakao-notify/… 를 열지 않는다", () => {
    expect(publicPathAllowed({ method: "GET", url: "/admin/kakao-notify/callback" })).toBe(false);
    expect(publicPathAllowed({ method: "GET", url: "/admin/kakao-notify" })).toBe(false);
  });
});

describe("문구·암호화·설정", () => {
  it("문구는 200자 이내", () => {
    const e: CustomerEvent = { kind: "inquiry", applicationId: "x", refNo: "CCABCDEF", name: "가".repeat(100), text: "나".repeat(500) };
    const t = formatNotice({ event: e, count: 1, fields: new Set() });
    expect(Array.from(t).length).toBeLessThanOrEqual(200);
    expect(t).toContain(`${"가".repeat(19)}…님`);
  });

  it("access 로 봉한 것은 refresh 로 열리지 않는다·키가 다르면 열리지 않는다", () => {
    const s = sealToken(KEY, "secret", "kakao-notify:access");
    expect(openToken(KEY, s, "kakao-notify:access")).toBe("secret");
    expect(openToken(KEY, s, "kakao-notify:refresh")).toBeNull();
    expect(openToken(Buffer.alloc(32, 1), s, "kakao-notify:access")).toBeNull();
    expect(openToken(KEY, "garbage", "kakao-notify:access")).toBeNull();
  });

  it("env: REST 키가 없으면 끔, 있으면 32바이트 키가 필요. 관리 주소는 https 의 KAKAO_NOTIFY_ADMIN_BASE", () => {
    expect(kakaoNotifyConfigFromEnv({})).toBeNull();
    expect(() => kakaoNotifyConfigFromEnv({ KAKAO_NOTIFY_REST_API_KEY: "abcdef0123456789abcdef01" })).toThrow(/KAKAO_NOTIFY_TOKEN_KEY/);
    expect(() => kakaoNotifyConfigFromEnv({ KAKAO_NOTIFY_REST_API_KEY: "abcdef0123456789abcdef01", KAKAO_NOTIFY_TOKEN_KEY: "short" })).toThrow(/KAKAO_NOTIFY_TOKEN_KEY/);
    const c = kakaoNotifyConfigFromEnv({
      KAKAO_NOTIFY_REST_API_KEY: "abcdef0123456789abcdef01",
      KAKAO_NOTIFY_TOKEN_KEY: Buffer.alloc(32, 3).toString("base64"),
      KAKAO_NOTIFY_ADMIN_BASE: "https://admin.example.test/some/path",
    })!;
    expect(c.adminBase).toBe("https://admin.example.test");
    expect(c.redirectUri).toBe("https://admin.example.test/admin/kakao-notify/callback");
    expect(c.clientSecret).toBeNull();
    const d = kakaoNotifyConfigFromEnv({
      KAKAO_NOTIFY_REST_API_KEY: "abcdef0123456789abcdef01",
      KAKAO_NOTIFY_TOKEN_KEY: "ab".repeat(32),
      KAKAO_NOTIFY_ADMIN_BASE: "http://10.10.10.3:3330",
    })!;
    expect(d.adminBase).toBe("https://cleancare-admin.package-lab.com");
    const e = kakaoNotifyConfigFromEnv({
      KAKAO_NOTIFY_REST_API_KEY: "abcdef0123456789abcdef01",
      KAKAO_NOTIFY_TOKEN_KEY: "ab".repeat(32),
      KAKAO_NOTIFY_ADMIN_BASE: "not a url",
    })!;
    expect(e.adminBase).toBe("https://cleancare-admin.package-lab.com");
  });

  it("env: APP_BASE_URL 이 공개 쪽 https 주소여도 Redirect URI 는 cleancare-admin (공개 쪽 /admin 은 404)", () => {
    const c = kakaoNotifyConfigFromEnv({
      KAKAO_NOTIFY_REST_API_KEY: "abcdef0123456789abcdef01",
      KAKAO_NOTIFY_TOKEN_KEY: "ab".repeat(32),
      APP_BASE_URL: "https://cleancare.package-lab.com",
    })!;
    expect(c.adminBase).toBe("https://cleancare-admin.package-lab.com");
    expect(c.redirectUri).toBe("https://cleancare-admin.package-lab.com/admin/kakao-notify/callback");
    const d = kakaoNotifyConfigFromEnv({
      KAKAO_NOTIFY_REST_API_KEY: "abcdef0123456789abcdef01",
      KAKAO_NOTIFY_TOKEN_KEY: "ab".repeat(32),
      APP_BASE_URL: "https://cleancare.package-lab.com",
      KAKAO_NOTIFY_ADMIN_BASE: "https://cleancare-admin.package-lab.com/",
    })!;
    expect(d.redirectUri).toBe("https://cleancare-admin.package-lab.com/admin/kakao-notify/callback");
  });
});

describe("검수 (review): 낡은 refresh 가 새 연결을 덮지 않는다 · 이름을 바꿔도 새 값은 보내지 않는다", () => {
  /** refresh 요청이 카카오에서 머무는 사이에 대표가 다시 연결/끊기를 한다 */
  async function withSlowRefresh(w: W, during: () => Promise<void>, tokenStatus: number) {
    const inner = w.k.fn;
    let release!: () => void;
    const gate = new Promise<void>((res) => (release = res));
    let entered!: () => void;
    const inRefresh = new Promise<void>((res) => (entered = res));
    (w.notifier as unknown as { fetchFn: typeof fetch }).fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
      const body = new URLSearchParams(typeof init?.body === "string" ? init.body : "");
      if (String(input) === KAKAO_TOKEN_URL && body.get("grant_type") === "refresh_token") {
        entered();
        await gate;
        return new Response(JSON.stringify(tokenStatus === 200 ? { access_token: "old-a", expires_in: 100, refresh_token: "old-r", refresh_token_expires_in: 1000 } : { error: "invalid_grant" }), { status: tokenStatus });
      }
      return inner(input, init);
    }) as typeof fetch;
    const sending = w.notifier.sendTest(1);
    await inRefresh;
    await during();
    release();
    return sending;
  }

  it("refresh 가 거절(400)되어도, 그 사이에 다시 연결했으면 '다시 연결' 로 바꾸지 않는다", async () => {
    const w = await world({ connected: false });
    await connect(w.db, FIXED_NOW, { accessExp: new Date(FIXED_NOW.getTime() - 1000) });
    const r = await withSlowRefresh(
      w,
      async () => {
        const s = new URL(await startUrl(w.notifier)).searchParams.get("state")!;
        w.k.state.tokenJson = { access_token: "new-a", expires_in: 3600, refresh_token: "new-r", refresh_token_expires_in: 5_000_000, scope: "talk_message" };
        expect(await w.notifier.finishConnect("admin", "code", s)).toMatchObject({ ok: true });
      },
      400,
    );
    expect(r.ok).toBe(false);
    expect(await st(w.notifier)).toMatchObject({ connected: true, needsReconnect: false });
    const [row] = await w.db.query<{ refresh_token_enc: string }>("select refresh_token_enc from kakao_notify_recipients");
    expect(openToken(KEY, row.refresh_token_enc, "kakao-notify:refresh")).toBe("new-r");
  });

  it("refresh 가 도는 사이에 [연결 끊기] 를 하면, 받은 토큰을 다시 써 넣지 않는다", async () => {
    const w = await world({ connected: false });
    await connect(w.db, FIXED_NOW, { accessExp: new Date(FIXED_NOW.getTime() - 1000) });
    const r = await withSlowRefresh(w, async () => void (await w.notifier.disconnect(1)), 200);
    expect(r).toEqual({ ok: false, code: "connection_changed" });
    expect(await w.db.query("select id from kakao_notify_recipients")).toEqual([]);
    expect(await st(w.notifier)).toMatchObject({ connected: false });
  });

  it("/my 에서 이름을 바꾸면 알림의 이름은 바꾸기 전의 것 (새 값은 보내지 않는다)", async () => {
    const w = await world();
    const r = await submitted(w);
    const v = await viewOf(w, r.id);
    const res = await w.svc.updateByCustomer(r.token, sampleForm({ name: "새이름가나다", phone: "090-0000-0000" }), v.version);
    expect(res.ok).toBe(true);
    await w.notifier.flushAll();
    const text = w.k.memoText(1).text;
    expect(text).toContain("변경: 이름");
    expect(text).not.toContain("새이름가나다");
  });
});

describe("상담원 요청 (카카오 봇): 대표에게 한 통", () => {
  const LINK = "test-link-key-0123456789abcdef";
  const hashOf = (u: string) => kakaoUserHash(LINK, u);
  async function linked(w: W, user: string) {
    const r = await submitted(w);
    const { code } = await issueLinkCode(w.db, r.id, FIXED_NOW);
    const done = await redeemLinkCode(w.db, code, hashOf(user), FIXED_NOW, w.svc.consentDocs().privacy.version);
    expect(done.ok).toBe(true);
    return r;
  }
  const LONG = "상담원 연결해 주세요 " + "가".repeat(100);

  it("이어진 신청: 접수번호·이름·말은 앞 60자. 버튼은 그 신청. 카카오 사용자 id 는 넣지 않는다. 12시간 안의 두 번째는 보내지 않는다", async () => {
    const w = await world();
    const r = await linked(w, "kakao-user-secret-1");
    expect(await w.svc.notifyHumanRequestedForKakaoUser(hashOf("kakao-user-secret-1"), LONG)).toBe(true);
    await w.notifier.flushAll();
    const m = w.k.memoText(1);
    expect(m.text).toMatch(/^\[클린케어\] 상담원 요청 · 접수번호 CC[A-Z0-9]{6} · 테스트 홍길동님 · "상담원 연결해 주세요 가+…"$/);
    expect(m.text).not.toContain("신청 없음");
    expect(m.text).not.toContain("kakao-user-secret-1");
    expect(m.text).not.toContain(hashOf("kakao-user-secret-1"));
    const quoted = m.text.slice(m.text.indexOf('"') + 1, m.text.lastIndexOf('"'));
    expect(Array.from(quoted)).toHaveLength(60);
    expect(m.link.web_url).toBe(`${CFG.adminBase}/admin/${r.id}`);
    expect(await w.svc.notifyHumanRequestedForKakaoUser(hashOf("kakao-user-secret-1"), "또 상담원")).toBe(false);
    await w.notifier.flushAll();
    expect(w.k.memos()).toHaveLength(2);
  });

  it("이어진 신청이 없으면 '신청 없음' 으로 (버튼은 관리 목록). 같은 사람은 12시간에 한 번, 다른 사람은 따로", async () => {
    const w = await world();
    expect(await w.svc.notifyHumanRequestedForKakaoUser(hashOf("stranger-1"), "사람이랑 얘기하고 싶어요")).toBe(false);
    await w.notifier.flushAll();
    expect(w.k.memos()).toHaveLength(1);
    const m = w.k.memoText(0);
    expect(m.text).toBe('[클린케어] 상담원 요청 · 신청 없음 · "사람이랑 얘기하고 싶어요"');
    expect(m.link.web_url).toBe(`${CFG.adminBase}/admin`);
    await w.svc.notifyHumanRequestedForKakaoUser(hashOf("stranger-1"), "다시");
    await w.notifier.flushAll();
    expect(w.k.memos()).toHaveLength(1);
    await w.svc.notifyHumanRequestedForKakaoUser(hashOf("stranger-2"), "저도요");
    await w.notifier.flushAll();
    expect(w.k.memos()).toHaveLength(2);
    expect(w.k.memoText(1).text).toContain("신청 없음");
    w.setClock(new Date(FIXED_NOW.getTime() + 12 * 3600_000 + 1000));
    await w.svc.notifyHumanRequestedForKakaoUser(hashOf("stranger-1"), "다음 날");
    await w.notifier.flushAll();
    expect(w.k.memos()).toHaveLength(3);
  });

  it("이어진 신청이 닫혔으면(취소) '신청 없음'. 연결 키가 없어(null) 사용자를 가릴 수 없어도 '신청 없음' 으로 보낸다", async () => {
    const w = await world();
    const r = await linked(w, "closed-user");
    expect((await w.svc.cancelByCustomer(r.token)).ok).toBe(true);
    await w.svc.notifyHumanRequestedForKakaoUser(hashOf("closed-user"), "상담원");
    await w.svc.notifyHumanRequestedForKakaoUser(null, "상담원 불러 주세요");
    await w.notifier.flushAll();
    const texts = w.k.memos().map((_, i) => w.k.memoText(i).text).filter((t) => t.includes("상담원 요청"));
    expect(texts).toEqual(['[클린케어] 상담원 요청 · 신청 없음 · "상담원"', '[클린케어] 상담원 요청 · 신청 없음 · "상담원 불러 주세요"']);
  });

  it("카카오 스킬: 사람을 찾는 말이 오면 말을 함께 넘긴다 (봇의 답은 그대로)", async () => {
    resetBotFirstSeen();
    const w = await world();
    const got: { user: unknown; utterance: string }[] = [];
    const res = await handleKakaoSkill(
      { secretHeader: "test-only-skill-secret-0123456789", body: JSON.stringify({ userRequest: { utterance: "상담원 연결", user: { id: "u-1" } }, bot: { id: "b" } }) },
      {
        config: { enabled: true, secret: "test-only-skill-secret-0123456789", callbackHosts: ["bot-api.kakao.com"] },
        reply: { llm: { baseUrl: "http://127.0.0.1:9", model: "m", apiKey: null, timeoutMs: 100 }, faq: () => "" },
        limiter: new RateLimiter(20, 60_000),
        deadlineMs: 500,
        postCallback: async () => {},
        onHumanRequested: async (userId, utterance) => {
          got.push({ user: userId, utterance });
          await w.svc.notifyHumanRequestedForKakaoUser(hashOf(String(userId)), utterance);
        },
      },
    );
    expect(res.status).toBe(200);
    await new Promise((r) => setTimeout(r, 50));
    await w.notifier.flushAll();
    expect(got).toEqual([{ user: "u-1", utterance: "상담원 연결" }]);
    expect(w.k.memoText(0).text).toBe('[클린케어] 상담원 요청 · 신청 없음 · "상담원 연결"');
    resetBotFirstSeen();
  });
});

describe("memo 가 401/403 이면 '다시 연결'", () => {
  it("403 (동의를 거둠 등) → '다시 연결해 주세요', 그 뒤에는 카카오를 부르지 않는다. 다시 연결하면 풀린다", async () => {
    const w = await world();
    w.k.state.memoStatus = 403;
    expect(await w.notifier.sendTest(1)).toEqual({ ok: false, code: "reconnect_needed" });
    expect(await st(w.notifier)).toMatchObject({ connected: false, needsReconnect: true, lastSendOk: false, lastSendCode: "reconnect_needed" });
    expect(w.k.calls.filter((c) => c.url === KAKAO_TOKEN_URL)).toHaveLength(0);
    const n = w.k.calls.length;
    expect(await w.notifier.sendTest(1)).toEqual({ ok: false, code: "reconnect_needed" });
    expect(w.k.calls.length).toBe(n);
    const s = new URL(await startUrl(w.notifier)).searchParams.get("state")!;
    w.k.state.tokenJson = { access_token: "a9", expires_in: 3600, refresh_token: "r9", refresh_token_expires_in: 5_000_000, scope: "talk_message" };
    expect(await w.notifier.finishConnect("admin", "code", s)).toMatchObject({ ok: true });
    w.k.state.memoStatus = 200;
    expect(await w.notifier.sendTest(1)).toEqual({ ok: true });
    expect(await st(w.notifier)).toMatchObject({ connected: true, needsReconnect: false });
  });

  it("401 → refresh 로 새 access 를 받아도 다시 401 (토큰 무효) → '다시 연결'", async () => {
    const w = await world();
    w.k.state.validAccess.clear();
    w.k.state.tokenJson = { access_token: "access-2", expires_in: 21599 };
    // 새 access 도 거절되게: 토큰 응답 뒤에 valid 에 넣지 않는 값으로
    w.k.state.tokenStatus = 200;
    const inner = w.k.fn;
    (w.notifier as unknown as { fetchFn: typeof fetch }).fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
      const res = await inner(input, init);
      w.k.state.validAccess.clear();
      return res;
    }) as typeof fetch;
    expect(await w.notifier.sendTest(1)).toEqual({ ok: false, code: "reconnect_needed" });
    expect(w.k.calls.filter((c) => c.url === KAKAO_TOKEN_URL)).toHaveLength(1);
    expect(w.k.memos()).toHaveLength(2);
    expect((await st(w.notifier)).needsReconnect).toBe(true);
  });

  it("그 밖의 실패(500·네트워크)는 다시 연결 표시를 하지 않는다", async () => {
    const w = await world();
    w.k.state.memoStatus = 500;
    expect(await w.notifier.sendTest(1)).toEqual({ ok: false, code: "http_500" });
    w.k.state.throwMemo = true;
    expect(await w.notifier.sendTest(1)).toEqual({ ok: false, code: "network" });
    expect(await st(w.notifier)).toMatchObject({ connected: true, needsReconnect: false });
  });
});
