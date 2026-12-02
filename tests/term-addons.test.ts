import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ADDON_PRICING_TERM, addonPriceForTerm, addonTermMultiplier, addonTermPercent, withAddonPrices } from "../src/lib/addons";
import { readCombo, TAX_NOTE } from "../src/lib/ai/combo";
import { faqEntries, SELECT_MARKER } from "../src/lib/ai/faq-select";
import { readItemsAsk } from "../src/lib/ai/items";
import { FAQ_GEN_MARKER, kakaoReply } from "../src/lib/ai/kakao-reply";
import { fillFaq, numberTokens } from "../src/lib/ai/knowledge";
import { HANDOFF_TEXT } from "../src/lib/ai/policy";
import { aiRuntime } from "../src/lib/ai/runtime";
import { loadOptions } from "../src/lib/config";
import { addonLines, DEFAULT_PRICES, draftEstimate, priceFields, savePrices } from "../src/lib/estimate";
import { dataToRaw } from "../src/lib/form";
import type { ApplicationData } from "../src/lib/validation";
import { isJudge, startFakeLlm, type FakeRequest } from "./fake-llm";
import { sampleForm, savedData, setup } from "./helpers";

/**
 * 대표의 결정 (2026-12-02, fix/term-pricing): 2년 렌탈은 추가렌탈·가구렌탈의 1년 값 × 1.5 (150%) — 신청서·견적·챗봇·FAQ 모두.
 * 기본 가전렌탈의 2년 요금·용량 업 등은 그대로. 에어컨(상담)은 2년도 상담.
 * 이미 보낸 견적·저장된 값은 바뀌지 않는다 (초안만 계산). 그 전의 2년 신청도 지금의 규칙(× 1.5)으로 계산하고 견적에 알리는 줄을 붙인다.
 * 시험용 DB (메모리)·가상 손님·가짜 AI (127.0.0.1) 만. 기대값은 대표의 표에서 손으로 (침대 싱글 16,000 → 2년 24,000 등).
 */
const opts = loadOptions();
const ROOT = path.resolve(import.meta.dirname, "..");
const RAW = readFileSync(path.join(ROOT, "content/ai/faq-ko.md"), "utf8");
const APPLY = "https://cleancare.package-lab.com/apply";
const FAQ = fillFaq(RAW, APPLY);
const NOTICE = { label: "안내: 2년 렌탈의 추가 렌탈·렌탈 가구는 1년 가격의 1.5배(150%)로 안내드립니다", amount: 0 };
const addonsOf = (lines: { label: string; amount: number; check?: boolean }[]) => lines.filter((l) => l.label.startsWith("렌탈 가구:") || l.label.startsWith("추가 렌탈:"));

describe("비율 (addons.ts — 한 곳)", () => {
  it("1년 100%, 2년 150%, 기간 없음·모르는 기간 100%, 상담(null)은 상담", () => {
    expect(addonTermMultiplier("1y")).toBe(1);
    expect(addonTermMultiplier("2y")).toBe(1.5);
    expect(addonTermPercent("2y")).toBe(150);
    expect(addonTermPercent("__proto__")).toBe(100);
    expect(addonTermMultiplier("")).toBe(1);
    expect(addonTermMultiplier(undefined)).toBe(1);
    expect(addonTermMultiplier("3y")).toBe(1);
    expect(addonTermMultiplier("__proto__")).toBe(1);
    expect(addonPriceForTerm(16000, "2y")).toBe(24000);
    expect(addonPriceForTerm(500, "2y")).toBe(750);
    expect(addonPriceForTerm(1500, "2y")).toBe(2250);
    // 1엔 미만은 버린다 (지금의 값은 500엔 단위라 나오지 않는다. 관리 화면에서 홀수 값을 넣었을 때)
    expect(addonPriceForTerm(1001, "2y")).toBe(1501);
    expect(addonPriceForTerm(16000, "1y")).toBe(16000);
    expect(addonPriceForTerm(null, "2y")).toBeNull();
  });

  it("신청서의 값: price = 1년, priceByTerm = 기간마다 (1년 16,000 / 2년 24,000, 에어컨은 둘 다 상담)", () => {
    const o = withAddonPrices(opts, DEFAULT_PRICES.addons);
    const item = (id: string) => o.addonGroups.flatMap((g) => g.items).find((x) => x.id === id)!;
    expect(item("bed_single")).toMatchObject({ price: 16000, priceByTerm: { "1y": 16000, "2y": 24000 } });
    expect(item("tv32")).toMatchObject({ price: 17000, priceByTerm: { "1y": 17000, "2y": 25500 } });
    expect(item("power_strip")).toMatchObject({ price: 500, priceByTerm: { "1y": 500, "2y": 750 } });
    expect(item("aircon")).toMatchObject({ price: null, priceByTerm: { "1y": null, "2y": null } });
  });

  it("관리 화면의 칸 이름: 1년 값 (2년은 × 1.5)", () => {
    expect(priceFields(opts).filter((f) => f.key.startsWith("addon.")).every((f) => f.group.endsWith("(1년 값. 2년은 × 1.5)"))).toBe(true);
  });
});

describe("견적 초안 (draftEstimate·addonLines)", () => {
  const form = { addons: ["bed_single", "tv32", "curtain", "aircon", "power_strip"], addonQty_curtain: "2", addonQty_power_strip: "3" };

  it("새 신청에는 값 규칙의 표시(addonPricing = term)가 붙는다", () => {
    expect(savedData(form).addonPricing).toBe(ADDON_PRICING_TERM);
  });

  it("1년: 1년 값 그대로", () => {
    const lines = addonsOf(draftEstimate(savedData({ ...form, rentalTerm: "1y" }), opts, DEFAULT_PRICES).lines);
    expect(lines).toHaveLength(5);
    const byName = (k: string) => lines.find((l) => l.label.includes(k))!;
    expect(byName("(싱글)").amount).toBe(16000);
    expect(byName("TV (32인치)").amount).toBe(17000);
    expect(byName("커텐").amount).toBe(10000);
    expect(byName("멀티탭").amount).toBe(1500);
    expect(byName("에어컨")).toMatchObject({ amount: 0, check: true });
    for (const l of lines) expect(l.label).not.toContain("× 1.5]");
  });

  it("2년: 1년 값 × 1.5 (줄에 1년 값과 × 1.5 를 적는다), 수량은 그 값 × 수량, 에어컨은 상담 그대로", () => {
    const lines = addonsOf(draftEstimate(savedData({ ...form, rentalTerm: "2y" }), opts, DEFAULT_PRICES).lines);
    const byName = (k: string) => lines.find((l) => l.label.includes(k))!;
    expect(byName("(싱글)")).toMatchObject({ amount: 24000 });
    expect(byName("(싱글)").check).toBeUndefined();
    expect(byName("(싱글)").label).toContain("[2년: 1년 16,000엔 × 1.5]");
    expect(byName("TV (32인치)").amount).toBe(25500);
    expect(byName("커텐")).toMatchObject({ amount: 15000 });
    expect(byName("커텐").label).toContain("(1개 7,500엔) [2년: 1년 5,000엔 × 1.5]");
    expect(byName("멀티탭").amount).toBe(2250);
    expect(byName("에어컨")).toMatchObject({ amount: 0, check: true });
    for (const l of lines) expect(l.label.length).toBeLessThanOrEqual(100);
  });

  it("2년: 기본 가전렌탈·용량 업·자전거도 1년 × 1.5 (67,500·10,500·15,000, 대표 12/02)", () => {
    const d = savedData({ ...form, rentalTerm: "2y", wantsDiscount: "no", wantsUpgrade: "yes", bicycle: "yes" });
    const lines = draftEstimate(d, opts, DEFAULT_PRICES).lines;
    expect(lines[0]).toMatchObject({ amount: 67500 });
    expect(lines.filter((l) => l.label.startsWith("용량 업")).map((l) => l.amount)).toEqual([10500, 10500]);
    expect(lines.find((l) => l.label.startsWith("자전거 렌탈"))).toEqual({ label: "자전거 렌탈 [2년: 1년 10,000엔 × 1.5]", amount: 15000, check: true });
  });

  it("관리 화면에서 바꾼 1년 값(가짜 값)에서 계산한다 (2년 = 바꾼 값 × 1.5)", () => {
    const p = structuredClone(DEFAULT_PRICES);
    p.addons.bed_single = 17000;
    const l = addonLines(savedData({ addons: ["bed_single"], rentalTerm: "2y" }), opts, p, "2y");
    expect(l[0].amount).toBe(25500);
  });

  it("그 전의 신청 (표시 없음, 신청서가 2년에도 1년 값을 보여 주던 때)도 2년은 × 1.5, 확인 필요 없이 + 추가 렌탈·가구의 줄 뒤에 알리는 0엔 줄 (대표 12/02)", () => {
    const { addonPricing: _x, ...old } = savedData({ ...form, rentalTerm: "2y" });
    const all = draftEstimate(old as ApplicationData, opts, DEFAULT_PRICES).lines;
    const bed = addonsOf(all).find((l) => l.label.includes("(싱글)"))!;
    expect(bed.amount).toBe(24000);
    expect(bed.check).toBeUndefined();
    expect(bed.label).toContain("[2년: 1년 16,000엔 × 1.5]");
    // 알리는 줄은 추가 렌탈·가구의 줄 바로 뒤에 하나
    const i = all.findIndex((l) => l.label.startsWith("안내:"));
    expect(all[i]).toEqual(NOTICE);
    expect(all[i - 1].label.startsWith("렌탈 가구:") || all[i - 1].label.startsWith("추가 렌탈:")).toBe(true);
    expect(all.filter((l) => l.label.startsWith("안내:"))).toHaveLength(1);
    // 추가 렌탈·가구의 줄의 확인 필요는 원래 있던 것(에어컨 상담)뿐 (기본 요금·기타 추가의 확인은 따로)
    expect(addonsOf(all).filter((l) => l.check).map((l) => l.label)).toEqual([expect.stringContaining("에어컨")]);
  });

  it("알리는 줄이 없는 때: 새 신청서의 신청 / 1년 / 추가 렌탈·가구를 고르지 않음", () => {
    const has = (d: ApplicationData) => draftEstimate(d, opts, DEFAULT_PRICES).lines.some((l) => l.label.startsWith("안내:"));
    expect(has(savedData({ ...form, rentalTerm: "2y" }))).toBe(false);
    const { addonPricing: _y, ...old1 } = savedData({ ...form, rentalTerm: "1y" });
    expect(has(old1 as ApplicationData)).toBe(false);
    expect(addonsOf(draftEstimate(old1 as ApplicationData, opts, DEFAULT_PRICES).lines).find((l) => l.label.includes("(싱글)"))).toEqual({ label: "렌탈 가구: 침대 프레임+매트리스+커버 (싱글)", amount: 16000 });
    const { addonPricing: _z, ...oldNone } = savedData({ rentalTerm: "2y" });
    expect(has(oldNone as ApplicationData)).toBe(false);
  });
});

describe("저장된 값은 바뀌지 않는다 (서비스·시험용 DB)", () => {
  it("보낸 견적의 줄·합계는 그대로. 새 초안만 새 규칙", async () => {
    const t = await setup(undefined, { requireEstimate: true });
    const r = await t.svc.submit(sampleForm({ name: "가상 2년손님", kakaoId: "term_demo_01", rentalTerm: "2y", addons: ["bed_single"] }));
    if (!r.ok) throw new Error(r.message);
    const draft = (await t.svc.draftEstimateFor(r.id))!;
    expect(draft.lines.find((l) => l.label.includes("(싱글)"))!.amount).toBe(24000);
    // 대표가 (예전처럼) 16,000엔으로 보낸 견적
    const sent = [
      { label: "기본 가전렌탈 2년", amount: 60000 },
      { label: "렌탈 가구: 침대 (싱글)", amount: 16000 },
    ];
    expect(await t.svc.saveEstimate(r.id, 0, { tier: "affiliate_review", lines: sent })).toEqual({ ok: true, version: 1 });
    // 값 설정을 바꿔도 (가짜 값) 보낸 견적은 그대로
    const p = structuredClone(DEFAULT_PRICES);
    p.addons.bed_single = 20000;
    await savePrices(t.db, p);
    const v = (await t.svc.getForAdmin(r.id))!;
    expect(v.estimate!.lines).toEqual(sent);
    expect(v.estimate!.subtotal).toBe(76000);
    expect((await t.svc.draftEstimateFor(r.id))!.lines.find((l) => l.label.includes("(싱글)"))!.amount).toBe(30000);
  });

  it("그 전의 신청을 고객이 아무것도 바꾸지 않고 저장해도 바뀐 것으로 치지 않는다 (승인된 신청이 그대로)", async () => {
    const t = await setup();
    const r = await t.svc.submit(sampleForm({ name: "가상 예전손님", kakaoId: "term_demo_02", rentalTerm: "2y", addons: ["bed_single"] }));
    if (!r.ok) throw new Error(r.message);
    // 그 전의 신청처럼: 값 규칙의 표시를 지운다 (시험용 DB)
    await t.db.query("update applications set data = data - 'addonPricing' where id = $1", [r.id]);
    const before = (await t.svc.getForAdmin(r.id))!;
    expect(before.data.addonPricing).toBeUndefined();
    const res = await t.svc.updateByCustomer(r.token, { ...sampleForm(), ...dataToRaw(before.data), privacyConsent: "yes", calendarConsent: "yes" }, before.version);
    expect(res.ok).toBe(true);
    const after = (await t.svc.getForAdmin(r.id))!;
    expect(after.version).toBe(before.version);
    expect(after.data.addonPricing).toBeUndefined();
    expect((await t.svc.history(r.id)).some((h) => h.action === "changed")).toBe(false);
    // 초안은 × 1.5 + 알리는 줄 (대표 12/02). DB 의 신청은 그대로 (위)
    const d = (await t.svc.draftEstimateFor(r.id))!;
    expect(d.lines.find((l) => l.label.includes("(싱글)"))).toMatchObject({ amount: 24000 });
    expect(d.lines.find((l) => l.label.startsWith("안내:"))).toEqual(NOTICE);
  });

  it("그 전의 신청을 고객이 새 신청서로 고치면 (새 값을 보고 보냄) 새 규칙", async () => {
    const t = await setup();
    const r = await t.svc.submit(sampleForm({ name: "가상 예전손님2", kakaoId: "term_demo_03", rentalTerm: "2y", addons: ["bed_single"] }));
    if (!r.ok) throw new Error(r.message);
    await t.db.query("update applications set data = data - 'addonPricing' where id = $1", [r.id]);
    const before = (await t.svc.getForAdmin(r.id))!;
    const res = await t.svc.updateByCustomer(r.token, { ...sampleForm(), ...dataToRaw(before.data), roomNumber: "202", privacyConsent: "yes", calendarConsent: "yes" }, before.version);
    expect(res.ok).toBe(true);
    const after = (await t.svc.getForAdmin(r.id))!;
    expect(after.data.addonPricing).toBe(ADDON_PRICING_TERM);
    const d = (await t.svc.draftEstimateFor(r.id))!;
    expect(d.lines.find((l) => l.label.includes("(싱글)"))).toMatchObject({ amount: 24000 });
    expect(d.lines.some((l) => l.label.startsWith("안내:"))).toBe(false); // 새 신청서에서 2년 값을 보았다
  });

  it("그 전의 2년 신청: 알리는 줄이 든 견적을 보낼 수 있고 (확인 필요 아님), 손님의 견적에 그 줄이 보인다. 보낸 뒤 값 설정을 바꿔도 그대로", async () => {
    const t = await setup(undefined, { requireEstimate: true });
    const r = await t.svc.submit(sampleForm({ name: "가상 예전손님3", kakaoId: "term_demo_04", rentalTerm: "2y", addons: ["bed_single"] }));
    if (!r.ok) throw new Error(r.message);
    await t.db.query("update applications set data = data - 'addonPricing' where id = $1", [r.id]);
    const d = (await t.svc.draftEstimateFor(r.id))!;
    const lines = d.lines.map((l) => ({ ...l, check: false })); // 대표가 확인 필요(2년 제휴+후기 등)를 확인했다고 보고
    const res = await t.svc.saveEstimate(r.id, 0, { tier: d.tier, lines: lines.map((l) => (l.amount === 0 && l.label.startsWith("기본 가전렌탈") ? { ...l, amount: 55000 } : l)) });
    expect(res).toEqual({ ok: true, version: 1 });
    const mine = (await t.svc.getForCustomer(r.token))!;
    expect(mine.estimate!.lines.some((l) => l.label === NOTICE.label && l.amount === 0)).toBe(true);
    expect(mine.estimate!.lines.find((l) => l.label.includes("(싱글)"))!.amount).toBe(24000);
    const p = structuredClone(DEFAULT_PRICES);
    p.addons.bed_single = 20000;
    await savePrices(t.db, p);
    expect((await t.svc.getForCustomer(r.token))!.estimate!.lines.find((l) => l.label.includes("(싱글)"))!.amount).toBe(24000);
  });
});

describe("챗봇 (readItemsAsk·readCombo)", () => {
  const money = (t: string) => numberTokens(t).filter((x) => x.endsWith("엔"));

  it("FAQ: 「2년 = 1년의 1.5배」 의 줄 (예전의 규칙의 글은 없다)", () => {
    const e = faqEntries(FAQ);
    expect(e.some((x) => x.startsWith("추가렌탈·가구렌탈의 2년 렌탈 요금은 1년 안내 기준 금액의 1.5배이며, 에어컨처럼 금액이 상담인 품목은 2년도 상담으로 안내하고"))).toBe(true);
    expect(FAQ).not.toContain("2배나 기본 요금의 비율로 계산하지 않으며");
    expect(FAQ).not.toMatch(/2배|두 배/);
    expect(FAQ).not.toContain("가구의 2년 요금은 담당자가 확인 후 안내드립니다");
  });

  it.each([
    ["가구 2년은 얼마예요?", "가구렌탈(2년, 1개·1세트, 1년 금액의 1.5배)", ["· 침대 프레임+매트리스+커버 (싱글) 24,000엔", "· 침대 프레임+매트리스+커버 (세미더블) 39,000엔", "· 커텐 7,500엔"]],
    ["추가렌탈 2년 가격 알려주세요", "추가렌탈(2년, 1개, 1년 금액의 1.5배)", ["· 청소기 6,000엔", "· TV (32인치) 25,500엔", "· 에어컨 상담"]],
    ["2년 렌탈하면 추가렌탈 뭐 있어요?", "추가렌탈(2년, 1개, 1년 금액의 1.5배)", ["· 전기포트 2,250엔"]],
  ])("목록: %s", (q, head, rows) => {
    const a = readItemsAsk(q, FAQ, APPLY)!;
    expect(a.kind).toBe("list");
    expect(a.text.startsWith(head)).toBe(true);
    for (const r of rows) expect(a.text.split("\n")).toContain(r);
    expect(a.text.endsWith(TAX_NOTE)).toBe(true);
  });

  it.each([
    ["TV 2년 렌탈하면 얼마?", `TV (32인치) 렌탈의 안내 기준 금액(2년)은 1개 25,500엔(1년 17,000엔의 1.5배)입니다. ${TAX_NOTE}`],
    ["2년이면 커튼 얼마예요?", `커텐 렌탈의 안내 기준 금액(2년)은 1개 7,500엔(1년 5,000엔의 1.5배)입니다. ${TAX_NOTE}`],
    ["TV 1년 렌탈하면 얼마?", `TV (32인치) 렌탈의 안내 기준 금액(1년)은 1개 17,000엔입니다. ${TAX_NOTE}`],
  ])("품목 하나: %s", (q, text) => {
    expect(readItemsAsk(q, FAQ, APPLY)).toEqual({ kind: "one", text });
  });

  it("에어컨은 2년도 상담 (값을 말하지 않는다)", () => {
    const a = readItemsAsk("에어컨 2년 렌탈은요?", FAQ, APPLY)!;
    expect(a.text.startsWith("에어컨 렌탈은 금액이 정해져 있지 않아 상담으로")).toBe(true);
    expect(money(a.text)).toEqual([]);
  });

  it("1년과 2년을 함께 말하면 계산하지 않는다", () => {
    expect(readItemsAsk("TV 1년이랑 2년 얼마예요?", FAQ, APPLY)).toBeNull();
    expect(readCombo("TV랑 오븐 1년이랑 2년 얼마예요?", FAQ)).toBeNull();
  });

  it("조합 2년: 품목마다 1년 값 × 1.5, 합계 (TV 25,500 + 오븐 10,500 = 36,000엔) + 「1.5배」 의 한마디", () => {
    const c = readCombo("TV랑 오븐 2년 빌리면 얼마예요?", FAQ)!;
    expect(c.mode).toBe("exact");
    expect(c.text).toContain("안내 기준 금액(2년)은 TV (32인치) 25,500엔 × 1개 = 25,500엔, 오븐 10,500엔 × 1개 = 10,500엔, 합계 36,000엔입니다.");
    expect(c.text).toContain("2년 렌탈의 추가렌탈·가구렌탈 금액은 1년 금액의 1.5배입니다.");
    expect(c.totals).toEqual(["36000엔"]);
    // 1년은 그대로
    expect(readCombo("TV랑 오븐 빌리면 얼마예요?", FAQ)!.totals).toEqual(["24000엔"]);
  });

  it("조합 2년의 애매한 개수·에어컨: 합계 없음 (규칙은 그대로)", () => {
    const c = readCombo("2년으로 전기포트 2개랑 토스터 얼마예요?", FAQ)!;
    expect(c.mode).toBe("unit_only");
    expect(c.text).toContain("1개의 안내 기준 금액(2년)은 전기포트 2,250엔, 토스터 4,500엔입니다.");
    const a = readCombo("에어컨이랑 TV 2대 2년이면 얼마예요?", FAQ)!;
    expect(a.mode).toBe("unit_only");
    expect(a.totals).toEqual([]);
  });

  it("기본 가전렌탈과 함께인 2년 조합은 계산하지 않는다 (기본 요금의 2년은 따로)", () => {
    expect(readCombo("가전 기본렌탈 2년에 서큘레이터 추가하면?", FAQ)).toBeNull();
  });
});

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});
const sysOf = (q: FakeRequest) => String(q.body?.messages?.[0]?.content ?? "");

describe("kakaoReply (가짜 AI)", () => {
  async function ask(q: string, gen: string) {
    const f = await startFakeLlm((r) => (sysOf(r).startsWith(SELECT_MARKER) ? { content: "1" } : sysOf(r).startsWith(FAQ_GEN_MARKER) ? { content: gen } : isJudge(r) ? { content: "아니요" } : { content: HANDOFF_TEXT }));
    closers.push(f.close);
    const reply = aiRuntime({ PUBLIC_BASE_URL: "https://cleancare.package-lab.com" }, ROOT).reply;
    return { r: await kakaoReply(q, { ...reply, llm: { baseUrl: f.baseUrl, model: "m", apiKey: null, timeoutMs: 2000 } }), f };
  }

  it("「침대 밑 수납함 2년 얼마?」 → AI 없이 3,000엔 (1년 2,000엔의 1.5배)", async () => {
    const { r, f } = await ask("침대 밑 수납함 2년 얼마?", "x");
    expect((r as { text: string }).text).toBe(`침대 밑 수납함 렌탈의 안내 기준 금액(2년)은 1개 3,000엔(1년 2,000엔의 1.5배)입니다. ${TAX_NOTE}`);
    expect(f.requests).toHaveLength(0);
  });

  it("「TV랑 오븐 2년 빌리면 얼마예요?」 → AI 가 1년 값으로 합계를 쓰면 (24,000엔) 계산한 2년의 문장으로", async () => {
    const { r } = await ask("TV랑 오븐 2년 빌리면 얼마예요?", `TV 17,000엔, 오븐 7,000엔, 합계 24,000엔입니다. ${TAX_NOTE}`);
    const t = (r as { text: string }).text;
    expect(t).toContain("합계 36,000엔");
    expect(t).not.toContain("24,000");
  });

  it("「TV랑 오븐 2년 빌리면 얼마예요?」 → AI 가 계산한 문장을 옮기면 그 답", async () => {
    const c = readCombo("TV랑 오븐 2년 빌리면 얼마예요?", FAQ)!;
    const { r } = await ask("TV랑 오븐 2년 빌리면 얼마예요?", c.text);
    expect((r as { text: string }).text).toBe(c.text);
  });
});
