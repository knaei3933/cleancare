import { afterEach, describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { migrate } from "../src/lib/db";
import { addAgency, AGENCY_NAME_MAX, agencyNames, listAgencies, partnerNames, removeAgency, setAgencyPartner } from "../src/lib/agencies";
import { baseTierOf, PARTNER_AGENCIES, PARTNER_AGENCIES_SEED_KEY, PARTNER_FLAG_SEED_KEY } from "../src/lib/partner-agencies";
import { DEFAULT_PRICES, loadPrices, parsePriceForm, readPriceField, savePrices, termPrices } from "../src/lib/estimate";
import { formPricingOf } from "../src/lib/form-pricing";
import { PICK_DIRECT, PICK_OTHER, validateApplication, type RawForm } from "../src/lib/validation";
import { realEstateText } from "../src/lib/display";
import { loadOptions } from "../src/lib/config";
import { faqEntries, selectFaqReply, SELECT_MARKER } from "../src/lib/ai/faq-select";
import { faqPathFromEnv, fillFaq, loadFaq } from "../src/lib/ai/knowledge";
import { HANDOFF_TEXT } from "../src/lib/ai/policy";
import { startFakeLlm, type FakeRequest } from "./fake-llm";
import { BasePriceHint, RealEstate } from "../app/components/ApplicationForm";
import { FIXED_NOW, sampleForm, setup } from "./helpers";
import { dataToRaw } from "../src/lib/form";

// fix/partner-agents: 대표가 보낸 제휴 부동산 7곳 (12/02) + 기타 (직접 입력) + 부동산 없이 직접 신청. 가상 값만 쓴다.
const SEVEN = ["타이코부동산", "MK부동산", "하우버부동산", "아주르부동산", "민트부동산", "상선부동산", "데자이아부동산"];
const opts = loadOptions();
const newForm = (over: Partial<RawForm> = {}) => {
  const f = sampleForm(over);
  delete f.realEstateVia; // 새 화면의 모양: 드롭다운(realEstatePick) + 기타일 때만 이름
  return f;
};

describe("제휴 부동산 목록 (데이터 파일 한 곳)", () => {
  it("7곳이 대표가 보낸 순서 그대로", () => {
    expect([...PARTNER_AGENCIES]).toEqual(SEVEN);
  });

  it("회사 이름만 (전화·URL·카카오 ID·메일 같은 연락처가 없다)", () => {
    for (const n of PARTNER_AGENCIES) {
      expect(n).toMatch(/^[A-Za-z가-힣]+부동산$/);
      expect(n).not.toMatch(/\d|https?:|@|www\.|kakao/i);
    }
  });
});

describe("migrate: 제휴 부동산을 한 번만 넣는다", () => {
  it("새 DB: 7곳이 이 순서로 들어가고, 모두 제휴 표시", async () => {
    const { db } = await setup();
    expect(await agencyNames(db)).toEqual(SEVEN);
    expect(await partnerNames(db)).toEqual(SEVEN);
  });

  it("두 번·세 번 돌려도 행이 늘지 않는다", async () => {
    const { db } = await setup();
    await migrate(db);
    await migrate(db);
    expect(await agencyNames(db)).toEqual(SEVEN);
    const [{ n }] = await db.query<{ n: number }>("select count(*)::int as n from app_seeds where key = any($1::text[])", [[PARTNER_AGENCIES_SEED_KEY, PARTNER_FLAG_SEED_KEY]]);
    expect(n).toBe(2);
  });

  it("예전 DB (대표가 넣은 행이 있음): 같은 이름은 더하지 않고, 다른 행은 남기고, 7곳은 맨 앞에 이 순서로", async () => {
    const { db } = await setup();
    // 이 기능 전의 모양: 표시 없음, 대표가 넣은 행만 (7곳 중 하나와 같은 이름 포함)
    await db.query("delete from app_seeds");
    await db.query("delete from real_estate_agencies");
    await db.query("alter table real_estate_agencies drop column is_partner");
    await db.query("alter table real_estate_agencies add column is_partner boolean not null default false"); // 열이 새로 생긴 모양
    await addAgency(db, "가상하우징 우메다점");
    await addAgency(db, "민트부동산");
    await addAgency(db, "샘플부동산");
    const before = await listAgencies(db);
    const mintId = before.find((a) => a.name === "민트부동산")!.id;

    await migrate(db);
    const after = await listAgencies(db);
    expect(after.map((a) => a.name)).toEqual([...SEVEN, "가상하우징 우메다점", "샘플부동산"]);
    expect(after.filter((a) => a.name === "민트부동산")).toEqual([{ id: mintId, name: "민트부동산", partner: true }]);
    // 제휴 표시: 7곳의 이름만 (예전에 넣은 같은 이름 포함), 다른 행은 비제휴
    expect(after.filter((a) => a.partner).map((a) => a.name)).toEqual(SEVEN);
    expect(after.filter((a) => !a.partner).map((a) => a.name)).toEqual(["가상하우징 우메다점", "샘플부동산"]);
    for (const old of before) expect(after.some((a) => a.id === old.id && a.name === old.name)).toBe(true);

    await migrate(db);
    expect(await listAgencies(db)).toEqual(after);
  });

  it("대표가 관리 화면에서 지운 제휴 부동산은 다시 시작해도 돌아오지 않는다. 새로 넣은 이름은 맨 뒤", async () => {
    const { db } = await setup();
    const tycho = (await listAgencies(db))[0];
    expect(await removeAgency(db, tycho.id)).toEqual({ ok: true });
    expect(await addAgency(db, "가상하우징 난바점")).toEqual({ ok: true });
    await migrate(db);
    expect(await agencyNames(db)).toEqual([...SEVEN.slice(1), "가상하우징 난바점"]);
  });

  it("대표가 바꾼 제휴 표시는 다시 시작해도 그대로. 새로 넣을 때 제휴로 넣을 수 있다", async () => {
    const { db } = await setup();
    const [first] = await listAgencies(db);
    expect(await setAgencyPartner(db, first.id, false)).toEqual({ ok: true });
    expect(await addAgency(db, "가상하우징 난바점", true)).toEqual({ ok: true });
    expect(await addAgency(db, "가상하우징 교토점")).toEqual({ ok: true });
    await migrate(db);
    expect(await partnerNames(db)).toEqual([...SEVEN.slice(1), "가상하우징 난바점"]);
    expect((await setAgencyPartner(db, 999999, true)).ok).toBe(false);
    expect((await setAgencyPartner(db, Number.NaN, true)).ok).toBe(false);
  });
});

describe("신청 검사 (서버)", () => {
  it.each(SEVEN)("목록의 %s 를 고르면 그 이름으로 저장", async (name) => {
    const { svc } = await setup();
    const res = await svc.submit(newForm({ realEstatePick: name, realEstateAgency: "남은 글자" }));
    if (!res.ok) throw new Error(res.message);
    const v = (await svc.getForAdmin(res.id))!;
    expect([v.data.realEstateVia, v.data.realEstateAgency]).toEqual(["agency", name]);
    expect(realEstateText(v.data)).toBe(name);
  });

  it("기타 + 이름: 적은 이름으로 저장 (앞뒤 빈칸은 뗀다)", () => {
    const r = validateApplication(newForm({ realEstatePick: PICK_OTHER, realEstateAgency: "  가상 기타부동산 " }), opts, FIXED_NOW, undefined, SEVEN);
    expect(r.ok).toBe(true);
    if (r.ok) expect([r.value.realEstateVia, r.value.realEstateAgency]).toEqual(["agency", "가상 기타부동산"]);
  });

  it.each([undefined, "", "   "])("기타인데 이름이 비면 (%j) 거절", (name) => {
    const r = validateApplication(newForm({ realEstatePick: PICK_OTHER, realEstateAgency: name }), opts, FIXED_NOW, undefined, SEVEN);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.realEstateAgency).toBe("이용하신 부동산의 이름을 적어 주세요.");
  });

  it("목록에 없는 이름을 드롭다운 값으로 보내면 거절 (꾸민 값)", () => {
    const r = validateApplication(newForm({ realEstatePick: "없는부동산" }), opts, FIXED_NOW, undefined, SEVEN);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.realEstateVia).toBeDefined();
  });

  it("부동산 없이 직접 신청은 그대로 된다", () => {
    const r = validateApplication(newForm({ realEstatePick: PICK_DIRECT }), opts, FIXED_NOW, undefined, SEVEN);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.realEstateVia).toBe("direct");
  });

  it("예전 신청의 목록에 없는 이름은 관리 화면에 그대로 보인다", async () => {
    const { svc } = await setup();
    const res = await svc.submit(sampleForm({ realEstateVia: "agency", realEstateAgency: "가상옛부동산" }));
    if (!res.ok) throw new Error(res.message);
    expect(realEstateText((await svc.getForAdmin(res.id))!.data)).toBe("가상옛부동산");
  });
});

describe("신청서의 드롭다운 (RealEstate)", () => {
  const ALL = [...SEVEN, "가상하우징 우메다점"];
  const render = (pick: string, otherName = "", partners: string[] | undefined = SEVEN) =>
    renderToStaticMarkup(createElement(RealEstate, { agencies: ALL, partners, pick, setPick: () => {}, otherName }));
  const optionValues = (html: string) => [...html.matchAll(/<option[^>]*value="([^"]*)"/g)].map((m) => m[1]);

  it("골라 주세요 → 제휴 7곳 (이 순서) → 그 밖의 부동산 → 기타 (직접 입력) → 부동산 없이 직접 신청 (맨 끝)", () => {
    const html = render("");
    expect(optionValues(html)).toEqual(["", ...SEVEN, "가상하우징 우메다점", PICK_OTHER, PICK_DIRECT]);
    const group = (label: string) => optionValues(new RegExp(`<optgroup label="${label}">(.*?)</optgroup>`).exec(html)?.[1] ?? "");
    expect(group("제휴 부동산")).toEqual(SEVEN);
    expect(group("그 밖의 부동산")).toEqual(["가상하우징 우메다점"]);
    expect(html).toContain(">기타 (직접 입력)</option>");
    expect(html).toMatch(/>부동산 없이 직접 신청<\/option><\/select>/);
  });

  it("이름 칸은 기타일 때만 나오고, 필수", () => {
    for (const p of ["", SEVEN[0], PICK_DIRECT]) expect(render(p)).not.toContain('name="realEstateAgency"');
    const html = render(PICK_OTHER, "가상옛부동산");
    const input = /<input[^>]*name="realEstateAgency"[^>]*>/.exec(html)?.[0] ?? "";
    expect(input).toMatch(/\brequired\b/);
    expect(html).toContain('value="가상옛부동산"');
  });
});

describe("견적 초안의 기본 요금: 제휴 부동산이면 제휴 (대표의 결정 2026-12-02)", () => {
  /** 신청 → 대표가 보는 초안의 첫 줄 (기본 요금). 값은 가격 설정에서 */
  async function draftBase(pick: string, discount: "yes" | "no", term = "1y", other = "") {
    const t = await setup();
    const res = await t.svc.submit(newForm({ realEstatePick: pick, realEstateAgency: other, wantsDiscount: discount, rentalTerm: term }));
    if (!res.ok) throw new Error(res.message);
    const d = (await t.svc.draftEstimateFor(res.id))!;
    return { ...t, id: res.id, tier: d.tier, amount: d.lines[0].amount };
  }

  it.each(SEVEN)("%s: 후기 없음 → 제휴 40,000 / 후기 희망 → 제휴＋후기 38,000", async (name) => {
    expect(await draftBase(name, "no")).toMatchObject({ tier: "affiliate", amount: 40000 });
    expect(await draftBase(name, "yes")).toMatchObject({ tier: "affiliate_review", amount: 38000 });
  });

  it.each([
    ["기타 (직접 입력)", PICK_OTHER, "가상 기타부동산"],
    ["부동산 없이 직접 신청", PICK_DIRECT, ""],
  ])("%s: 후기를 희망해도 비제휴 45,000 (후기 할인은 제휴 고객만)", async (_, pick, other) => {
    expect(await draftBase(pick, "no", "1y", other)).toMatchObject({ tier: "non_affiliate", amount: 45000 });
    expect(await draftBase(pick, "yes", "1y", other)).toMatchObject({ tier: "non_affiliate", amount: 45000 });
  });

  it("제휴 표시가 없는 목록의 부동산은 비제휴. 대표가 표시를 바꾸면 아직 보내지 않은 초안부터 제휴", async () => {
    const t = await draftBase(SEVEN[0], "no");
    await addAgency(t.db, "가상하우징 우메다점");
    const res = await t.svc.submit(newForm({ realEstatePick: "가상하우징 우메다점", wantsDiscount: "yes" }));
    if (!res.ok) throw new Error(res.message);
    expect((await t.svc.draftEstimateFor(res.id))!.tier).toBe("non_affiliate");
    const row = (await listAgencies(t.db)).find((a) => a.name === "가상하우징 우메다점")!;
    await setAgencyPartner(t.db, row.id, true);
    const after = (await t.svc.draftEstimateFor(res.id))!;
    expect([after.tier, after.lines[0].amount]).toEqual(["affiliate_review", 38000]);
  });

  it("값은 가격 설정에서 (대표가 /admin/prices 에서 바꾸면 초안도 바뀐다)", async () => {
    const t = await draftBase(SEVEN[1], "no");
    const f = parsePriceForm((k) => (k === "term.1y.base.affiliate" ? "41,000" : String(readPriceField(DEFAULT_PRICES, k) ?? "")), opts);
    if (!f.ok) throw new Error("price form");
    await savePrices(t.db, f.value);
    expect((await t.svc.draftEstimateFor(t.id))!.lines[0].amount).toBe(41000);
  });

  it("2년: 종류만 고르고 값은 termPrices (2년의 계산은 바꾸지 않는다)", async () => {
    const t = await draftBase(SEVEN[2], "no", "2y");
    expect(t.tier).toBe("affiliate");
    expect(t.amount).toBe(termPrices(await loadPrices(t.db), "2y").base.affiliate ?? 0);
  });

  it("보낸 견적은 표시를 바꿔도 그대로 (초안만 바뀐다)", async () => {
    const t = await draftBase(SEVEN[3], "no");
    const draft = (await t.svc.draftEstimateFor(t.id))!;
    const saved = await t.svc.saveEstimate(t.id, 0, { tier: draft.tier, lines: draft.lines.map((l) => ({ label: l.label, amount: l.amount })) });
    expect(saved.ok).toBe(true);
    const row = (await listAgencies(t.db)).find((a) => a.name === SEVEN[3])!;
    await setAgencyPartner(t.db, row.id, false);
    const v = (await t.svc.getForAdmin(t.id))!;
    expect(v.estimate).toMatchObject({ tier: "affiliate", subtotal: 40000 });
    expect((await t.svc.draftEstimateFor(t.id))!.tier).toBe("non_affiliate");
  });

  it("baseTierOf: 직접·기록 없음·표시 없음은 비제휴", () => {
    const P = ["가상제휴"];
    expect(baseTierOf({ realEstateVia: "agency", realEstateAgency: "가상제휴", wantsDiscount: false }, P)).toBe("affiliate");
    expect(baseTierOf({ realEstateVia: "agency", realEstateAgency: "가상제휴", wantsDiscount: true }, P)).toBe("affiliate_review");
    expect(baseTierOf({ realEstateVia: "direct", realEstateAgency: "가상제휴", wantsDiscount: true }, P)).toBe("non_affiliate");
    expect(baseTierOf({ realEstateVia: "", realEstateAgency: "", wantsDiscount: true }, P)).toBe("non_affiliate");
    expect(baseTierOf({ realEstateVia: "agency", realEstateAgency: "가상기타", wantsDiscount: true }, P)).toBe("non_affiliate");
  });
});

describe("신청서의 기본 요금 안내 (BasePriceHint): 초안과 같은 값", () => {
  const pricing = formPricingOf(
    SEVEN.map((name, i) => ({ id: i + 1, name, partner: true })).concat([{ id: 99, name: "가상하우징 우메다점", partner: false }]),
    DEFAULT_PRICES,
    opts,
  );
  const render = (pick: string, wantsDiscount: boolean, term = "1y") =>
    renderToStaticMarkup(createElement(BasePriceHint, { pricing, pick, term, wantsDiscount, terms: opts.rentalTerms }));

  it.each([
    [SEVEN[0], false, "제휴 부동산 40,000엔"],
    [SEVEN[0], true, "제휴 부동산＋후기 38,000엔"],
    ["가상하우징 우메다점", true, "비제휴 45,000엔"],
    [PICK_OTHER, true, "비제휴 45,000엔"],
    [PICK_DIRECT, false, "비제휴 45,000엔"],
  ] as const)("%s · 후기 %s → %s", (pick, disc, want) => {
    const html = render(pick, disc);
    expect(html).toContain(`<b>${want}</b>`);
    if (disc && !want.startsWith("제휴")) expect(html).toContain("후기 할인이 적용되지 않습니다");
  });

  it("고르기 전에는 세 종류를 모두, 2년은 termPrices 의 값", () => {
    expect(render("", false)).toContain("비제휴 45,000엔, 제휴 부동산 40,000엔, 제휴 부동산＋후기 38,000엔");
    const two = termPrices(DEFAULT_PRICES, "2y").base.affiliate;
    expect(render(SEVEN[0], false, "2y")).toContain(two === null ? "상담" : `${two.toLocaleString("ja-JP")}엔`);
  });
});

describe("이름 정리 (REVIEW-partner-agents L2·L3)", () => {
  it.each(["\u200B", "\u200B\u200B ", "\uFEFF", "\u202E"])("기타 이름이 보이지 않는 글자뿐 (%j) 이면 거절", (name) => {
    const r = validateApplication(newForm({ realEstatePick: PICK_OTHER, realEstateAgency: name }), opts, FIXED_NOW, undefined, SEVEN);
    expect(r.ok).toBe(false);
  });

  it("목록에 넣는 이름도 보이지 않는 글자뿐이면 거절, 섞여 있으면 뺀다", async () => {
    const { db } = await setup();
    expect((await addAgency(db, "\u200B")).ok).toBe(false);
    expect(await addAgency(db, "가상\u200B하우징")).toEqual({ ok: true });
    expect(await agencyNames(db)).toContain("가상하우징");
  });

  it(`기타 이름의 길이는 목록과 같이 ${AGENCY_NAME_MAX}자까지. 예전 신청의 그대로인 긴 이름은 둔다`, () => {
    const ok = validateApplication(newForm({ realEstatePick: PICK_OTHER, realEstateAgency: "가".repeat(AGENCY_NAME_MAX) }), opts, FIXED_NOW, undefined, SEVEN);
    expect(ok.ok).toBe(true);
    const long = "가".repeat(AGENCY_NAME_MAX + 1);
    const bad = validateApplication(newForm({ realEstatePick: PICK_OTHER, realEstateAgency: long }), opts, FIXED_NOW, undefined, SEVEN);
    expect(bad.ok).toBe(false);
    const prev = validateApplication(newForm({ realEstatePick: PICK_DIRECT }), opts, FIXED_NOW, undefined, SEVEN);
    if (!prev.ok) throw new Error("prev");
    const kept = validateApplication(newForm({ realEstatePick: PICK_OTHER, realEstateAgency: long }), opts, FIXED_NOW, { ...prev.value, realEstateVia: "agency", realEstateAgency: long }, SEVEN);
    expect(kept.ok).toBe(true);
  });
});

describe("REVIEW2 L1·L2·L3: 입력 칸의 길이·기타로 적은 제휴 이름·/my 에서 다시 저장", () => {
  const consent = { privacyConsent: "yes", calendarConsent: "yes", consentPrivacyVersion: sampleForm().consentPrivacyVersion, consentCalendarVersion: sampleForm().consentCalendarVersion };

  it(`L1: 기타의 이름 칸은 maxLength ${AGENCY_NAME_MAX} (서버와 같다)`, () => {
    const html = renderToStaticMarkup(createElement(RealEstate, { agencies: SEVEN, partners: SEVEN, pick: PICK_OTHER, setPick: () => {}, otherName: "" }));
    const input = /<input[^>]*name="realEstateAgency"[^>]*>/.exec(html)?.[0] ?? "";
    expect(input).toContain(`maxLength="${AGENCY_NAME_MAX}"`);
  });

  it.each([
    ["제휴 이름 그대로", SEVEN[1], "affiliate_review", 38000],
    ["제휴 이름 + 앞뒤 빈칸·보이지 않는 글자", `  ${SEVEN[1].slice(0, 2)}\u200B${SEVEN[1].slice(2)} `, "affiliate_review", 38000],
    ["목록에 없는 이름", "가상 기타부동산", "non_affiliate", 45000],
  ] as const)("L2: 기타로 %s → 신청서 안내와 견적 초안이 같다", async (_, typed, tier, amount) => {
    const pricing = formPricingOf(SEVEN.map((name, i) => ({ id: i + 1, name, partner: true })), DEFAULT_PRICES, opts);
    const html = renderToStaticMarkup(createElement(BasePriceHint, { pricing, pick: PICK_OTHER, otherName: typed, term: "1y", wantsDiscount: true, terms: opts.rentalTerms }));
    expect(html).toContain(`<b>${tier === "non_affiliate" ? "비제휴" : "제휴 부동산＋후기"} ${amount.toLocaleString("ja-JP")}엔</b>`);
    expect(html.includes("제휴 요금으로 안내합니다")).toBe(tier !== "non_affiliate");
    const t = await setup();
    const res = await t.svc.submit(newForm({ realEstatePick: PICK_OTHER, realEstateAgency: typed, wantsDiscount: "yes" }));
    if (!res.ok) throw new Error(res.message);
    const d = (await t.svc.draftEstimateFor(res.id))!;
    expect([d.tier, d.lines[0].amount]).toEqual([tier, amount]);
  });

  it("L3: 예전 신청의 보이지 않는 글자가 든 이름은 /my 에서 다시 저장해도 그대로 (초안도 그대로 비제휴). 고쳐 적으면 정리한다", async () => {
    const t = await setup();
    const res = await t.svc.submit(newForm({ realEstatePick: PICK_OTHER, realEstateAgency: "가상옛부동산", wantsDiscount: "yes" }));
    if (!res.ok) throw new Error(res.message);
    const old = `${SEVEN[1].slice(0, 2)}\u200B${SEVEN[1].slice(2)}`; // 이 정리 전에 저장된 모양 (보기에는 제휴 이름)
    await t.db.query("update applications set data = jsonb_set(data, '{realEstateAgency}', to_jsonb($2::text)) where id = $1", [res.id, old]);
    const v = (await t.svc.getForAdmin(res.id))!;
    const raw: RawForm = { ...dataToRaw(v.data), ...consent, roomNumber: "202", realEstatePick: PICK_OTHER };
    delete raw.realEstateVia;
    const ok = await t.svc.updateByCustomer(res.token, raw, v.version);
    if (!ok.ok) throw new Error(ok.message);
    const after = (await t.svc.getForAdmin(res.id))!;
    expect(after.data.realEstateAgency).toBe(old);
    expect((await t.svc.draftEstimateFor(res.id))!.tier).toBe("non_affiliate");
    // 고객이 이름을 고쳐 적으면 (예전 값과 다르면) 정리한다
    const raw2: RawForm = { ...dataToRaw(after.data), ...consent, realEstatePick: PICK_OTHER, realEstateAgency: `${old} ` + "\u200B우메다" };
    delete raw2.realEstateVia;
    const ok2 = await t.svc.updateByCustomer(res.token, raw2, after.version);
    if (!ok2.ok) throw new Error(ok2.message);
    expect((await t.svc.getForAdmin(res.id))!.data.realEstateAgency).toBe(`${SEVEN[1]} 우메다`);
  });
});

describe("챗봇 FAQ: 제휴 부동산이 어디예요?", () => {
  const entries = faqEntries(loadFaq(faqPathFromEnv({}, process.cwd())));
  const line = entries.filter((e) => e.startsWith("제휴 부동산:"));

  it("회사 이름이 모두 들어간 줄이 하나 있다 (순서도 같다)", () => {
    expect(line).toHaveLength(1);
    const at = SEVEN.map((n) => line[0].indexOf(n));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  it("연락처는 적지 않았다 (전화·URL·메일·카카오 ID)", () => {
    expect(line[0]).not.toMatch(/https?:|www\.|@|\d{2,4}-\d{2,4}-\d{3,4}|카카오톡 ID|pf\.kakao/);
  });

  it("제휴 부동산을 통해 신청하면 제휴 가격, 목록에 없는 부동산·직접은 비제휴 가격이라고 적었다 (금액은 적지 않는다)", () => {
    expect(line[0]).toMatch(/제휴 부동산을 통해 신청하시면 [^.]*제휴 가격/);
    expect(line[0]).toMatch(/직접 신청하시면 비제휴 가격/);
    expect(line[0]).not.toMatch(/\d엔/);
  });
});

describe("챗봇 (가짜 AI): 「제휴 부동산이 어디예요?」", () => {
  const closers: (() => Promise<void>)[] = [];
  afterEach(async () => {
    for (const c of closers.splice(0)) await c();
  });

  it("AI 가 제휴 부동산 줄을 고르면 그 줄이 그대로 나간다 (검사에 걸려 넘기지 않는다)", async () => {
    const faq = fillFaq(loadFaq(faqPathFromEnv({}, process.cwd())), null);
    const f = await startFakeLlm((r: FakeRequest) => {
      const sys = String(r.body?.messages?.[0]?.content ?? "");
      if (!sys.startsWith(SELECT_MARKER)) return { content: "모르겠어요" };
      const line = sys.split("\n").find((l) => /^\d+\. /.test(l) && l.includes("제휴 부동산:"));
      return { content: line ? line.split(".")[0] : "0" };
    });
    closers.push(f.close);
    const r = await selectFaqReply("제휴 부동산이 어디예요?", { llm: { baseUrl: f.baseUrl, model: "m", apiKey: null, timeoutMs: 2000 }, faq: () => faq });
    expect(r.kind).toBe("answer");
    if (r.kind !== "answer") return;
    expect(r.text).not.toBe(HANDOFF_TEXT);
    for (const n of SEVEN) expect(r.text).toContain(n);
  });
});
