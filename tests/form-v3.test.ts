import { describe, expect, it, vi } from "vitest";
import { normalizePhone, PICK_DIRECT, PICK_OTHER, validateApplication, type RawForm } from "../src/lib/validation";
import { loadOptions } from "../src/lib/config";
import { contactText, elevatorText, realEstateText } from "../src/lib/display";
import { dataToRaw } from "../src/lib/form";
import { orderedErrors } from "../src/lib/field-labels";
import { addAgency, agencyNames, listAgencies, removeAgency } from "../src/lib/agencies";
import { FakePostalLookup, OffPostalLookup, parseZipcloud, PostalRateLimit, postalLookupFromEnv, ZipcloudLookup } from "../src/lib/postal";
import { HEADER, rowFor } from "../src/lib/sheets/sync";
import { approveInput, FIXED_NOW, sampleForm, setup } from "./helpers";

// feat/form-v3: 우편번호 → 주소, 오토록, 부동산 드롭다운, 카카오톡 ID(필수)·전화(선택), 기본 가전 고정, 오류 목록. 가상 값만 쓴다.
const opts = loadOptions();
const AGENCIES = ["가상부동산 우메다점", "샘플하우징"];
const check = (over: Partial<RawForm>, agencies: string[] = AGENCIES) => validateApplication(sampleForm(over), opts, FIXED_NOW, undefined, agencies);
const newForm = (over: Partial<RawForm> = {}) => {
  const f = sampleForm(over);
  // 새 화면이 보내는 모양: 드롭다운(realEstatePick) + 기타일 때만 이름
  delete f.realEstateVia;
  return f;
};

describe("카카오톡 ID (필수) · 전화번호 (선택)", () => {
  it("카카오톡 ID 가 없으면 거절 (새 신청)", () => {
    for (const k of [undefined, "", "   "]) {
      const r = check({ kakaoId: k });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.errors.kakaoId).toMatch(/카카오톡 ID/);
    }
  });

  it.each(["demo_user.01", "ab", "A-b_c.d", "x".repeat(30)])("통과: %s", (id) => {
    const r = check({ kakaoId: ` ${id} ` });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.kakaoId).toBe(id);
  });

  it.each(["a", "홍길동", "kakao id", "@demo", "x".repeat(31), "<script>"])("거절: %j", (id) => {
    const r = check({ kakaoId: id });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.kakaoId).toBeDefined();
  });

  it("전화번호는 비워도 된다", () => {
    const r = check({ phone: "" });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.phone).toBe("");
  });

  it.each([
    ["090-1234-5678", "090-1234-5678"],
    ["０９０－１２３４－５６７８", "090-1234-5678"],
    ["+82 10 1234 5678", "+82 10 1234 5678"],
    ["03(1234)5678", "03(1234)5678"],
  ])("전화번호 정리: %s → %s", (input, want) => {
    expect(normalizePhone(input)).toBe(want);
    const r = check({ phone: input });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.phone).toBe(want);
  });

  it.each(["12345", "090-1234-5678 내선", "abc", "1".repeat(16), "09+0123456789"])("전화번호 거절: %j", (p) => {
    const r = check({ phone: p });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.phone).toBeDefined();
  });

  it("새 신청에는 예전 '연락처' 칸을 저장하지 않는다 (보내도 무시)", () => {
    const r = check({ contact: "보낸 값" });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.contact).toBe("");
  });
});

describe("오토록 (필수: 있음 / 없음 / 잘 모름)", () => {
  it.each(["yes", "no", "unknown"])("%s 통과", (v) => {
    const r = check({ autoLock: v });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.autoLock).toBe(v);
  });
  it.each([undefined, "", "maybe"])("%j 거절", (v) => {
    const r = check({ autoLock: v });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.autoLock).toBeDefined();
  });
});

describe("이용 부동산 드롭다운 (목록 / 기타 / 직접 신청)", () => {
  it("목록의 부동산을 고르면 그 이름으로 저장", () => {
    const r = validateApplication(newForm({ realEstatePick: "샘플하우징", realEstateAgency: "" }), opts, FIXED_NOW, undefined, AGENCIES);
    expect(r.ok).toBe(true);
    if (r.ok) expect([r.value.realEstateVia, r.value.realEstateAgency]).toEqual(["agency", "샘플하우징"]);
  });

  it("목록에 없는 이름을 보내면 거절 (꾸민 값·지워진 부동산)", () => {
    const r = validateApplication(newForm({ realEstatePick: "없는부동산" }), opts, FIXED_NOW, undefined, AGENCIES);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.realEstateVia).toMatch(/다시 골라/);
  });

  it("기타는 이름이 필요하고, 적은 이름을 저장", () => {
    const empty = validateApplication(newForm({ realEstatePick: PICK_OTHER, realEstateAgency: " " }), opts, FIXED_NOW, undefined, AGENCIES);
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.errors.realEstateAgency).toBeDefined();
    const ok = validateApplication(newForm({ realEstatePick: PICK_OTHER, realEstateAgency: "가상 기타부동산" }), opts, FIXED_NOW, undefined, AGENCIES);
    expect(ok.ok).toBe(true);
    if (ok.ok) expect([ok.value.realEstateVia, ok.value.realEstateAgency]).toEqual(["agency", "가상 기타부동산"]);
  });

  it("직접 신청은 이름을 버린다", () => {
    const r = validateApplication(newForm({ realEstatePick: PICK_DIRECT, realEstateAgency: "남은 글자" }), opts, FIXED_NOW, undefined, []);
    expect(r.ok).toBe(true);
    if (r.ok) expect([r.value.realEstateVia, r.value.realEstateAgency]).toEqual(["direct", ""]);
  });

  it("고르지 않으면 거절. 목록이 비어 있어도 기타·직접은 된다", () => {
    const r = validateApplication(newForm({ realEstatePick: "" }), opts, FIXED_NOW, undefined, []);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.realEstateVia).toBeDefined();
    expect(validateApplication(newForm({ realEstatePick: PICK_OTHER, realEstateAgency: "가상" }), opts, FIXED_NOW, undefined, []).ok).toBe(true);
  });

  it("목록 관리: 더하기·겹침·빈 이름·긴 이름·__ 로 시작·지우기", async () => {
    const { db } = await setup();
    // fix/partner-agents: 처음 목록은 제휴 부동산 7곳 (tests/partner-agencies.test.ts). 여기서는 대표의 더하기·지우기만 본다
    await db.query("delete from real_estate_agencies");
    expect(await agencyNames(db)).toEqual([]);
    expect(await addAgency(db, "  가상부동산\t우메다점 ")).toEqual({ ok: true });
    expect(await addAgency(db, "샘플하우징")).toEqual({ ok: true });
    expect((await addAgency(db, "샘플하우징")).ok).toBe(false);
    expect((await addAgency(db, "   ")).ok).toBe(false);
    expect((await addAgency(db, "가".repeat(101))).ok).toBe(false);
    expect((await addAgency(db, "__other__")).ok).toBe(false);
    expect(await agencyNames(db)).toEqual(["가상부동산 우메다점", "샘플하우징"]);
    const [first] = await listAgencies(db);
    expect(await removeAgency(db, first.id)).toEqual({ ok: true });
    expect((await removeAgency(db, first.id)).ok).toBe(false);
    expect((await removeAgency(db, Number.NaN)).ok).toBe(false);
    expect(await agencyNames(db)).toEqual(["샘플하우징"]);
  });

  it("서비스: 대표의 목록을 읽어 검사한다. 목록에서 지워도 들어온 신청의 이름은 남는다", async () => {
    const { db, svc } = await setup();
    await db.query("delete from real_estate_agencies");
    await addAgency(db, "샘플하우징");
    const bad = await svc.submit(newForm({ realEstatePick: "가상부동산 우메다점" }));
    expect(bad.ok).toBe(false);
    const res = await svc.submit(newForm({ realEstatePick: "샘플하우징" }));
    if (!res.ok) throw new Error(res.message);
    const [a] = await listAgencies(db);
    await removeAgency(db, a.id);
    const v = (await svc.getForAdmin(res.id))!;
    expect(realEstateText(v.data)).toBe("샘플하우징");
  });
});

describe("기본 가전은 1~4개 고른다 (fix/faq-prices: 4개 고정에서 바뀜)", () => {
  it("서비스로 저장할 때 고른 것만 (40L 포함). 0개는 저장하지 않는다", async () => {
    const { svc } = await setup();
    const res = await svc.submit(sampleForm({ basicAppliances: ["washer", "fridge_onedoor_40"] }));
    if (!res.ok) throw new Error(res.message);
    const v = (await svc.getForAdmin(res.id))!;
    expect(v.data.basicAppliances).toEqual(["washer", "fridge_onedoor_40"]);
    const none = await svc.submit(sampleForm({ basicAppliances: [] }));
    expect(none.ok).toBe(false);
  });
});

describe("예전 신청 (form-v3 전: 연락처 한 칸·오토록 없음·부동산 자유 입력)", () => {
  async function legacy() {
    const t = await setup();
    const res = await t.svc.submit(sampleForm({ realEstateVia: "agency", realEstateAgency: "가상옛부동산", basicAppliances: ["washer"] }));
    if (!res.ok) throw new Error(res.message);
    // form-v3 전의 모양: 키를 지우고 연락처 한 칸, 기본 가전 1개
    await t.db.query(
      `update applications set data = (data - 'kakaoId' - 'phone' - 'autoLock') || '{"contact":"kakao: legacy_demo_01","basicAppliances":["washer"]}'::jsonb where id = $1`,
      [res.id],
    );
    return { ...t, id: res.id, token: res.token };
  }

  it("읽을 때 새 칸은 비어 있고, 관리·시트에는 예전 연락처가 전처럼 보인다", async () => {
    const { svc, id } = await legacy();
    const v = (await svc.getForAdmin(id))!;
    expect([v.data.kakaoId, v.data.phone, v.data.autoLock]).toEqual(["", "", ""]);
    expect(contactText(v.data)).toBe("kakao: legacy_demo_01");
    expect(elevatorText(v.data)).toBe("있음");
    const row = rowFor(v, opts);
    expect(row[HEADER.indexOf("연락처")]).toBe("kakao: legacy_demo_01");
    expect(row[HEADER.indexOf("엘리베이터")]).toBe("있음");
    expect(row[HEADER.indexOf("이용 부동산")]).toBe("가상옛부동산");
  });

  it("승인·캘린더가 돈다 (오토록 줄은 없다)", async () => {
    const { svc, calendar, id } = await legacy();
    expect((await svc.approve(id, approveInput())).ok).toBe(true);
    expect(calendar.events.get(id)!.description).not.toContain("오토록");
  });

  it("고객이 고칠 때 카카오톡 ID·오토록이 비어도 저장되고, 예전 연락처는 남는다", async () => {
    const { svc, id, token } = await legacy();
    const v = (await svc.getForAdmin(id))!;
    const consent = { privacyConsent: "yes", calendarConsent: "yes", consentPrivacyVersion: sampleForm().consentPrivacyVersion, consentCalendarVersion: sampleForm().consentCalendarVersion };
    // 새 화면이 보내는 모양: 드롭다운은 '기타' + 예전 이름 (목록에 없으므로)
    const raw: RawForm = { ...dataToRaw(v.data), ...consent, roomNumber: "202", realEstatePick: PICK_OTHER };
    delete raw.realEstateVia;
    delete raw.preferredTimeSlot;
    const ok = await svc.updateByCustomer(token, raw, v.version);
    expect(ok.ok).toBe(true);
    const after = (await svc.getForAdmin(id))!;
    expect(after.data.contact).toBe("kakao: legacy_demo_01");
    expect(after.data.kakaoId).toBe("");
    expect(after.data.realEstateAgency).toBe("가상옛부동산");
    expect(after.data.roomNumber).toBe("202");
    // 기본 가전은 저장된 것(1개) 그대로 (fix/faq-prices: 이제 1~4개를 고르므로 4가지로 맞추지 않는다)
    expect(after.data.basicAppliances).toEqual(["washer"]);
  });

  it("예전 신청이라도 적은 카카오톡 ID 는 검사하고, 적으면 연락처에 함께 보인다", async () => {
    const { svc, id, token } = await legacy();
    const v = (await svc.getForAdmin(id))!;
    const consent = { privacyConsent: "yes", calendarConsent: "yes", consentPrivacyVersion: sampleForm().consentPrivacyVersion, consentCalendarVersion: sampleForm().consentCalendarVersion };
    const bad = await svc.updateByCustomer(token, { ...dataToRaw(v.data), ...consent, kakaoId: "홍 길동" }, v.version);
    expect(bad.ok).toBe(false);
    const ok = await svc.updateByCustomer(token, { ...dataToRaw(v.data), ...consent, kakaoId: "new_demo_02", autoLock: "unknown" }, v.version);
    expect(ok.ok).toBe(true);
    const after = (await svc.getForAdmin(id))!;
    expect(contactText(after.data)).toBe("카카오톡 ID: new_demo_02 / 예전 연락처: kakao: legacy_demo_01");
    expect(elevatorText(after.data)).toBe("있음, 오토록 모름");
  });
});

describe("시트: 열을 늘리지 않고 기존 칸에 함께 (본번 시트의 머리글 그대로)", () => {
  it("form-v3 는 머리글을 늘리지 않았다 (37개 + 나중의 견적 열 2개 + 렌탈 기간 1개만, 모두 addable)", () => {
    // feat/kakao-flow 가 오른쪽 끝에 8열(신청 번호·입금·납품·카카오 연결, 모두 addable)을 더했다. form-v3 의 40열은 그대로
    // feat/confirm-flow 2차가 오른쪽 끝에 4열(층·주차·현관 비밀번호·회수일, 모두 addable)을 더했다
    expect(HEADER).toHaveLength(52);
    expect(HEADER.slice(37, 40)).toEqual(["견적 상태", "견적 합계 (세금 포함)", "렌탈 기간"]);
    expect(HEADER).toContain("연락처");
    expect(HEADER).toContain("엘리베이터");
    expect(HEADER.slice(0, 40).some((h) => /카카오|오토록|전화/.test(h))).toBe(false);
  });

  it("새 신청: 연락처 = 카카오톡 ID / 전화, 엘리베이터 = 있음, 오토록 있음", async () => {
    const { svc } = await setup();
    const res = await svc.submit(sampleForm({ kakaoId: "demo_user_03", phone: "090-0000-0003", autoLock: "yes" }));
    if (!res.ok) throw new Error(res.message);
    const row = rowFor((await svc.getForAdmin(res.id))!, opts);
    expect(row[HEADER.indexOf("연락처")]).toBe("카카오톡 ID: demo_user_03 / 전화: 090-0000-0003");
    expect(row[HEADER.indexOf("엘리베이터")]).toBe("있음, 오토록 있음");
  });
});

describe("오류 목록 (화면 순서)", () => {
  it("폼의 위에서부터 차례로, 이름과 함께", () => {
    const r = validateApplication(newForm({ name: "", kakaoId: "", autoLock: "", realEstatePick: "", privacyConsent: "" }), opts, FIXED_NOW, undefined, []);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    const list = orderedErrors(r.errors);
    expect(list.map((x) => x.key)).toEqual(["name", "autoLock", "realEstateVia", "kakaoId", "privacyConsent"]);
    expect(list[0].label).toBe("이름");
    expect(list.find((x) => x.key === "kakaoId")!.label).toBe("카카오톡 ID");
  });
});

describe("우편번호 → 주소 (zipcloud 를 서버에서)", () => {
  const okBody = { status: 200, message: null, results: [{ address1: "大阪府", address2: "大阪市北区", address3: "梅田", zipcode: "5300001" }] };
  const res = (body: unknown, status = 200) => ({ ok: status === 200, status, json: async () => body });

  it("성공: 숫자 7자리만 밖으로 보내고 도·시·동네를 돌려준다", async () => {
    const fetch = vi.fn(async () => res(okBody));
    const z = new ZipcloudLookup({ fetch });
    expect(await z.lookup("530-0001")).toEqual({ ok: true, addresses: [{ prefecture: "大阪府", city: "大阪市北区", town: "梅田" }] });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect((fetch.mock.calls[0] as unknown[])[0]).toBe("https://zipcloud.ibsnet.co.jp/api/search?zipcode=5300001");
  });

  it("같은 번호는 잠시 기억한다 (다시 묻지 않음)", async () => {
    const fetch = vi.fn(async () => res(okBody));
    const z = new ZipcloudLookup({ fetch });
    await z.lookup("5300001");
    await z.lookup("530-0001");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("못 찾음: results 가 null", async () => {
    const z = new ZipcloudLookup({ fetch: async () => res({ status: 200, results: null }) });
    expect(await z.lookup("0000000")).toEqual({ ok: false, reason: "NOT_FOUND" });
  });

  it("실패: HTTP 오류·연결 실패·이상한 모양·시간 초과는 UNAVAILABLE", async () => {
    expect(await new ZipcloudLookup({ fetch: async () => res({}, 500) }).lookup("5300001")).toEqual({ ok: false, reason: "UNAVAILABLE" });
    expect(
      await new ZipcloudLookup({
        fetch: async () => {
          throw new Error("ECONNREFUSED");
        },
      }).lookup("5300001"),
    ).toEqual({ ok: false, reason: "UNAVAILABLE" });
    expect(await new ZipcloudLookup({ fetch: async () => res({ status: 400, message: "bad" }) }).lookup("5300001")).toEqual({ ok: false, reason: "UNAVAILABLE" });
    const slow = new ZipcloudLookup({
      timeoutMs: 20,
      fetch: (_u, init) => new Promise((_, rej) => init.signal.addEventListener("abort", () => rej(new Error("aborted")))),
    });
    expect(await slow.lookup("5300001")).toEqual({ ok: false, reason: "UNAVAILABLE" });
  });

  it("틀린 번호는 밖에 묻지 않는다", async () => {
    const fetch = vi.fn(async () => res(okBody));
    const z = new ZipcloudLookup({ fetch });
    for (const c of ["", "530-001", "〒530-0001", "5300001&x=1", "abc"]) expect(await z.lookup(c)).toEqual({ ok: false, reason: "INVALID" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("응답의 글자를 정리한다 (제어 문자 제거, 너무 긴 값·문자 아닌 값은 버림)", () => {
    expect(parseZipcloud({ status: 200, results: [{ address1: "東京都\u0007", address2: "千代田区", address3: "" }] })).toEqual([{ prefecture: "東京都", city: "千代田区", town: "" }]);
    expect(parseZipcloud({ status: 200, results: [{ address1: "x".repeat(61), address2: "a", address3: "b" }] })).toBeNull();
    expect(parseZipcloud({ status: 200, results: [{ address1: 1, address2: "a", address3: "b" }] })).toBeNull();
    expect(parseZipcloud("<html>")).toBeNull();
  });

  it("시험용·끔 (POSTAL_PROVIDER)", async () => {
    const f = new FakePostalLookup();
    expect((await f.lookup("530-0001")).ok).toBe(true);
    expect(await f.lookup("999-9999")).toEqual({ ok: false, reason: "UNAVAILABLE" });
    expect(await f.lookup("123-4567")).toEqual({ ok: false, reason: "NOT_FOUND" });
    expect(await new OffPostalLookup().lookup("530-0001")).toEqual({ ok: false, reason: "UNAVAILABLE" });
    expect(postalLookupFromEnv({})).toBeInstanceOf(ZipcloudLookup);
    expect(postalLookupFromEnv({ POSTAL_PROVIDER: "fake" })).toBeInstanceOf(FakePostalLookup);
    expect(() => postalLookupFromEnv({ POSTAL_PROVIDER: "http://evil" })).toThrow(/POSTAL_PROVIDER/);
  });

  it("같은 곳에서 너무 많이 묻지 못한다 (곳마다·전체)", () => {
    const lim = new PostalRateLimit(3, 5, 60_000);
    const t = 1_000_000;
    expect([1, 2, 3, 4].map(() => lim.allow("a", t))).toEqual([true, true, true, false]);
    expect(lim.allow("b", t)).toBe(true);
    expect(lim.allow("c", t)).toBe(true);
    expect(lim.allow("d", t)).toBe(false); // 전체 5
    expect(lim.allow("a", t + 61_000)).toBe(true); // 시간이 지나면 다시
  });
});
