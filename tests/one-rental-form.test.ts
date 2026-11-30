import { describe, expect, it } from "vitest";
import { normalizePostalCode, validateApplication } from "../src/lib/validation";
import { loadOptions } from "../src/lib/config";
import { preferredSlotText, realEstateText } from "../src/lib/display";
import { dataToRaw } from "../src/lib/form";
import { approveInput, FIXED_NOW, sampleForm, setup } from "./helpers";

// feat/one-rental-form: 렌탈 신청 하나에 우편번호·이용 부동산(필수, 직접 신청 포함)·희망 시간대. 가상 값만 쓴다.
const opts = loadOptions();
const check = (over: Parameters<typeof sampleForm>[0]) => validateApplication(sampleForm(over), opts, FIXED_NOW);

describe("우편번호 (일본 7자리)", () => {
  it.each([
    ["5300001", "530-0001"],
    ["530-0001", "530-0001"],
    ["〒530-0001", "530-0001"],
    ["５３０－０００１", "530-0001"],
    [" 530 0001 ", "530-0001"],
    ["530ー0001", "530-0001"],
  ])("%s → %s", (input, want) => {
    expect(normalizePostalCode(input)).toBe(want);
    const r = check({ postalCode: input });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.postalCode).toBe(want);
  });

  it.each(["", "530-001", "53000012", "abc-defg", "530_0001"])("거절: %j", (input) => {
    const r = check({ postalCode: input });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.postalCode).toBeDefined();
  });
});

describe("이용 부동산 (필수, 직접 신청도 고를 수 있다)", () => {
  it("부동산을 통해 왔으면 이름이 필요하다", () => {
    const r = check({ realEstateVia: "agency", realEstateAgency: "  " });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.realEstateAgency).toMatch(/부동산/);
  });

  it("부동산 없이 직접 신청이면 이름은 저장하지 않는다", () => {
    const r = check({ realEstateVia: "direct", realEstateAgency: "남은 글자" });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.realEstateVia).toBe("direct");
      expect(r.value.realEstateAgency).toBe("");
    }
  });

  it.each([undefined, "", "other"])("고르지 않으면(%j) 거절", (via) => {
    const r = check({ realEstateVia: via });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.realEstateVia).toBeDefined();
  });

  it("200자를 넘는 이름은 거절", () => {
    const r = check({ realEstateAgency: "가".repeat(201) });
    expect(r.ok).toBe(false);
  });

  it("표시: 이름 / 직접 신청 / 예전의 빈 값은 전처럼 -", () => {
    expect(realEstateText({ realEstateVia: "agency", realEstateAgency: "가상부동산" })).toBe("가상부동산");
    expect(realEstateText({ realEstateVia: "direct", realEstateAgency: "" })).toBe("부동산 없이 직접 신청");
    expect(realEstateText({ realEstateVia: "", realEstateAgency: "" })).toBe("-");
  });
});

describe("희망 시간대 (8:00~13:00 / 13:00~19:00 / 상관없음)", () => {
  it.each(["am", "pm", "any"])("%s 통과", (slot) => {
    expect(check({ preferredTimeSlot: slot }).ok).toBe(true);
  });
  it.each([undefined, "", "eve"])("%j 거절", (slot) => {
    const r = check({ preferredTimeSlot: slot });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.preferredTimeSlot).toBeDefined();
  });
  it("표시", () => {
    expect(preferredSlotText(opts.timeSlots, "am")).toBe("오전 08:00~13:00 희망");
    expect(preferredSlotText(opts.timeSlots, "pm")).toBe("오후 13:00~19:00 희망");
    expect(preferredSlotText(opts.timeSlots, "any")).toBe("시간대 상관없음");
  });
});

describe("예전 신청 (새 칸이 생기기 전, jsonb 에 키가 없음)", () => {
  async function legacy() {
    const t = await setup();
    const res = await t.svc.submit(sampleForm({ name: "가상 예전", realEstateAgency: "가상옛부동산" }));
    if (!res.ok) throw new Error(res.message);
    // 이 브랜치 전의 저장 모양으로 되돌린다 (새 키를 jsonb 에서 뺀다)
    await t.db.query("update applications set data = data - 'postalCode' - 'realEstateVia' - 'preferredTimeSlot' where id = $1", [res.id]);
    return { ...t, id: res.id, token: res.token };
  }

  it("저장된 값은 그대로, 읽을 때만 기본값을 채운다 (관리 화면은 전과 같은 부동산 이름)", async () => {
    const { svc, db, id } = await legacy();
    const v = (await svc.getForAdmin(id))!;
    expect(v.data.postalCode).toBe("");
    expect(v.data.preferredTimeSlot).toBe("");
    expect(v.data.realEstateVia).toBe("agency");
    expect(realEstateText(v.data)).toBe("가상옛부동산");
    const [row] = await db.query<{ data: Record<string, unknown> }>("select data from applications where id = $1", [id]);
    expect(Object.keys(row.data)).not.toContain("postalCode");
  });

  it("부동산 이름이 비어 있던 예전 신청은 '-' 그대로", async () => {
    const { svc, db, id } = await legacy();
    await db.query(`update applications set data = jsonb_set(data, '{realEstateAgency}', '""') where id = $1`, [id]);
    const v = (await svc.getForAdmin(id))!;
    expect(v.data.realEstateVia).toBe("");
    expect(realEstateText(v.data)).toBe("-");
  });

  it("승인·캘린더·거절이 예전 신청에서도 돈다. 일정의 주소 줄은 전과 같다 (우편번호 없음)", async () => {
    const { svc, calendar, id } = await legacy();
    const ok = await svc.approve(id, approveInput());
    expect(ok.ok).toBe(true);
    const ev = calendar.events.get(id)!;
    expect(ev.description).toContain("주소: 東京都架空区サンプル町1-2-3");
    expect(ev.description).not.toContain("〒");
    const v = (await svc.getForAdmin(id))!;
    expect((await svc.reject(id, v.version, "가상 사유")).ok).toBe(true);
    expect(calendar.events.has(id)).toBe(false);
  });

  it("고객이 예전 신청을 고치면 새 칸을 채워야 하고, 채우면 바뀐 것으로 남는다", async () => {
    const { svc, id, token } = await legacy();
    const v = (await svc.getForAdmin(id))!;
    const raw = { ...dataToRaw(v.data), privacyConsent: "yes", calendarConsent: "yes", consentPrivacyVersion: sampleForm().consentPrivacyVersion, consentCalendarVersion: sampleForm().consentCalendarVersion };
    const bad = await svc.updateByCustomer(token, raw, v.version);
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(Object.keys(bad.errors ?? {})).toEqual(expect.arrayContaining(["postalCode", "preferredTimeSlot"]));
    const good = await svc.updateByCustomer(token, { ...raw, postalCode: "1000000", preferredTimeSlot: "pm" }, v.version);
    expect(good.ok).toBe(true);
    const changed = (await svc.history(id)).filter((h) => h.action === "changed").at(-1)!;
    expect(Object.keys((changed.detail as { changes: object }).changes).sort()).toEqual(["postalCode", "preferredTimeSlot"]);
  });
});

describe("새 신청: 캘린더 일정의 주소에 우편번호", () => {
  it("〒123-4567 주소 (이용 부동산은 일정에 넣지 않는다)", async () => {
    const { svc, calendar } = await setup();
    const res = await svc.submit(sampleForm({ postalCode: "1234567", realEstateAgency: "가상비밀부동산" }));
    if (!res.ok) throw new Error();
    await svc.approve(res.id, approveInput());
    const ev = calendar.events.get(res.id)!;
    expect(ev.description).toContain("주소: 〒123-4567 東京都架空区サンプル町1-2-3");
    expect(JSON.stringify(ev)).not.toContain("가상비밀부동산");
  });
});
