import { draftEstimate as draftEstimateOf } from "../src/lib/estimate";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadOptions } from "../src/lib/config";
import { DEFAULT_PRICES, draftEstimate, loadPrices, mergePrices, parsePriceForm, priceFields, readPriceField, savePrices, termPrices } from "../src/lib/estimate";
import { dataToRaw } from "../src/lib/form";
import { HEADER, rowFor } from "../src/lib/sheets/sync";
import { validateApplication, withDataDefaults, type ApplicationData, type RawForm } from "../src/lib/validation";
import { approveInput, FIXED_NOW, sampleForm, savedData, setup } from "./helpers";
import type { GuideAmounts } from "./price-guide-extract";

// 렌탈 기간 (고객이 고른다) · 용량 업 (유료). 가상 값만 쓴다.
const opts = loadOptions();
const A = JSON.parse(readFileSync(path.resolve(import.meta.dirname, "fixtures/price-guide-amounts.json"), "utf8")) as GuideAmounts;
const consentOf = () => {
  const f = sampleForm();
  return { privacyConsent: "yes", calendarConsent: "yes", consentPrivacyVersion: f.consentPrivacyVersion, consentCalendarVersion: f.consentCalendarVersion };
};

describe("렌탈 기간의 선택지와 서버 검사", () => {
  it("선택지는 가격표 1장의 계약 기간 (1년·2년)", () => {
    expect(opts.rentalTerms).toEqual([
      { id: "1y", label: "1년" },
      { id: "2y", label: "2년" },
    ]);
    // 가격표 표(fixture)의 기본 렌탈 기간과 같다
    const inGuide = [...new Set(Object.keys(A.base).map((k) => k.split(" ")[1]))].sort();
    expect(inGuide).toEqual(opts.rentalTerms.map((t) => t.label).sort());
  });

  it.each([
    ["없음", undefined, "렌탈 기간을 골라 주세요."],
    ["빈 값", "", "렌탈 기간을 골라 주세요."],
    ["목록에 없는 값", "3y", "렌탈 기간을 목록에서 골라 주세요."],
    ["라벨을 그대로", "1년", "렌탈 기간을 목록에서 골라 주세요."],
    ["모양이 다른 값", "1y<script>", "렌탈 기간을 목록에서 골라 주세요."],
  ])("새 신청은 필수, 허락한 id 만 (%s)", (_, v, msg) => {
    const r = validateApplication(sampleForm({ rentalTerm: v }), opts, FIXED_NOW);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.rentalTerm).toBe(msg);
  });

  it("2년을 고르면 data 에 rentalTerm: \"2y\"", () => {
    const r = validateApplication(sampleForm({ rentalTerm: "2y" }), opts, FIXED_NOW);
    expect(r.ok && r.value.rentalTerm).toBe("2y");
  });
});

describe("견적 초안은 고른 기간의 요금", () => {
  // fix/partner-agents: 기본 요금의 종류는 고른 부동산의 제휴 표시로 (tests/partner-agencies.test.ts).
  // 이 묶음은 기간마다의 값을 본다: 할인 희망 = 제휴 부동산 고객(제휴＋후기), 아니면 비제휴 고객으로 둔다 (예전 시험의 뜻 그대로)
  const draftEstimate = (...a: Parameters<typeof draftEstimateOf>) => draftEstimateOf(a[0], a[1], a[2], a[0].wantsDiscount ? [a[0].realEstateAgency] : []);
  it("1년: 비제휴 45,000 / 제휴＋후기 38,000 — 확인 필요 없음", () => {
    const a = draftEstimate(savedData({ rentalTerm: "1y", wantsDiscount: "no" }), opts, DEFAULT_PRICES);
    expect(a.lines[0]).toEqual({ label: "기본 가전렌탈 1년 (비제휴) — 기본 가전·희망 가전·배송·설치·회수 포함", amount: 45000 });
    expect(draftEstimate(savedData({ rentalTerm: "1y", wantsDiscount: "yes" }), opts, DEFAULT_PRICES).lines[0]).toMatchObject({ amount: 38000 });
  });

  it("2년: 비제휴 67,500 (라벨도 2년)", () => {
    const a = draftEstimate(savedData({ rentalTerm: "2y", wantsDiscount: "no" }), opts, DEFAULT_PRICES);
    expect(a.tier).toBe("non_affiliate");
    expect(a.lines[0]).toEqual({ label: "기본 가전렌탈 2년 (비제휴) — 기본 가전·희망 가전·배송·설치·회수 포함", amount: 67500 });
  });

  it("2년 + 할인 희망: 제휴＋후기 2년 = 1년 38,000 × 1.5 = 57,000 (대표 12/02, 확인 필요 없음)", () => {
    const a = draftEstimate(savedData({ rentalTerm: "2y", wantsDiscount: "yes" }), opts, DEFAULT_PRICES);
    expect(a.tier).toBe("affiliate_review");
    expect(a.lines[0]).toMatchObject({ label: expect.stringContaining("2년"), amount: 57000 });
    expect(a.lines[0].check).toBeUndefined();
  });

  it("2년 값은 /admin/prices 의 1년 값 × 1.5 (2년의 칸은 없다. 1년을 바꾸면 2년도 바뀐다)", async () => {
    const { db } = await setup();
    expect(priceFields(opts).some((f) => f.key.startsWith("term.2y."))).toBe(false);
    const f = parsePriceForm((k) => {
      const v = readPriceField(DEFAULT_PRICES, k);
      if (k === "term.1y.base.affiliate_review") return "40,000";
      if (k === "term.1y.upgradeWasher") return "8000";
      if (k === "term.1y.upgradeFridge") return "";
      return v === null ? "" : String(v);
    }, opts);
    expect(f.ok).toBe(true);
    if (!f.ok) return;
    await savePrices(db, f.value);
    const p = await loadPrices(db);
    const a = draftEstimate(savedData({ rentalTerm: "2y", wantsDiscount: "yes", wantsUpgrade: "yes" }), opts, p);
    expect(a.lines[0]).toMatchObject({ amount: 60000 });
    expect(a.lines[0].check).toBeUndefined();
    // lines[1] 은 고른 기본 가전의 0엔 줄 (fix/faq-prices)
    expect(a.lines[1]).toEqual({ label: "기본 가전 (기본 요금에 포함): 세탁기, 냉장고", amount: 0 });
    expect(a.lines[2]).toEqual({ label: "용량 업 (유료): 세탁기 6~7kg (2년)", amount: 12000 });
    // 1년을 비운 칸은 2년도 가격표에 없음
    expect(a.lines[3]).toEqual({ label: "용량 업 (유료): 냉장고 140~170L (2년)", amount: 0, check: true });
  });

  it("저장된 설정에 예전의 2년 값이 있어도 쓰지 않는다 (1년 × 1.5)", () => {
    const p = mergePrices({ terms: { "2y": { base: { non_affiliate: 70000, affiliate: 61000, affiliate_review: 55000 }, upgradeWasher: 9000, upgradeFridge: 9000 } } });
    const a = draftEstimate(savedData({ rentalTerm: "2y", wantsDiscount: "no", wantsUpgrade: "yes" }), opts, p);
    expect(a.lines[0].amount).toBe(67500);
    expect(a.lines.filter((l) => l.label.startsWith("용량 업")).map((l) => l.amount)).toEqual([10500, 10500]);
  });
});

describe("용량 업은 유료 — 견적에 금액 줄", () => {
  it("1년: 세탁기·냉장고 각 7,000엔 줄 (확인 필요 없음, 0엔·무료 줄이 아니다)", () => {
    const { lines } = draftEstimate(savedData({ rentalTerm: "1y", wantsUpgrade: "yes" }), opts, DEFAULT_PRICES);
    const up = lines.filter((l) => l.label.startsWith("용량 업"));
    expect(up).toEqual([
      { label: "용량 업 (유료): 세탁기 6~7kg (1년)", amount: 7000 },
      { label: "용량 업 (유료): 냉장고 140~170L (1년)", amount: 7000 },
    ]);
  });

  it("2년: 용량 업 2년 = 1년 7,000 × 1.5 = 10,500 (대표 12/02, 확인 필요 없음)", () => {
    const { lines } = draftEstimate(savedData({ rentalTerm: "2y", wantsUpgrade: "yes" }), opts, DEFAULT_PRICES);
    const up = lines.filter((l) => l.label.startsWith("용량 업"));
    expect(up).toEqual([
      { label: "용량 업 (유료): 세탁기 6~7kg (2년)", amount: 10500 },
      { label: "용량 업 (유료): 냉장고 140~170L (2년)", amount: 10500 },
    ]);
  });

  it("희망하지 않으면 줄이 없다", () => {
    const { lines } = draftEstimate(savedData({ wantsUpgrade: "no" }), opts, DEFAULT_PRICES);
    expect(lines.some((l) => l.label.includes("용량 업"))).toBe(false);
  });

  it("신청서의 말도 유료로 (이벤트·무료로 읽히지 않게)", () => {
    expect(opts.upgradeLabel).toContain("유료");
    expect(opts.upgradeLabel).not.toMatch(/이벤트|무료/);
  });
});

describe("가격 설정 (DB)", () => {
  // REVIEW2-term-pricing M1: /admin/prices 에 2년의 칸이 없어도, 저장할 때 저장된 2년 값을 null 로 덮어쓰지 않는다
  const raw = async (db: Awaited<ReturnType<typeof setup>>["db"]) =>
    (await db.query<{ value: { terms?: Record<string, unknown> } }>("select value from app_settings where key = 'prices'"))[0]?.value;
  const asOnScreen = (p: Parameters<typeof readPriceField>[0]) => (k: string) => {
    const v = readPriceField(p, k);
    return v === null ? "" : String(v);
  };

  it("M1: 저장된 2년 값이 있으면, 화면의 값 그대로 저장해도 2년 값은 같다 (지워지지 않는다)", async () => {
    const { db } = await setup();
    const y2 = { base: { non_affiliate: 67500, affiliate: 60000, affiliate_review: 55555 }, upgradeWasher: 9999, upgradeFridge: 9999 };
    await savePrices(db, { ...structuredClone(DEFAULT_PRICES), terms: { ...structuredClone(DEFAULT_PRICES.terms), "2y": y2 } });
    const now = await loadPrices(db);
    const f = parsePriceForm(asOnScreen(now), opts, now);
    expect(f.ok).toBe(true);
    if (!f.ok) return;
    await savePrices(db, f.value);
    expect((await raw(db))!.terms!["2y"]).toEqual(y2);
    // 1년 값을 바꿔 저장해도 2년 값은 그대로 (쓰는 값은 1년 × 1.5)
    const g = parsePriceForm((k) => (k === "term.1y.base.non_affiliate" ? "46000" : asOnScreen(now)(k)), opts, await loadPrices(db));
    if (!g.ok) throw new Error(g.message);
    await savePrices(db, g.value);
    expect((await raw(db))!.terms!["2y"]).toEqual(y2);
    expect(termPrices(await loadPrices(db), "2y").base.non_affiliate).toBe(69000);
  });

  it("M1: 저장된 2년 값이 없으면, 저장해도 2년을 새로 만들지 않는다 (null 의 2년을 넣지 않는다)", async () => {
    const { db } = await setup();
    const now = await loadPrices(db);
    const f = parsePriceForm(asOnScreen(now), opts, now);
    if (!f.ok) throw new Error(f.message);
    await savePrices(db, f.value);
    const saved = (await raw(db))!;
    expect(Object.keys(saved.terms!)).toEqual(["1y"]);
    expect(saved.terms!["2y"]).toBeUndefined();
  });

  it("M1: 저장한 설정을 앞의 판(4249e7a)의 읽는 법으로 읽어도 2년은 67,500·60,000 (0엔·확인 필요가 되지 않는다)", async () => {
    const { db } = await setup();
    const now = await loadPrices(db);
    const f = parsePriceForm(asOnScreen(now), opts, now);
    if (!f.ok) throw new Error(f.message);
    await savePrices(db, f.value);
    // 앞의 판의 mergePrices: 처음 값의 2년 (가격표 1장) 위에 저장된 terms 를 null 도 받아 덮는다
    const OLD_2Y = { base: { non_affiliate: 67500, affiliate: 60000, affiliate_review: null as number | null }, upgradeWasher: null as number | null, upgradeFridge: null as number | null };
    const saved = (await raw(db))!.terms as Record<string, typeof OLD_2Y> | undefined;
    const old2y = saved?.["2y"] ? { ...OLD_2Y, ...saved["2y"], base: { ...OLD_2Y.base, ...saved["2y"].base } } : OLD_2Y;
    expect(old2y.base.non_affiliate).toBe(67500);
    expect(old2y.base.affiliate).toBe(60000);
  });
  it("처음 값은 가격표(fixture)와 같다: 1년·2년 기본 요금, 용량 업 1년", () => {
    expect(DEFAULT_PRICES.terms["1y"].base).toEqual({ non_affiliate: A.base["비제휴 1년"][0], affiliate: A.base["제휴 1년"][0], affiliate_review: A.base["제휴+후기 1년"][0] });
    // 2년은 1년 × 1.5 로 계산 (대표 12/02). 가격표 1장의 2년 (비제휴·제휴) 과 같다. 제휴+후기 2년은 가격표에 없고 대표가 57,000 으로 정했다
    expect(termPrices(DEFAULT_PRICES, "2y").base).toEqual({ non_affiliate: A.base["비제휴 2년"][0], affiliate: A.base["제휴 2년"][0], affiliate_review: 57000 });
    expect(termPrices(DEFAULT_PRICES, "2y")).toMatchObject({ upgradeWasher: 10500, upgradeFridge: 10500 });
    expect(A.base["제휴+후기 2년"]).toBeUndefined();
    expect(DEFAULT_PRICES.terms["1y"].upgradeWasher).toBe(A.rows["세탁기6~7kg 업그레이드"][0]);
    expect(DEFAULT_PRICES.terms["1y"].upgradeFridge).toBe(A.rows["냉장고140~170L 업그레이드"][0]);
  });

  it("예전 모양의 저장값(기간 없음)은 1년으로 읽는다 — 대표가 고친 값을 잃지 않는다", () => {
    const p = mergePrices({ taxRatePercent: 10, base: { non_affiliate: 50000, affiliate: 41000, affiliate_review: 39000 }, upgradeWasher: 8000, upgradeFridge: 7500, floorSheet: 13000, bicycle: 11000 });
    expect(p.terms["1y"]).toEqual({ base: { non_affiliate: 50000, affiliate: 41000, affiliate_review: 39000 }, upgradeWasher: 8000, upgradeFridge: 7500 });
    expect(p.terms["2y"]).toEqual(DEFAULT_PRICES.terms["2y"]);
    expect([p.floorSheet, p.bicycle]).toEqual([13000, 11000]);
  });

  it("이상한 저장값은 버린다 (음수·소수·글자·이상한 기간 id)", () => {
    const p = mergePrices({ terms: { "1y": { base: { non_affiliate: -1, affiliate: 1.5, affiliate_review: "x" }, upgradeWasher: "7000" }, "../x": { base: { non_affiliate: 1 } } } });
    expect(p).toEqual(DEFAULT_PRICES);
  });

  it("폼: 기간의 칸은 비우면 '가격표에 없음'(null), 시트·자전거·소비세는 비울 수 없다", () => {
    const all = (over: Record<string, string>) => (k: string) => over[k] ?? "1000";
    const f = parsePriceForm(all({ "term.1y.base.affiliate_review": "", taxRatePercent: "10" }), opts);
    expect(f.ok && f.value.terms["1y"].base.affiliate_review).toBeNull();
    expect(f.ok && termPrices(f.value, "2y").base.affiliate_review).toBeNull();
    expect(parsePriceForm(all({ bicycle: "" }), opts).ok).toBe(false);
    expect(parsePriceForm(all({ "term.1y.upgradeWasher": "-1" }), opts).ok).toBe(false);
    expect(priceFields(opts).map((x) => x.key)).toContain("term.1y.upgradeFridge");
    expect(priceFields(opts).map((x) => x.key)).not.toContain("term.2y.upgradeFridge");
  });
});

describe("고객의 기간이 관리·시트·캘린더에 보인다", () => {
  it("2년 신청: 시트의 '렌탈 기간' 열, 캘린더 설명", async () => {
    const { svc, calendar } = await setup();
    const r = await svc.submit(sampleForm({ rentalTerm: "2y" }));
    if (!r.ok) throw new Error(r.message);
    const v = (await svc.getForAdmin(r.id))!;
    expect(v.data.rentalTerm).toBe("2y");
    expect(rowFor(v, opts)[HEADER.indexOf("렌탈 기간")]).toBe("2년");
    expect((await svc.approve(r.id, approveInput())).ok).toBe(true);
    expect(calendar.events.get(r.id)!.description).toContain("렌탈 기간: 2년");
  });

  it("고객이 /my 에서 기간을 바꾸면 변경으로 잡히고, 보낸 견적은 다시 확인 필요가 된다", async () => {
    const t = await setup(undefined, { requireEstimate: true });
    const r = await t.svc.submit(sampleForm({ rentalTerm: "1y", wantsDiscount: "no" }));
    if (!r.ok) throw new Error(r.message);
    expect(await t.svc.saveEstimate(r.id, 0, { tier: "non_affiliate", lines: [{ label: "기본 가전렌탈 1년 (비제휴)", amount: 45000 }] })).toEqual({ ok: true, version: 1 });
    const v = (await t.svc.getForAdmin(r.id))!;
    const up = await t.svc.updateByCustomer(r.token, { ...dataToRaw(v.data), ...consentOf(), rentalTerm: "2y" }, v.version);
    expect(up.ok).toBe(true);
    const after = (await t.svc.getForAdmin(r.id))!;
    expect(after.data.rentalTerm).toBe("2y");
    expect(after.estimate!.stale).toBe(true);
    const changed = (await t.svc.history(r.id)).find((h) => h.action === "changed")!;
    expect(JSON.stringify(changed.detail)).toContain("rentalTerm");
    // 다시 만드는 초안은 2년 요금
    expect((await t.svc.draftEstimateFor(r.id))!.lines[0]).toMatchObject({ amount: 67500 });
  });

  it("고칠 때도 서버가 검사한다 (목록에 없는 기간은 저장하지 않는다)", async () => {
    const { svc } = await setup();
    const r = await svc.submit(sampleForm());
    if (!r.ok) throw new Error(r.message);
    const v = (await svc.getForAdmin(r.id))!;
    const bad = await svc.updateByCustomer(r.token, { ...dataToRaw(v.data), ...consentOf(), rentalTerm: "5y" }, v.version);
    expect(bad.ok).toBe(false);
    // 한 번 고른 신청은 다시 비울 수 없다
    const empty = await svc.updateByCustomer(r.token, { ...dataToRaw(v.data), ...consentOf(), rentalTerm: "" }, v.version);
    expect(empty.ok).toBe(false);
    expect((await svc.getForAdmin(r.id))!.data.rentalTerm).toBe("1y");
  });
});

describe("예전 신청 (렌탈 기간이 생기기 전) — 비워 둔다, 1년으로 바꿔 넣지 않는다", () => {
  async function legacy() {
    const t = await setup();
    const res = await t.svc.submit(sampleForm({ wantsUpgrade: "yes" }));
    if (!res.ok) throw new Error(res.message);
    await t.db.query(`update applications set data = data - 'rentalTerm' where id = $1`, [res.id]);
    return { ...t, id: res.id, token: res.token };
  }

  it("읽으면 rentalTerm 은 \"\" (DB 의 data 에도 키를 넣지 않는다). 시트는 빈 칸, 캘린더에 기간 줄이 없다", async () => {
    const { svc, db, calendar, id } = await legacy();
    const v = (await svc.getForAdmin(id))!;
    expect(v.data.rentalTerm).toBe("");
    expect(rowFor(v, opts)[HEADER.indexOf("렌탈 기간")]).toBe("");
    expect((await svc.approve(id, approveInput())).ok).toBe(true);
    expect(calendar.events.get(id)!.description).not.toContain("렌탈 기간");
    const [row] = await db.query<{ has: boolean }>("select data ? 'rentalTerm' as has from applications where id = $1", [id]);
    expect(row.has).toBe(false);
  });

  it("견적 초안은 1년 요금이지만 '확인 필요' (기간을 고객에게 확인), 용량 업 줄도 확인 필요", async () => {
    const { svc, id } = await legacy();
    const d = (await svc.draftEstimateFor(id))!;
    // fix/partner-agents: 샘플의 "가상부동산" 은 제휴 표시가 없다 → 할인 희망이어도 비제휴 (45,000)
    expect(d.lines[0]).toMatchObject({ amount: 45000, check: true, label: expect.stringContaining("예전 신청") });
    expect(d.lines.filter((l) => l.label.startsWith("용량 업"))).toEqual([
      { label: "용량 업 (유료): 세탁기 6~7kg (1년)", amount: 7000, check: true },
      { label: "용량 업 (유료): 냉장고 140~170L (1년)", amount: 7000, check: true },
    ]);
  });

  it("고객이 기간을 고르지 않고 다른 칸만 고쳐도 저장된다 (변경 내역에 기간이 잡히지 않는다)", async () => {
    const { svc, id, token } = await legacy();
    const v = (await svc.getForAdmin(id))!;
    const raw: RawForm = { ...dataToRaw(v.data), ...consentOf(), roomNumber: "303" };
    expect(raw.rentalTerm).toBe("");
    const ok = await svc.updateByCustomer(token, raw, v.version);
    expect(ok.ok).toBe(true);
    const after = (await svc.getForAdmin(id))!;
    expect(after.data.roomNumber).toBe("303");
    expect(after.data.rentalTerm).toBe("");
    const changed = (await svc.history(id)).find((h) => h.action === "changed")!;
    expect(JSON.stringify(changed.detail)).not.toContain("rentalTerm");
  });

  it("고르면 그 기간으로 저장되고, 그 뒤로는 필수", async () => {
    const { svc, id, token } = await legacy();
    const v = (await svc.getForAdmin(id))!;
    expect((await svc.updateByCustomer(token, { ...dataToRaw(v.data), ...consentOf(), rentalTerm: "9y" }, v.version)).ok).toBe(false);
    expect((await svc.updateByCustomer(token, { ...dataToRaw(v.data), ...consentOf(), rentalTerm: "2y" }, v.version)).ok).toBe(true);
    const after = (await svc.getForAdmin(id))!;
    expect(after.data.rentalTerm).toBe("2y");
    const again = await svc.updateByCustomer(token, { ...dataToRaw(after.data), ...consentOf(), rentalTerm: "" }, after.version);
    expect(again.ok).toBe(false);
  });

  it("withDataDefaults: 키가 없거나 이상한 모양이면 \"\"", () => {
    const base = savedData();
    const { rentalTerm: _, ...rest } = base;
    expect(withDataDefaults(rest as ApplicationData).rentalTerm).toBe("");
    expect(withDataDefaults({ ...base, rentalTerm: 12 as unknown as string }).rentalTerm).toBe("");
  });
});
