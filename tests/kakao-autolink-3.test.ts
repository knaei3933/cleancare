import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_CONSENT, FIXED_NOW, sampleForm, setup } from "./helpers";
import { handleKakaoAccount, type AccountDeps, type SkillResponse } from "../src/lib/kakao-account";
import { issueEntryToken, kakaoUserHash } from "../src/lib/kakao-link";
import { RateLimiter } from "../src/lib/ai/rate-limit";
import { parseMyKey } from "../app/my/my-link";
import type { RawForm } from "../src/lib/validation";

const KEY = "test-only-link-key-0123456789abcdef0123";
const BOT = "5f0000000000000000000001";

type World = Awaited<ReturnType<typeof setup>>;
type Jar = Map<string, { value: string; opts: Record<string, unknown> }>;
type Store = { world?: World; jar: Jar };
const g = globalThis as { __autolink3?: Store };
const store: Store = (g.__autolink3 ??= { jar: new Map() });

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => {
      const c = store.jar.get(name);
      return c && c.value !== "" ? { name, value: c.value } : undefined;
    },
    set: (name: string, value: string, opts: Record<string, unknown>) => {
      if (opts.maxAge === 0) store.jar.delete(name);
      else store.jar.set(name, { value, opts });
    },
  }),
}));
vi.mock("@/src/lib/server", () => ({
  ctx: async () => {
    const w = store.world!;
    return { db: w.db, svc: w.svc, consent: DEFAULT_CONSENT };
  },
  clientSource: async () => "test-source",
}));
const { loadByViewLink, loadMine, loadRemembered, forgetThisDevice, linkMineByEntry } = await import("../app/my/actions");
const { submitApplication } = await import("../app/apply/actions");
const { MY_DEVICE_COOKIE, deviceCookieOptions } = await import("../src/lib/my-device");
const { REMEMBERED_TOKEN } = await import("../src/lib/my-device-shared");

const deps = (w: World, now: Date): AccountDeps => ({
  config: { enabled: true, secret: "x".repeat(32), callbackHosts: [], botId: BOT },
  linkKey: KEY,
  svc: w.svc,
  db: w.db,
  origin: "https://apply.example.jp",
  limiter: new RateLimiter(100, 60_000),
  linkFailUser: new RateLimiter(5, 600_000),
  linkFailTotal: new RateLimiter(50, 600_000),
  privacyVersion: DEFAULT_CONSENT.privacy.version,
  now: () => now,
});
const myBody = (user: string) =>
  JSON.stringify({ bot: { id: `${BOT}!` }, userRequest: { utterance: "내 신청", user: { id: user } }, action: { params: {}, clientExtra: {} } });

function formData(raw: RawForm, hidden: Record<string, string> = {}): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(raw)) {
    if (Array.isArray(v)) for (const x of v) fd.append(k, x);
    else if (typeof v === "string") fd.append(k, v);
  }
  for (const [k, v] of Object.entries(hidden)) fd.append(k, v);
  return fd;
}

async function applyViaBot(w: World, user: string) {
  const applyToken = await issueEntryToken(w.db, KEY, kakaoUserHash(KEY, user), FIXED_NOW, 30 * 60_000, "apply");
  const st = await submitApplication({ seq: 0, ok: false }, formData(sampleForm(), { $kakaoEntry: applyToken }));
  if (!st.ok || !st.token || !st.refNo) throw new Error(`submit failed: ${st.message ?? ""}`);
  expect(st.kakaoLinked).toBe(true);
  return { token: st.token, refNo: st.refNo };
}

beforeEach(async () => {
  process.env.KAKAO_LINK_KEY = KEY;
  store.jar.clear();
  store.world = await setup(FIXED_NOW);
});
afterEach(() => {
  delete process.env.KAKAO_LINK_KEY;
  store.world = undefined;
});

describe("[신청하기] → 신청 → [내 신청] → /my", () => {
  it("/apply 토큰으로 낸 신청을 같은 카카오 손님의 [내 신청] 카드 링크(/my#v=)로 연다", async () => {
    const w = store.world!;
    const user = "real-flow-user";
    const app = await applyViaBot(w, user);

    const r = await handleKakaoAccount(myBody(user), "my", deps(w, new Date()));
    const my = (JSON.stringify(r.json as SkillResponse).match(/https:\/\/apply\.example\.jp\/my#[^"]+/g) ?? [])[0];
    expect(my, JSON.stringify(r.json)).toBeDefined();
    const key = parseMyKey(new URL(my!).hash);
    expect(key.kind).toBe("v");
    const view = await loadByViewLink(key.value);
    expect(view && !("expired" in view) ? view.refNo : null).toBe(app.refNo);
  });

  it("다른 카카오 손님의 [내 신청] 에는 이 신청이 나오지 않는다", async () => {
    const w = store.world!;
    const app = await applyViaBot(w, "owner-user");
    const r = await handleKakaoAccount(myBody("someone-else"), "my", deps(w, new Date()));
    expect(JSON.stringify(r.json)).not.toContain(app.refNo);
    expect(JSON.stringify(r.json)).not.toContain("/my#v=");
  });

  it("봇 버튼으로 신청한 폰은 토큰 없는 /my (채널 메뉴의 링크) 에서도 그 신청이 보인다", async () => {
    const w = store.world!;
    const app = await applyViaBot(w, "menu-user");
    const c = store.jar.get(MY_DEVICE_COOKIE);
    expect(c?.opts).toMatchObject({ httpOnly: true, sameSite: "lax", path: "/my" });
    expect(deviceCookieOptions({ NODE_ENV: "production" })).toMatchObject({ secure: true });
    expect(deviceCookieOptions({ NODE_ENV: "test" })).toMatchObject({ secure: false });
    const mine = await loadRemembered();
    expect(JSON.stringify(mine)).not.toContain(app.token);
    expect(mine).toEqual({ refNo: app.refNo });
    expect((await loadMine(REMEMBERED_TOKEN))?.refNo).toBe(app.refNo);
    expect(mine?.refNo).toBe(app.refNo);
  });

  it("카카오 흐름이 아닌 신청(사내·일반 /apply)은 기기에 기억하지 않는다", async () => {
    const st = await submitApplication({ seq: 0, ok: false }, formData(sampleForm()));
    expect(st.ok).toBe(true);
    expect(store.jar.has(MY_DEVICE_COOKIE)).toBe(false);
    expect(await loadRemembered()).toBeNull();
  });

  it("이 기기에서 잊으면 토큰 없는 /my 는 다시 안내만 한다", async () => {
    const w = store.world!;
    await applyViaBot(w, "forget-user");
    await forgetThisDevice();
    expect(await loadRemembered()).toBeNull();
  });

  it("기억한 토큰이 다시 발급되어 쓸 수 없으면 null 이고 쿠키도 지운다", async () => {
    store.jar.set(MY_DEVICE_COOKIE, { value: "A".repeat(43), opts: {} });
    expect(await loadRemembered()).toBeNull();
    expect(store.jar.has(MY_DEVICE_COOKIE)).toBe(false);
  });

  it("/my#e= 의 1탭 연결: 기억한 신청을 같은 카카오 손님과 잇고, 그 뒤 [내 신청] 에 나온다", async () => {
    const w = store.world!;
    // 카카오 연결 없이 신청했지만 이 폰에 기억된 경우 (예: 연결 토큰이 만료되어 신청만 됨)
    const expired = await issueEntryToken(w.db, KEY, kakaoUserHash(KEY, "late-user"), new Date(FIXED_NOW.getTime() - 3600_000), 30 * 60_000, "apply");
    const st = await submitApplication({ seq: 0, ok: false }, formData(sampleForm(), { $kakaoEntry: expired }));
    expect(st).toMatchObject({ ok: true, kakaoLinked: false });
    const mine = await loadRemembered();
    expect(mine).toEqual({ refNo: st.refNo });
    expect(mine?.refNo).toBe(st.refNo);
    // linkMineByEntry 는 지금 시각으로 기한을 본다
    const entry = await issueEntryToken(w.db, KEY, kakaoUserHash(KEY, "late-user"), new Date());
    expect(await linkMineByEntry(REMEMBERED_TOKEN, entry)).toMatchObject({ ok: true });
    expect((await w.svc.listForKakaoUser(kakaoUserHash(KEY, "late-user"))).map((v) => v.refNo)).toEqual([st.refNo]);
  });
});
