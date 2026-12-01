import { describe, expect, it } from "vitest";
import { buildConsentDocs, consentSettingsFromEnv, UNSET } from "../src/lib/consent";
import { validateApplication } from "../src/lib/validation";
import { loadOptions } from "../src/lib/config";
import { DEFAULT_CONSENT, FIXED_NOW, sampleForm, setup } from "./helpers";

const opts = loadOptions();
const text = (d: { title: string; sections: { heading: string; lines: string[] }[]; checkboxLabel: string }) =>
  [d.title, d.checkboxLabel, ...d.sections.flatMap((s) => [s.heading, ...s.lines])].join("\n");

describe("동의 문구 (두 가지로 나눔)", () => {
  it("① 개인정보 수집·이용, ② Google 캘린더(미국 회사) 기록 — 둘 다 필수", () => {
    const d = DEFAULT_CONSENT;
    expect(d.privacy.required).toBe(true);
    expect(d.calendar.required).toBe(true);
    expect(text(d.privacy)).toContain("수집하는 항목");
    expect(text(d.privacy)).toContain("이용 목적");
    expect(text(d.calendar)).toContain("Google LLC(미국)");
    // feat/confirm-flow (calendar v2): 드라이버가 보므로 이름·전화·카카오톡 ID 가 들어간다. 부동산·입국 형태·계좌·링크는 넣지 않는다
    expect(text(d.calendar)).toContain("들어가지 않는 것: 이용 부동산, 입국 형태, 계좌 정보, 내 신청 링크");
    expect(text(d.calendar)).toContain("이름(제목에도), 지역(제목에), 전화번호, 카카오톡 ID");
    expect(text(d.calendar)).toContain("현관(오토록) 비밀번호, 주차");
    expect(text(d.calendar)).toContain("고객이 배송일을 확정하면");
    // ① 에는 캘린더 이야기를 섞지 않는다 (② 에서 따로 동의받으므로). Google 은 스프레드시트만 (오너 결정, feat/consent-sheet)
    expect(text(d.privacy)).not.toContain("캘린더");
    expect(text(d.privacy).match(/Google[^\s]*/g)).toEqual(["Google", "Google"]);
    expect(text(d.privacy)).toContain("Google LLC(미국)의 Google 스프레드시트");
  });

  it("사업자 이름·문의처·보관 기간이 비어 있으면 (미정)", () => {
    expect(UNSET).toBe("(미정)");
    const t = text(DEFAULT_CONSENT.privacy);
    expect(t).toContain(`사업자 이름: ${UNSET}`);
    expect(t).toContain(`연락 방법: ${UNSET}`);
    expect(t).toContain(`배송이 끝난 신청: 배송일로부터 ${UNSET}`);
    expect(t).toContain(`거절·취소된 신청: 거절·취소한 날로부터 ${UNSET}`);
    expect(t).not.toContain("【");
    expect(text(DEFAULT_CONSENT.calendar)).toContain(`${UNSET}(이)가 운영하는`);
  });

  it("설정을 넣으면 문구에 들어가고, 문구가 바뀌면 판(version)도 바뀐다", () => {
    const set = buildConsentDocs({ businessName: "가상상사", contact: "카카오톡 demo_owner", retention: { doneDays: 365, closedDays: 180 } });
    const t = text(set.privacy);
    expect(t).toContain("사업자 이름: 가상상사");
    expect(t).toContain("연락 방법: 카카오톡 demo_owner");
    expect(t).toContain("배송이 끝난 신청: 배송일로부터 365일 뒤");
    expect(t).toContain("거절·취소된 신청: 거절·취소한 날로부터 180일 뒤");
    expect(set.privacy.version).not.toBe(DEFAULT_CONSENT.privacy.version);
    expect(set.calendar.version).not.toBe(DEFAULT_CONSENT.calendar.version);
    // 같은 설정이면 같은 판
    const again = buildConsentDocs({ businessName: "가상상사", contact: "카카오톡 demo_owner", retention: { doneDays: 365, closedDays: 180 } });
    expect(again.privacy.version).toBe(set.privacy.version);
    expect(set.privacy.version).toMatch(/^privacy-v4-[0-9a-f]{12}$/);
    expect(set.calendar.version).toMatch(/^calendar-v3-[0-9a-f]{12}$/);
  });

  it("환경 변수에서 읽는다 (공백만이면 미정)", () => {
    const s = consentSettingsFromEnv({ BUSINESS_NAME: "  가상상사 ", PRIVACY_CONTACT: "   ", RETENTION_DAYS_DONE: "30" });
    expect(s).toEqual({ businessName: "가상상사", contact: null, retention: { doneDays: 30, closedDays: null } });
  });
});

describe("폼 검사: 체크 두 개", () => {
  it("둘 다 있어야 통과", () => {
    expect(validateApplication(sampleForm(), opts, FIXED_NOW).ok).toBe(true);
    const a = validateApplication(sampleForm({ privacyConsent: "" }), opts, FIXED_NOW);
    const b = validateApplication(sampleForm({ calendarConsent: undefined }), opts, FIXED_NOW);
    expect(a.ok).toBe(false);
    if (!a.ok) expect(a.errors.privacyConsent).toBeTruthy();
    expect(b.ok).toBe(false);
    if (!b.ok) {
      expect(b.errors.calendarConsent).toBeTruthy();
      expect(b.errors.privacyConsent).toBeUndefined();
    }
  });
});

describe("신청에 동의 시각·문구 판을 남긴다", () => {
  it("submit: 두 동의의 판과 시각을 저장", async () => {
    const { svc } = await setup();
    const res = await svc.submit(sampleForm());
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const v = (await svc.getForAdmin(res.id))!;
    expect(v.consent.privacy).toEqual({ version: DEFAULT_CONSENT.privacy.version, at: FIXED_NOW });
    expect(v.consent.calendar).toEqual({ version: DEFAULT_CONSENT.calendar.version, at: FIXED_NOW });
  });

  it("캘린더 동의가 없으면 저장하지 않는다 (서버)", async () => {
    const { svc, db } = await setup();
    const res = await svc.submit(sampleForm({ calendarConsent: "" }));
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.errors?.calendarConsent).toBeTruthy();
    expect(await db.query("select 1 from applications")).toHaveLength(0);
  });

  it("화면에 보였던 판이 지금의 판과 다르면 다시 확인하게 한다 (문구가 그 사이 바뀜)", async () => {
    const { svc, db } = await setup();
    const res = await svc.submit(sampleForm({ consentCalendarVersion: "calendar-v1-000000000000" }));
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.errors?.calendarConsent).toMatch(/바뀌었/);
    const res2 = await svc.submit(sampleForm({ consentPrivacyVersion: undefined }));
    expect(res2.ok).toBe(false);
    if (!res2.ok) expect(res2.errors?.privacyConsent).toMatch(/바뀌었/);
    expect(await db.query("select 1 from applications")).toHaveLength(0);
  });

  it("고객이 고칠 때: 판이 같으면 처음 동의 시각 그대로, 판이 바뀌었으면 새 판·새 시각 + 기록", async () => {
    const newer = buildConsentDocs({ businessName: "가상상사", contact: null, retention: { doneDays: null, closedDays: null } });
    const later = new Date("2026-12-02T01:00:00Z");
    const t1 = await setup();
    const r = await t1.svc.submit(sampleForm());
    if (!r.ok) throw new Error("submit failed");
    t1.setNow(later);
    const u = await t1.svc.updateByCustomer(r.token, sampleForm({ kakaoId: "test_user_001" }), 1);
    expect(u.ok).toBe(true);
    expect((await t1.svc.getForAdmin(r.id))!.consent.privacy?.at).toEqual(FIXED_NOW);

    // 같은 DB 를 새 문구로 띄운 서비스 (대표가 사업자 이름을 넣고 다시 시작한 상황)
    const { ApplicationService } = await import("../src/lib/applications");
    const svc2 = new ApplicationService(t1.db, t1.calendar, opts, { now: () => later }, { consent: newer, requireEstimate: false, requireCustomerConfirm: false });
    const old = await svc2.updateByCustomer(r.token, sampleForm({ kakaoId: "test_user_002" }), 2);
    expect(old.ok).toBe(false); // 옛 판을 보고 보냄 → 다시 확인
    const ok = await svc2.updateByCustomer(
      r.token,
      sampleForm({ kakaoId: "test_user_002", consentPrivacyVersion: newer.privacy.version, consentCalendarVersion: newer.calendar.version }),
      2,
    );
    expect(ok.ok).toBe(true);
    const v = (await svc2.getForAdmin(r.id))!;
    expect(v.consent.privacy).toEqual({ version: newer.privacy.version, at: later });
    expect(v.consent.calendar).toEqual({ version: newer.calendar.version, at: later });
    const h = await svc2.history(r.id);
    expect(h.some((e) => e.action === "consent_renewed")).toBe(true);
  });
});

describe("① 에 Google 스프레드시트 (feat/consent-sheet, 오너 결정)", () => {
  const unset = { businessName: null, contact: null, retention: { doneDays: null, closedDays: null } };

  it("보관·처리하는 곳에 Google 스프레드시트와 공유 범위(대표·서비스 계정)가 있다", () => {
    const d = buildConsentDocs(unset);
    const sec = d.privacy.sections.find((x) => x.heading === "4. 보관·처리하는 곳")!;
    const body = sec.lines.join("\n");
    expect(body).toContain("Google LLC(미국)의 Google 스프레드시트");
    expect(body).toContain("대표와 신청 관리 프로그램(서비스 계정)에만 공유");
    expect(body).toContain("공개하지 않으며");
    expect(text(d.privacy)).toContain("배송 후보일과 시간대");
    expect(d.privacy.sections.map((x) => x.heading)).toEqual([
      "수집하는 곳",
      "1. 수집하는 항목",
      "2. 이용 목적",
      "3. 보관 기간",
      "4. 보관·처리하는 곳",
      "5. 제3자 제공",
      "6. 안전 관리",
      "7. 본인의 권리",
      "8. 문의처",
      "동의",
    ]);
  });

  it("① 의 판은 v4 (feat/confirm-flow 2차: 배송 현장 정보), ② 캘린더는 v3 (현관 비밀번호·주차·회수일·제목의 이름)", () => {
    const d = buildConsentDocs(unset);
    expect(d.privacy.version).toMatch(/^privacy-v4-/);
    expect(JSON.stringify(d.privacy.sections)).toContain("현관(오토록) 비밀번호");
    expect(JSON.stringify(d.privacy.sections)).toContain("카카오톡 안내·자동 응답·처리 기록에는 넣지 않습니다");
    expect(d.privacy.version).not.toBe("privacy-v2-c8d8dce91d76"); // 바로 전(feat/term-capup cb714c7)의 ① 판
    expect(d.privacy.version).not.toBe("privacy-v1-e9a3ffbc4293"); // 그 전(master e404244)의 ① 판
    expect(d.calendar.version).toBe("calendar-v3-a6e598e8f5a1");
    expect(d.calendar.version).not.toBe("calendar-v2-a40f59f36f4f"); // 바로 전(feat/confirm-flow c2b6955)의 ② 판
    expect(d.calendar.version).not.toBe("calendar-v1-b22328e40a94"); // 그 전(fix/faq-prices 00bc530)의 ② 판
  });

  it("전의 ① 판으로 동의한 신청: 다음 변경 때 ① 만 다시 받는다 (② 의 동의 시각은 그대로)", async () => {
    const t = await setup();
    const r = await t.svc.submit(sampleForm());
    if (!r.ok) throw new Error(r.message);
    // 전의 판으로 동의해 둔 신청으로 만든다
    await t.db.query("update applications set consent_privacy_version = 'privacy-v1-e9a3ffbc4293' where id = $1", [r.id]);
    t.setNow(new Date("2026-12-03T01:00:00Z"));
    // 화면에 전의 판이 남아 있던 채로 보내면 다시 확인하게 한다
    const stale = await t.svc.updateByCustomer(r.token, sampleForm({ roomNumber: "303", consentPrivacyVersion: "privacy-v1-e9a3ffbc4293" }), 1);
    expect(stale.ok).toBe(false);
    if (!stale.ok) expect(stale.errors?.privacyConsent).toMatch(/바뀌었/);
    const ok = await t.svc.updateByCustomer(r.token, sampleForm({ roomNumber: "303" }), 1);
    expect(ok.ok).toBe(true);
    const v = (await t.svc.getForAdmin(r.id))!;
    expect(v.consent.privacy).toEqual({ version: DEFAULT_CONSENT.privacy.version, at: new Date("2026-12-03T01:00:00Z") });
    expect(v.consent.calendar).toEqual({ version: DEFAULT_CONSENT.calendar.version, at: FIXED_NOW });
    const renewed = (await t.svc.history(r.id)).find((h) => h.action === "consent_renewed")!;
    expect(renewed.detail).toMatchObject({ kinds: ["privacy"], from: { privacy: "privacy-v1-e9a3ffbc4293" } });
  });
});
