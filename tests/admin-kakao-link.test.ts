import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_CONSENT, FIXED_NOW, sampleForm, setup } from "./helpers";
import { recordKakaoSighting, recentKakaoCandidates } from "../src/lib/kakao-candidates";
import { kakaoUserHash } from "../src/lib/kakao-link";

type World = Awaited<ReturnType<typeof setup>>;
type GlobalStore = { world?: World; allowed?: boolean };

const store = (globalThis as typeof globalThis & { __adminKakaoTest?: GlobalStore }).__adminKakaoTest ?? {};
(globalThis as typeof globalThis & { __adminKakaoTest?: GlobalStore }).__adminKakaoTest = store;

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/src/lib/server", () => ({
  requireAdminOrRedirect: async () => {
    if (!store.allowed) throw new Error("ADMIN_ONLY");
    return { username: "admin" };
  },
  ctx: async () => {
    const w = store.world!;
    return { db: w.db, svc: w.svc, consent: DEFAULT_CONSENT };
  },
}));

const { linkKakaoFromSighting, unlinkKakaoAsAdmin } = await import("../app/admin/actions");
const { KakaoLinkPanel } = await import("../app/admin/[id]/KakaoLinkPanel");

beforeEach(async () => {
  store.world = await setup(FIXED_NOW);
  store.allowed = false;
});

afterEach(() => {
  store.allowed = false;
  store.world = undefined;
});

describe("상세 화면의 카카오 연결", () => {
  it("admin 이 아니면 연결도 해제도 거절한다", async () => {
    const w = store.world!;
    const app = await w.svc.submit(sampleForm());
    if (!app.ok) throw new Error(app.message);
    await expect(linkKakaoFromSighting(app.id, "a".repeat(32))).rejects.toThrow("ADMIN_ONLY");
    await expect(unlinkKakaoAsAdmin(app.id)).rejects.toThrow("ADMIN_ONLY");
    expect(await w.db.query("select 1 from kakao_links")).toHaveLength(0);
  });

  it("admin 이 목록의 지문으로 연결하고 기록을 남기며, 해제할 수 있다", async () => {
    const w = store.world!;
    const app = await w.svc.submit(sampleForm());
    if (!app.ok) throw new Error(app.message);
    const userHash = kakaoUserHash("test-only-link-key-0123456789abcdef0123", "admin-panel-user");
    await recordKakaoSighting(w.db, userHash, "가상 신청 문의", FIXED_NOW);
    const [candidate] = await recentKakaoCandidates(w.db, app.id, FIXED_NOW);
    store.allowed = true;
    expect(await linkKakaoFromSighting(app.id, candidate.displayToken)).toMatchObject({ ok: true, message: "카카오톡을 연결했습니다." });
    const history = await w.svc.history(app.id);
    expect(history.some((h) => h.action === "kakao_linked" && h.detail.via === "admin")).toBe(true);
    expect((await w.svc.getForAdmin(app.id))!.kakaoLinked).toBe(true);
    expect(await unlinkKakaoAsAdmin(app.id)).toMatchObject({ ok: true, message: "카카오톡 연결을 해제했습니다." });
    expect((await w.svc.getForAdmin(app.id))!.kakaoLinked).toBe(false);
  });

  it("후보 화면은 원문 대신 최소 모형과 큰 연결 버튼을 보여 준다", () => {
    const html = renderToStaticMarkup(
      createElement(KakaoLinkPanel, {
        id: "01800000-0000-7000-8000-000000000001",
        linked: false,
        available: true,
        candidates: [{ displayToken: "a".repeat(32), summary: "전화 09**78 (11자리)", lastSeenLabel: "2026-12-01 10:00" }],
      }),
    );
    expect(html).toContain("카카오 연결");
    expect(html).toContain("전화 09**78");
    expect(html).toContain(">연결</button>");
    expect(html).not.toContain("a".repeat(32));
    const linkedHtml = renderToStaticMarkup(
      createElement(KakaoLinkPanel, { id: "01800000-0000-7000-8000-000000000001", linked: true, available: true, candidates: [] }),
    );
    expect(linkedHtml).toContain("연결 해제");
  });
});
