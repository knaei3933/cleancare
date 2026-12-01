import { describe, expect, it } from "vitest";
import { loadOptions } from "../src/lib/config";
import { baseLabel, baseLabelV1, DEFAULT_PRICES, draftEstimate, retargetRows, termChoicesFor } from "../src/lib/estimate";
import { HEADER, rowFor } from "../src/lib/sheets/sync";
import { withDataDefaults, type ApplicationData } from "../src/lib/validation";
import { dataToRaw } from "../src/lib/form";
import { approveInput, sampleForm, savedData, setup } from "./helpers";

// fix/faq-prices: 기본 가전 1~4개 고르기 · 냉장고 대신 원도어 소형 냉장고(40L). 값은 모두 가짜.
const opts = loadOptions();
const col = (row: string[], h: string) => row[HEADER.indexOf(h)];

describe("기본 가전: 1~4개, 40L", () => {
  it("설정: 5가지 (냉장고·40L 는 하나 고르기), 처음 값은 4개 고정이던 때의 4가지", () => {
    expect(opts.basicAppliances.options.map((x) => x.label)).toEqual(["세탁기", "냉장고", "원도어 소형 냉장고 (40L)", "전자레인지 or 오븐", "밥솥 or 토스터"]);
    expect(opts.basicAppliances.oneOf?.ids).toEqual(["fridge", "fridge_onedoor_40"]);
    expect([opts.basicAppliances.min, opts.basicAppliances.max]).toEqual([1, 4]);
    expect(opts.basicAppliances.defaults).toEqual(["washer", "fridge", "microwave", "rice_cooker"]);
  });

  it("몇 개를 골라도 기본 요금은 같다 (1개·4개·40L)", () => {
    const base = (b: string[]) => draftEstimate(savedData({ basicAppliances: b, wantsDiscount: "no" }), opts, DEFAULT_PRICES).lines[0].amount;
    expect(base(["washer"])).toBe(45000);
    expect(base(["washer", "fridge", "microwave", "rice_cooker"])).toBe(45000);
    expect(base(["washer", "fridge_onedoor_40", "microwave", "rice_cooker"])).toBe(45000);
  });

  it("견적 초안: 고른 기본 가전(40L 포함)이 0엔 줄로, 추가 요금 없음", () => {
    const { lines } = draftEstimate(savedData({ basicAppliances: ["fridge_onedoor_40", "rice_cooker"], otherExtras: "" }), opts, DEFAULT_PRICES);
    expect(lines[1]).toEqual({ label: "기본 가전 (기본 요금에 포함): 원도어 소형 냉장고 (40L), 밥솥 or 토스터", amount: 0 });
    expect(lines.reduce((s, l) => s + l.amount, 0)).toBe(lines[0].amount);
  });

  it("폼 기본값: 저장된 기본 가전이 그대로 체크된다", () => {
    expect(dataToRaw(savedData({ basicAppliances: ["washer", "fridge_onedoor_40"] })).basicAppliances).toEqual(["washer", "fridge_onedoor_40"]);
  });
});

describe("예전 신청 (4개 고정으로 들어간 것)", () => {
  it("저장된 4개는 '4개 고른 것' 으로 읽는다", () => {
    const d = savedData({ basicAppliances: ["washer", "fridge", "microwave", "rice_cooker"] });
    expect(withDataDefaults(d).basicAppliances).toEqual(["washer", "fridge", "microwave", "rice_cooker"]);
  });

  it("기본 가전 키가 없는 아주 예전 모양도 4개로 읽는다", () => {
    const d = { ...savedData() } as Partial<ApplicationData>;
    delete d.basicAppliances;
    expect(withDataDefaults(d as ApplicationData).basicAppliances).toEqual(["washer", "fridge", "microwave", "rice_cooker"]);
  });

  it("4개 고정 때의 기본 요금 줄(…기본 가전 4종…)로 보낸 견적도, 종류를 바꾸면 새 금액으로 바뀐다", () => {
    const term = termChoicesFor("1y", opts, DEFAULT_PRICES).choices[0];
    const rows = [{ label: baseLabelV1("non_affiliate", "1년"), amount: "45000", check: false }];
    const out = retargetRows(rows, { term, tier: "non_affiliate" }, { term, tier: "affiliate" });
    expect(out[0]).toEqual({ label: baseLabel("affiliate", "1년"), amount: "40000", check: false });
    expect(baseLabelV1("affiliate", "1년")).toContain("기본 가전 4종");
    expect(baseLabel("affiliate", "1년")).not.toContain("4종");
  });

  it("DB 의 예전 신청(4개): 관리·시트·견적 초안·캘린더에 4가지가 나온다", async () => {
    const t = await setup();
    const r = await t.svc.submit(sampleForm({ basicAppliances: ["washer", "fridge", "microwave", "rice_cooker"] }));
    if (!r.ok) throw new Error(r.message);
    const v = (await t.svc.getForAdmin(r.id))!;
    expect(col(rowFor(v, opts), "기본 가전")).toBe("세탁기, 냉장고, 전자레인지 or 오븐, 밥솥 or 토스터");
    const draft = (await t.svc.draftEstimateFor(r.id))!;
    expect(draft.lines[1].label).toBe("기본 가전 (기본 요금에 포함): 세탁기, 냉장고, 전자레인지 or 오븐, 밥솥 or 토스터");
  });
});

describe("40L 를 고른 신청: 시트·캘린더·견적에 40L", () => {
  it("시트의 기본 가전 칸, 캘린더의 설명, 견적 초안", async () => {
    const t = await setup();
    const r = await t.svc.submit(sampleForm({ basicAppliances: ["washer", "fridge_onedoor_40"] }));
    if (!r.ok) throw new Error(r.message);
    const v = (await t.svc.getForAdmin(r.id))!;
    expect(col(rowFor(v, opts), "기본 가전")).toBe("세탁기, 원도어 소형 냉장고 (40L)");
    expect((await t.svc.draftEstimateFor(r.id))!.lines[1].label).toContain("원도어 소형 냉장고 (40L)");
    const ok = await t.svc.approve(r.id, approveInput({ expectedVersion: v.version }));
    expect(ok.ok).toBe(true);
    const ev = t.calendar.events.get(r.id)!;
    expect(ev.description).toContain("기본 가전: 세탁기, 원도어 소형 냉장고 (40L)");
  });
});
