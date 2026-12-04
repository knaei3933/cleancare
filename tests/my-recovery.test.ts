import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_CONSENT, FIXED_NOW, sampleForm, setup } from "./helpers";
import { parseMyKey } from "../app/my/my-link";
import type { RawForm } from "../src/lib/validation";

const KEY = "test-only-link-key-0123456789abcdef0123";

type World = Awaited<ReturnType<typeof setup>>;
type Store = { world?: World; source: string };
const g = globalThis as { __myRecovery?: Store };
const store: Store = (g.__myRecovery ??= { source: "recovery-test", world: undefined });

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/src/lib/server", () => ({
  ctx: async () => {
    const w = store.world!;
    return { db: w.db, svc: w.svc, consent: DEFAULT_CONSENT };
  },
  clientSource: async () => store.source,
}));

const { openByRecovery, loadByViewLink } = await import("../app/my/actions");
const { submitApplication } = await import("../app/apply/actions");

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
  });
});
