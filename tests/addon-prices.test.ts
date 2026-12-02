import { describe, expect, it } from "vitest";
import { loadOptions } from "../src/lib/config";
import { addonLines, DEFAULT_PRICES, draftEstimate, loadPrices, mergePrices, parsePriceForm, priceFields, readPriceField, savePrices } from "../src/lib/estimate";
import { addonsText, groupCellText, withAddonPrices } from "../src/lib/addons";
import { validateApplication } from "../src/lib/validation";
import { dataToRaw, formToRaw } from "../src/lib/form";
import { FIXED_NOW, sampleForm, savedData, setup } from "./helpers";

// 추가 렌탈·렌탈 가구의 품목 금액 (feat/addon-prices). 값은 모두 가짜.
const opts = loadOptions();
const linesOf = (over: Parameters<typeof sampleForm>[0]) => draftEstimate(savedData(over), opts, DEFAULT_PRICES).lines;

describe("신청서: 추가 렌탈·렌탈 가구 체크박스", () => {
  it("고른 품목과 수량을 설정 순으로 저장한다 (수량 칸이 없으면 1)", () => {
    const d = savedData({ addons: ["curtain", "circulator", "router"], addonQty_curtain: "2", addonQty_circulator: "" });
    expect(d.addons).toEqual([
      { id: "circulator", qty: 1 },
      { id: "router", qty: 1 },
      { id: "curtain", qty: 2 },
    ]);
  });

  it("고르지 않은 품목의 수량 칸은 무시", () => {
    expect(savedData({ addons: ["router"], addonQty_curtain: "3" }).addons).toEqual([{ id: "router", qty: 1 }]);
  });

  it.each([
    [{ addons: ["no_such_item"] }, "목록이 바뀌었습니다"],
    [{ addons: ["router"], addonQty_router: "2" }, "1~1개"],
    [{ addons: ["curtain"], addonQty_curtain: "5" }, "1~4개"],
    [{ addons: ["curtain"], addonQty_curtain: "0" }, "1~4개"],
    [{ addons: ["curtain"], addonQty_curtain: "x" }, "1~4개"],
  ])("틀린 값은 오류 (%j)", (over, msg) => {
    const r = validateApplication(sampleForm(over), opts, FIXED_NOW);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.addons).toContain(msg);
  });

  it("FormData → 저장 → 폼 기본값으로 되돌아온다", () => {
    const fd = new FormData();
    for (const [k, v] of Object.entries(sampleForm())) for (const x of Array.isArray(v) ? v : [v ?? ""]) fd.append(k, x);
    fd.append("addons", "bed_single");
    fd.append("addons", "eblanket_single");
    fd.append("addonQty_bed_single", "2");
    const raw = formToRaw(fd);
    const r = validateApplication(raw, opts, FIXED_NOW);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.addons).toEqual([
      { id: "bed_single", qty: 2 },
      { id: "eblanket_single", qty: 1 },
    ]);
    const back = dataToRaw(r.value);
    expect(back.addons).toEqual(["bed_single", "eblanket_single"]);
    expect(back.addonQty_bed_single).toBe("2");
  });

  it("희망 가전: 청소기·선풍기·히터 중 1택 (둘 이상은 오류). 예전의 '청소기'는 그대로", () => {
    expect(savedData({ desiredAppliances: ["fan", "kettle"] }).desiredAppliances).toEqual(["fan", "kettle"]);
    expect(savedData({ desiredAppliances: ["vacuum"] }).desiredAppliances).toEqual(["vacuum"]);
    const r = validateApplication(sampleForm({ desiredAppliances: ["vacuum", "heater"] }), opts, FIXED_NOW);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.desiredAppliances).toContain("하나만");
    // 라디오의 '필요 없음'은 빈 값 → 버린다
    expect(savedData({ desiredAppliances: ["", "dryer"] }).desiredAppliances).toEqual(["dryer"]);
  });
});

describe("견적 초안: 고른 품목의 금액 줄", () => {
  it("품목을 고르면 1개 값 × 수량의 줄이 들어간다 (확인 필요 없음)", () => {
    const lines = linesOf({ addons: ["router", "curtain", "tv32"], addonQty_curtain: "3" });
    expect(lines).toContainEqual({ label: "추가 렌탈: 공유기", amount: 5000 });
    expect(lines).toContainEqual({ label: "추가 렌탈: TV (32인치)", amount: 17000 });
    expect(lines).toContainEqual({ label: "렌탈 가구: 커텐 ×3 (1개 5,000엔)", amount: 15000 });
  });

  it("대표의 표 값 (몇 가지)", () => {
    const at = (id: string) => DEFAULT_PRICES.addons[id];
    expect([at("vacuum"), at("power_strip"), at("oven"), at("induction"), at("oil_heater"), at("bed_semidouble"), at("chair_cushion")]).toEqual([4000, 500, 7000, 12000, 8000, 26000, 1000]);
    // 모든 품목에 처음 값이 있다 (에어컨만 상담 = null)
    for (const g of opts.addonGroups) for (const it of g.items) expect(it.id in DEFAULT_PRICES.addons).toBe(true);
    expect(Object.entries(DEFAULT_PRICES.addons).filter(([, v]) => v === null).map(([k]) => k)).toEqual(["aircon"]);
  });

  it("기본·희망 가전의 칸에서 고른 품목에는 줄이 없다 (추가 요금 없음)", () => {
    const lines = linesOf({ desiredAppliances: ["heater", "kettle", "dryer", "power_strip"], otherExtras: "" });
    // 기본 요금 + 고른 기본 가전의 0엔 줄 (fix/faq-prices). 희망 가전의 줄은 없다
    expect(lines).toHaveLength(2);
    expect(lines[1]).toEqual({ label: "기본 가전 (기본 요금에 포함): 세탁기, 냉장고", amount: 0 });
    expect(lines.filter((l) => !l.label.startsWith("기본 가전 (")).some((l) => /히터|전기포트|드라이기|멀티탭|세탁기|냉장고|전자레인지|밥솥/.test(l.label) && !l.label.startsWith("기본 가전렌탈"))).toBe(false);
    expect(lines.reduce((s, l) => s + l.amount, 0)).toBe(lines[0].amount);
  });

  it("희망 가전에서도 고른 품목을 추가에서 또 고르면 2개째: 금액을 넣고 확인 필요", () => {
    const [l] = addonLines(savedData({ desiredAppliances: ["heater"], addons: ["heater"] }), opts, DEFAULT_PRICES);
    expect(l).toMatchObject({ amount: 4000, check: true, label: expect.stringContaining("2개째") });
  });

  it("희망 가전에서 고르지 않았으면 그냥 추가 (확인 필요 없음)", () => {
    const [l] = addonLines(savedData({ desiredAppliances: ["fan"], addons: ["heater"] }), opts, DEFAULT_PRICES);
    expect(l).toEqual({ label: "추가 렌탈: 히터", amount: 4000 });
  });

  it("오븐·토스터는 기본 가전('전자레인지 or 오븐'·'밥솥 or 토스터')과 겹친다: 금액을 넣고 확인 필요", () => {
    const ls = addonLines(savedData({ addons: ["oven", "toaster"] }), opts, DEFAULT_PRICES);
    expect(ls.map((l) => [l.amount, l.check])).toEqual([
      [7000, true],
      [3000, true],
    ]);
    expect(ls[0].label).toContain("기본 가전");
  });

  it("에어컨(상담)은 0엔 + 확인 필요", () => {
    expect(linesOf({ addons: ["aircon"] })).toContainEqual({ label: "추가 렌탈: 에어컨 (상담·금액 미정)", amount: 0, check: true });
  });

  it("전기담요를 침대 없이 고르면 확인 필요, 침대와 함께면 그냥", () => {
    const [alone] = addonLines(savedData({ addons: ["eblanket_single"] }), opts, DEFAULT_PRICES);
    expect(alone).toMatchObject({ amount: 5000, check: true, label: expect.stringContaining("침대와 함께") });
    const ls = addonLines(savedData({ addons: ["bed_semidouble", "eblanket_semidouble"] }), opts, DEFAULT_PRICES);
    expect(ls).toEqual([
      { label: "렌탈 가구: 침대 프레임+매트리스+커버 (세미더블)", amount: 26000 },
      { label: "렌탈 가구: 전기담요 (세미더블용)", amount: 6000 },
    ]);
  });

  it("글 칸(그 밖의 것)은 지금처럼 0엔 + 확인 필요", () => {
    const lines = linesOf({ addons: ["router"], extraAppliances: "원도어 냉장고 40L", rentalFurniture: "소파" });
    expect(lines).toContainEqual({ label: "추가 가전: 원도어 냉장고 40L", amount: 0, check: true });
    expect(lines).toContainEqual({ label: "렌탈 가구: 소파", amount: 0, check: true });
  });
});

describe("/admin/prices 의 품목 칸", () => {
  it("품목마다 한 칸 (1년 값, 2년은 × 2 — fix/ai-items2). 처음 값은 대표의 표, 에어컨은 비어 있음", () => {
    const fs = priceFields(opts).filter((f) => f.key.startsWith("addon."));
    expect(fs).toHaveLength(opts.addonGroups.reduce((n, g) => n + g.items.length, 0));
    expect(fs.every((f) => f.optional && f.group.includes("1년 값. 2년은 × 2"))).toBe(true);
    expect(readPriceField(DEFAULT_PRICES, "addon.tv32")).toBe(17000);
    expect(readPriceField(DEFAULT_PRICES, "addon.aircon")).toBeNull();
  });

  it("값을 바꾸면 다음 초안부터 그 값, 비우면 상담(0엔 + 확인 필요)", async () => {
    const { db } = await setup();
    const f = parsePriceForm((k) => {
      if (k === "addon.router") return "6,000";
      if (k === "addon.tv32") return "";
      if (k === "addon.aircon") return "30000";
      const v = readPriceField(DEFAULT_PRICES, k);
      return v === null ? "" : String(v);
    }, opts);
    expect(f.ok).toBe(true);
    if (!f.ok) return;
    await savePrices(db, f.value);
    const p = await loadPrices(db);
    const ls = addonLines(savedData({ addons: ["router", "tv32", "aircon"] }), opts, p);
    expect(ls).toEqual([
      { label: "추가 렌탈: 공유기", amount: 6000 },
      { label: "추가 렌탈: TV (32인치) (상담·금액 미정)", amount: 0, check: true },
      { label: "추가 렌탈: 에어컨", amount: 30000 },
    ]);
  });

  it("틀린 값은 저장하지 않는다", () => {
    const f = parsePriceForm((k) => (k === "addon.router" ? "-1" : (String(readPriceField(DEFAULT_PRICES, k) ?? ""))), opts);
    expect(f.ok).toBe(false);
  });

  it("품목 칸이 생기기 전에 저장한 설정은 처음 값(대표의 표)으로 읽는다. 틀린 값·이상한 id 는 버린다", () => {
    expect(mergePrices({ taxRatePercent: 10, floorSheet: 12000 }).addons).toEqual(DEFAULT_PRICES.addons);
    const p = mergePrices({ addons: { router: 5500, curtain: -1, "Bad-Id": 10, aircon: null } });
    expect(p.addons.router).toBe(5500);
    expect(p.addons.curtain).toBe(5000);
    expect("Bad-Id" in p.addons).toBe(false);
  });

  it("신청서에 보여 줄 값을 품목에 붙인다 (상담은 null)", () => {
    const o = withAddonPrices(opts, DEFAULT_PRICES.addons);
    const items = o.addonGroups.flatMap((g) => g.items);
    expect(items.find((x) => x.id === "gas_stove")?.price).toBe(12000);
    expect(items.find((x) => x.id === "aircon")?.price).toBeNull();
    // 설정(원본)에는 붙이지 않는다
    expect(opts.addonGroups[0].items[0].price).toBeUndefined();
  });
});

describe("예전 신청·이미 보낸 견적", () => {
  it("예전 신청(addons 없음)의 초안은 전과 같다 (품목 줄 없음, 글 칸만 확인 필요)", async () => {
    const t = await setup();
    const r = await t.svc.submit(sampleForm({ extraAppliances: "서큘레이터", rentalFurniture: "책상" }));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    await t.db.query(`update applications set data = data - 'addons' where id = $1`, [r.id]);
    const v = (await t.svc.getForAdmin(r.id))!;
    expect(v.data.addons).toEqual([]);
    const d = (await t.svc.draftEstimateFor(r.id))!;
    expect(d.lines.filter((l) => l.label.startsWith("추가") || l.label.startsWith("렌탈 가구"))).toEqual([
      { label: "추가 가전: 서큘레이터", amount: 0, check: true },
      { label: "렌탈 가구: 책상", amount: 0, check: true },
    ]);
    expect(groupCellText(v.data, opts, "extraAppliances")).toBe("서큘레이터");
  });

  it("이미 보낸 견적의 금액은 가격을 바꿔도 그대로", async () => {
    const t = await setup();
    const r = await t.svc.submit(sampleForm({ addons: ["router"] }));
    if (!r.ok) throw new Error("submit");
    const draft = (await t.svc.draftEstimateFor(r.id))!;
    expect(draft.lines).toContainEqual({ label: "추가 렌탈: 공유기", amount: 5000 });
    const sent = await t.svc.saveEstimate(r.id, 0, { tier: draft.tier, lines: draft.lines.map((l) => ({ ...l, check: false })) });
    expect(sent).toEqual({ ok: true, version: 1 });
    const before = (await t.svc.getForAdmin(r.id))!.estimate!;
    await savePrices(t.db, { ...DEFAULT_PRICES, addons: { ...DEFAULT_PRICES.addons, router: 9000 } });
    const after = (await t.svc.getForAdmin(r.id))!.estimate!;
    expect(after.total).toBe(before.total);
    expect(after.lines).toEqual(before.lines);
    // 새 초안만 새 값
    expect((await t.svc.draftEstimateFor(r.id))!.lines).toContainEqual({ label: "추가 렌탈: 공유기", amount: 9000 });
  });

  it("대표는 초안의 금액을 고쳐 보낼 수 있다", async () => {
    const t = await setup();
    const r = await t.svc.submit(sampleForm({ addons: ["aircon"] }));
    if (!r.ok) throw new Error("submit");
    const draft = (await t.svc.draftEstimateFor(r.id))!;
    const lines = draft.lines.map((l) => (l.label.includes("에어컨") ? { label: "추가 렌탈: 에어컨 (상담 결과)", amount: 25000 } : { ...l, check: false }));
    expect(await t.svc.saveEstimate(r.id, 0, { tier: draft.tier, lines })).toEqual({ ok: true, version: 1 });
    expect((await t.svc.getForAdmin(r.id))!.estimate!.lines).toContainEqual({ label: "추가 렌탈: 에어컨 (상담 결과)", amount: 25000 });
  });

  it("관리 화면·시트의 칸: 고른 품목 + 글", () => {
    const d = savedData({ addons: ["circulator", "bed_single"], addonQty_circulator: "2", extraAppliances: "소형 냉장고" });
    expect(groupCellText(d, opts, "extraAppliances")).toBe("서큘레이터 ×2 / (글) 소형 냉장고");
    expect(groupCellText(d, opts, "rentalFurniture")).toBe("침대 프레임+매트리스+커버 (싱글)");
    expect(addonsText(d.addons, opts)).toBe("서큘레이터 ×2, 침대 프레임+매트리스+커버 (싱글)");
  });
});

describe("REVIEW-addon-prices L3: 손으로 고친 DB 의 값", () => {
  it("설정의 addons 에 __proto__·constructor 가 있어도 버린다 (프로토타입이 바뀌지 않는다)", () => {
    const p = mergePrices(JSON.parse('{"addons":{"__proto__":null,"constructor":5,"router":5500}}'));
    expect(Object.getPrototypeOf(p.addons)).toBe(Object.prototype);
    expect(Object.hasOwn(p.addons, "constructor")).toBe(false);
    expect(p.addons.router).toBe(5500);
  });

  it.each([0, -1, 2.5, 99])("저장된 수량이 이상하면(%s) 1개 값 + 확인 필요 (말없이 1 로 하지 않는다)", (qty) => {
    const [l] = addonLines({ addons: [{ id: "router", qty }], desiredAppliances: [] }, opts, DEFAULT_PRICES);
    expect(l).toMatchObject({ amount: 5000, check: true, label: expect.stringContaining("수량 확인") });
  });

  it("품목이 아닌 id(constructor)는 금액 없이 확인 필요", () => {
    const [l] = addonLines({ addons: [{ id: "constructor", qty: 1 }], desiredAppliances: [] }, opts, DEFAULT_PRICES);
    expect(l).toMatchObject({ amount: 0, check: true });
  });
});

describe("fix/faq-decide: 침대 밑 수납함 1개 2,000엔 × 개수 (개수 할인 없음)", () => {
  it.each([
    [1, 2000],
    [3, 6000],
    [8, 16000],
  ])("%i개 → %i엔", (n, amount) => {
    const lines = addonLines(savedData({ addons: ["underbed_storage"], addonQty_underbed_storage: String(n) }), opts, DEFAULT_PRICES);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ amount });
    expect(lines[0].check).toBeUndefined();
  });
  it("9개는 신청서에서 오류 (1~8개)", () => {
    const r = validateApplication(sampleForm({ addons: ["underbed_storage"], addonQty_underbed_storage: "9" }), opts, FIXED_NOW);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.addons).toContain("1~8개");
  });
  it("전등 1개 4,000엔", () => {
    expect(addonLines(savedData({ addons: ["light"] }), opts, DEFAULT_PRICES)[0]).toEqual({ label: "추가 렌탈: 전등", amount: 4000 });
  });
});
