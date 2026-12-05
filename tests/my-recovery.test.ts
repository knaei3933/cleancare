import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_CONSENT, FIXED_NOW, sampleForm, setup } from "./helpers";
import { parseMyKey } from "../app/my/my-link";
import type { RawForm } from "../src/lib/validation";

const KEY = "test-only-link-key-0123456789abcdef0123";

type World = Awaited<ReturnType<typeof setup>>;
type Cookie = { value: string; opts: Record<string, unknown> };
type Store = { world?: World; source: string; jar: Map<string, Cookie> };
const g = globalThis as { __myRecovery?: Store };
const store: Store = (g.__myRecovery ??= { source: "recovery-test", world: undefined, jar: new Map() });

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
  clientSource: async () => store.source,
}));

const { openByRecovery, loadByViewLink, loadMine, loadRemembered, forgetThisDevice, cancelMine, agreeMine, inquireMine } = await import("../app/my/actions");
const { submitApplication } = await import("../app/apply/actions");
const { MY_DEVICE_COOKIE, MY_DEVICE_COOKIE_MAX_AGE_S } = await import("../src/lib/my-device");
const { REMEMBERED_TOKEN } = await import("../src/lib/my-device-shared");

function formData(raw: RawForm): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(raw)) {
    if (Array.isArray(v)) for (const x of v) fd.append(k, x);
    else if (typeof v === "string") fd.append(k, v);
  }
  return fd;
}

async function apply(over: Partial<RawForm> = {}) {
  const st = await submitApplication({ seq: 0, ok: false }, formData(sampleForm(over)));
  if (!st.ok || !st.token || !st.refNo) throw new Error(`submit failed: ${st.message ?? ""}`);
  return st;
}

beforeEach(async () => {
  process.env.KAKAO_LINK_KEY = KEY;
  store.source = `source-${Math.random().toString(36).slice(2)}`;
  store.jar.clear();
  store.world = await setup(FIXED_NOW);
});

afterEach(() => {
  delete process.env.KAKAO_LINK_KEY;
  store.world = undefined;
});

describe("토큰 없는 /my 의 번호·연락처 복구", () => {
  it("신청 번호와 신청서 전화번호가 같으면 보기 화면을 연다", async () => {
    const submitted = await apply({ phone: "090-0000-0000", kakaoId: "recovery_phone" });
    const app = { ...submitted, refNo: submitted.refNo ?? "" };
    const r = await openByRecovery(app.refNo.toLowerCase(), "090 0000 0000");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.refNo).toBe(app.refNo);
    const key = parseMyKey(`#v=${r.viewToken}`);
    expect(key.kind).toBe("v");
    const mine = await loadByViewLink(key.value);
    expect(mine && !("expired" in mine) ? mine.refNo : null).toBe(app.refNo);
    const cookie = store.jar.get(MY_DEVICE_COOKIE);
    expect(cookie).toMatchObject({ opts: { httpOnly: true, sameSite: "lax", secure: false, path: "/my", maxAge: MY_DEVICE_COOKIE_MAX_AGE_S } });
    expect(cookie?.value).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // 다음 방문: 입력 없이 새 2시간 보기 링크로 열린다 (원래 링크의 권한은 없다)
    const again = await loadRemembered();
    expect(again).toMatchObject({ refNo: app.refNo, viewToken: expect.any(String) });
    expect(again?.viewToken).not.toBe(cookie?.value);
    const reopened = await loadByViewLink(parseMyKey(`#v=${again?.viewToken}`).value);
    expect(reopened).toMatchObject({ refNo: app.refNo, mode: "view" });
    expect(await loadMine(REMEMBERED_TOKEN)).toBeNull();
    expect(store.jar.has(MY_DEVICE_COOKIE)).toBe(true);
    expect(await loadMine(app.token ?? "")).toMatchObject({ refNo: app.refNo, mode: "full" });
  });

  it("신청서 카카오톡 ID(대문자·공백 포함)로도 연다", async () => {
    const app = await apply({ phone: "", kakaoId: "recovery_id" });
    const r = await openByRecovery(` ${app.refNo} `, " RECOVERY_ID ");
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.refNo).toBe(app.refNo);
  });

  it("다른 신청의 연락처로는 열지 않고, 보기 토큰도 돌려 주지 않는다", async () => {
    const mine = await apply({ phone: "090-1111-1111", kakaoId: "mine_recovery" });
    const other = await apply({ phone: "090-2222-2222", kakaoId: "other_recovery" });
    const r = await openByRecovery(mine.refNo, "090-2222-2222");
    expect(r).toMatchObject({ ok: false });
    expect("viewToken" in r).toBe(false);
    expect(store.jar.has(MY_DEVICE_COOKIE)).toBe(false);
    expect(await loadRemembered()).toBeNull();
    const wrongRef = await openByRecovery(other.refNo, "mine_recovery");
    expect(wrongRef).toMatchObject({ ok: false });
    expect("viewToken" in wrongRef).toBe(false);
  });

  it("같은 장소·번호에서 여러 번 틀리면 맞는 값으로도 잠긴다", async () => {
    const app = await apply({ phone: "090-3333-3333", kakaoId: "locked_recovery" });
    for (let i = 0; i < 7; i += 1) {
      const r = await openByRecovery(app.refNo, "090-9999-9999");
      expect(r).toMatchObject({ ok: false });
      if (!r.ok) expect(r.message).not.toContain(app.refNo);
    }
    const eighth = await openByRecovery(app.refNo, "090-9999-9999");
    expect(eighth).toMatchObject({ ok: false });
    const locked = await openByRecovery(app.refNo, "090-3333-3333");
    expect(locked).toMatchObject({ ok: false, message: expect.stringContaining("잠시") });
    expect(store.jar.has(MY_DEVICE_COOKIE)).toBe(false);
  });

  it("다른 신청을 열면 cookie 를 새 쪽으로 바꾸고, 지난 복구 token 은 쓰지 못하게 한다", async () => {
    const first = await apply({ phone: "090-0000-0001", kakaoId: "first_recovery" });
    const second = await apply({ phone: "090-0000-0002", kakaoId: "second_recovery" });
    const firstOpen = await openByRecovery(first.refNo, "090-0000-0001");
    expect(firstOpen).toMatchObject({ ok: true });
    const firstCookie = store.jar.get(MY_DEVICE_COOKIE)!.value;
    expect((await loadRemembered())?.refNo).toBe(first.refNo);

    const secondOpen = await openByRecovery(second.refNo, "090-0000-0002");
    expect(secondOpen).toMatchObject({ ok: true });
    const secondCookie = store.jar.get(MY_DEVICE_COOKIE)!.value;
    expect(secondCookie).not.toBe(firstCookie);
    expect((await loadRemembered())?.refNo).toBe(second.refNo);
    expect(await store.world!.svc.getForDeviceToken(firstCookie)).toBeNull();
    expect(await store.world!.svc.getForDeviceToken(secondCookie)).toMatchObject({ refNo: second.refNo });
  });

  it("이 기기에서 잊으면 cookie 도 사라진다", async () => {
    const app = await apply({ phone: "090-0000-0003", kakaoId: "forget_recovery" });
    expect((await openByRecovery(app.refNo, "090-0000-0003")).ok).toBe(true);
    expect((await loadRemembered())?.refNo).toBe(app.refNo);
    const deviceToken = store.jar.get(MY_DEVICE_COOKIE)!.value;
    await forgetThisDevice();
    expect(store.jar.has(MY_DEVICE_COOKIE)).toBe(false);
    // DB 에서도 지워져, cookie 값을 베껴 두었어도 다시 쓸 수 없다
    expect(await store.world!.svc.getForDeviceToken(deviceToken)).toBeNull();
    expect(await loadRemembered()).toBeNull();
    expect(await loadMine(REMEMBERED_TOKEN)).toBeNull();
  });

  it("전화번호의 쓰는 법이 달라도(+81·+82·하이픈·전각) 본인을 막지 않는다", async () => {
    const jp = await apply({ phone: "090-4444-5555", kakaoId: "jp_recovery" });
    for (const given of ["+81 90-4444-5555", "+81-090-4444-5555", "0081 90 4444 5555", "09044445555", "０９０－４４４４－５５５５"]) {
      const r = await openByRecovery(jp.refNo, given);
      expect(r.ok, given).toBe(true);
    }
    const kr = await apply({ phone: "+82 10-1234-5678", kakaoId: "kr_recovery" });
    for (const given of ["010-1234-5678", "01012345678", "+821012345678"]) {
      const r = await openByRecovery(kr.refNo, given);
      expect(r.ok, given).toBe(true);
    }
  });

  it("카카오톡 ID 속 숫자 몇 개나 전화번호 일부로는 열지 않는다", async () => {
    const app = await apply({ phone: "090-6666-7777", kakaoId: "kim1234" });
    for (const given of ["1234", "7777", "6666-7777", "kim"]) {
      const r = await openByRecovery(app.refNo, given);
      expect(r.ok, given).toBe(false);
    }
  });

  it("없는 번호와 연락처가 틀린 번호는 같은 문장으로 답한다 (번호가 있는지 알 수 없다)", async () => {
    const app = await apply({ phone: "090-8888-9999", kakaoId: "enum_recovery" });
    const wrong = await openByRecovery(app.refNo, "090-0000-1111");
    const missing = await openByRecovery(app.refNo === "CC222222" ? "CC333333" : "CC222222", "090-0000-1111");
    expect(wrong).toEqual(missing);
  });

  it("다른 장소에서 같은 신청 번호를 8번 틀려도 그 번호는 잠긴다", async () => {
    const app = await apply({ phone: "090-1212-3434", kakaoId: "spread_recovery" });
    for (let i = 0; i < 8; i += 1) {
      store.source = `spread-${i}`;
      await openByRecovery(app.refNo, "090-9999-0000");
    }
    store.source = "spread-fresh";
    const r = await openByRecovery(app.refNo, "090-1212-3434");
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining("잠시") });
  });

  it("기기 token 으로는 원래 링크처럼 바꾸기·취소·문의를 할 수 없다", async () => {
    const app = await apply({ phone: "090-0000-0004", kakaoId: "scope_recovery" });
    expect((await openByRecovery(app.refNo, "090-0000-0004")).ok).toBe(true);
    const deviceToken = store.jar.get(MY_DEVICE_COOKIE)!.value;
    for (const t of [REMEMBERED_TOKEN, deviceToken]) {
      expect(await loadMine(t)).toBeNull();
      expect((await cancelMine(t)).ok).toBe(false);
      expect((await agreeMine(t, 1)).ok).toBe(false);
      expect((await inquireMine(t, "질문")).ok).toBe(false);
    }
    const still = await loadMine(app.token ?? "");
    expect(still).toMatchObject({ refNo: app.refNo, mode: "full" });
    expect(still?.cancelRequested ?? false).toBe(false);
  });

  it("같은 신청의 원래 링크를 기억한 기기는 복구해도 보기 전용으로 낮추지 않는다", async () => {
    const app = await apply({ phone: "090-0000-0005", kakaoId: "keep_recovery" });
    store.jar.set(MY_DEVICE_COOKIE, { value: app.token ?? "", opts: {} });
    expect((await openByRecovery(app.refNo, "090-0000-0005")).ok).toBe(true);
    expect(store.jar.get(MY_DEVICE_COOKIE)?.value).toBe(app.token);
    expect(await loadRemembered()).toEqual({ refNo: app.refNo });
  });
});
