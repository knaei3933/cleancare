import { describe, expect, it } from "vitest";
import { loadOptions } from "../src/lib/config";
import {
  baseLabel,
  DEFAULT_PRICES,
  draftEstimate,
  mergePrices,
  retargetRows,
  savePrices,
  termChoicesFor,
  termOfLines,
  upgradeRow,
  type EditRow,
  type TermChoice,
} from "../src/lib/estimate";
import { bankLine, EMPTY_BANK, loadBank, overseasRemit, saveBank, validateBank, type BankAccount } from "../src/lib/bank";
import { noticesFor, noticeText, NOTICE_MAX_CHARS } from "../src/lib/kakao-notice";
import { approveInput, FIXED_NOW, sampleForm, savedData, setup } from "./helpers";

// 2년 요금을 견적에서 고르기 · 해외 송금 안내. 값은 모두 가짜.
const opts = loadOptions();
const rowsOf = (lines: { label: string; amount: number; check?: boolean }[]): EditRow[] => lines.map((l) => ({ label: l.label, amount: String(l.amount), check: !!l.check }));

describe("견적의 렌탈 기간 선택지", () => {
  it("2년 신청: 2년만 (2년 요금을 고를 수 있다)", () => {
    const { choices, appTermId } = termChoicesFor("2y", opts, DEFAULT_PRICES);
    expect(appTermId).toBe("2y");
    expect(choices.map((c) => c.id)).toEqual(["2y"]);
    expect(choices[0].prices.base).toEqual({ non_affiliate: 67500, affiliate: 60000, affiliate_review: null });
  });

  it("1년 신청: 1년만 (2년 줄이 섞이지 않는다)", () => {
    const { choices, appTermId } = termChoicesFor("1y", opts, DEFAULT_PRICES);
    expect(appTermId).toBe("1y");
    expect(choices.map((c) => c.id)).toEqual(["1y"]);
    expect(JSON.stringify(choices)).not.toContain("2년");
  });

  it.each([[""], ["10y"]])("예전 신청(기간 '%s'): 모든 기간에서 고른다", (t) => {
    const { choices, appTermId } = termChoicesFor(t, opts, DEFAULT_PRICES);
    expect(appTermId).toBe("");
    expect(choices.map((c) => c.id)).toEqual(["1y", "2y"]);
  });

  it("/admin/prices 에 넣은 2년 제휴＋후기·용량 업이 선택지에 나온다", () => {
    const p = mergePrices({ terms: { "2y": { base: { affiliate_review: 57000 }, upgradeWasher: 12000, upgradeFridge: 13000 } } });
    const c = termChoicesFor("2y", opts, p).choices[0];
    expect(c.prices.base.affiliate_review).toBe(57000);
    expect(upgradeRow("upgradeWasher", c)).toEqual({ label: "용량 업 (유료): 세탁기 6~7kg (2년)", amount: "12000", check: false });
  });

  it("견적 줄의 이름에서 기간을 찾는다 (예전 신청을 2년으로 보낸 뒤 고칠 때). 없으면 1년", () => {
    const all = termChoicesFor("", opts, DEFAULT_PRICES).choices;
    expect(termOfLines([{ label: baseLabel("affiliate", "2년") }], all, "1y")).toBe("2y");
    expect(termOfLines([{ label: "용량 업 (유료): 냉장고 140~170L (2년)" }], all, "1y")).toBe("2y");
    expect(termOfLines([{ label: "직접 쓴 줄" }], all, "1y")).toBe("1y");
  });
});

describe("기간·종류를 바꾸면 줄이 바뀐다", () => {
  const all = termChoicesFor("", opts, DEFAULT_PRICES).choices;
  const [y1, y2] = all as [TermChoice, TermChoice];

  it("2년 신청에서 제휴＋후기(가격표에 없음)를 고르면 0엔 + 확인 필요, 제휴는 60,000", () => {
    const rows = rowsOf(draftEstimate(savedData({ rentalTerm: "2y", wantsDiscount: "no" }), opts, DEFAULT_PRICES).lines);
    const ar = retargetRows(rows, { term: y2, tier: "non_affiliate" }, { term: y2, tier: "affiliate_review" });
    expect(ar[0]).toEqual({ label: baseLabel("affiliate_review", "2년"), amount: "0", check: true });
    const af = retargetRows(rows, { term: y2, tier: "non_affiliate" }, { term: y2, tier: "affiliate" });
    expect(af[0]).toEqual({ label: baseLabel("affiliate", "2년"), amount: "60000", check: false });
  });

  it("예전 신청: 1년 초안(확인 필요) → 2년을 고르면 기본 요금·용량 업 줄이 2년으로", () => {
    const d = draftEstimate({ ...savedData({ rentalTerm: "1y", wantsDiscount: "no", wantsUpgrade: "yes" }), rentalTerm: "" }, opts, DEFAULT_PRICES);
    const rows = rowsOf(d.lines);
    expect(rows[0].check).toBe(true);
    const out = retargetRows(rows, { term: y1, tier: "non_affiliate" }, { term: y2, tier: "non_affiliate" });
    expect(out[0]).toEqual({ label: baseLabel("non_affiliate", "2년"), amount: "67500", check: false });
    expect(out.filter((r) => r.label.startsWith("용량 업"))).toEqual([
      { label: "용량 업 (유료): 세탁기 6~7kg (2년)", amount: "0", check: true },
      { label: "용량 업 (유료): 냉장고 140~170L (2년)", amount: "0", check: true },
    ]);
    // 다시 1년으로: 1년 요금, 확인은 끝 (대표가 기간을 골랐다)
    const back = retargetRows(out, { term: y2, tier: "non_affiliate" }, { term: y1, tier: "non_affiliate" });
    expect(back[0]).toEqual({ label: baseLabel("non_affiliate", "1년"), amount: "45000", check: false });
  });

  it("예전 신청에서 기간을 고르지 않고 종류만 바꾸면 '기간 확인'은 남는다", () => {
    const rows = rowsOf(draftEstimate({ ...savedData({ rentalTerm: "1y", wantsDiscount: "no" }), rentalTerm: "" }, opts, DEFAULT_PRICES).lines);
    const out = retargetRows(rows, { term: y1, tier: "non_affiliate" }, { term: y1, tier: "affiliate" });
    expect(out[0]).toMatchObject({ amount: "40000", check: true, label: expect.stringContaining("예전 신청") });
  });

  it("대표가 금액을 고친 줄: 종류만 바꾸면 그대로, 기간을 바꾸면 이름만 새 기간 + 확인 필요", () => {
    const rows: EditRow[] = [{ label: baseLabel("non_affiliate", "1년"), amount: "44000", check: false }, { label: "직접 쓴 줄", amount: "100", check: false }];
    expect(retargetRows(rows, { term: y1, tier: "non_affiliate" }, { term: y1, tier: "affiliate" })).toEqual(rows);
    const t = retargetRows(rows, { term: y1, tier: "non_affiliate" }, { term: y2, tier: "non_affiliate" });
    expect(t[0]).toEqual({ label: baseLabel("non_affiliate", "2년"), amount: "44000", check: true });
    expect(t[1]).toEqual(rows[1]);
  });
});

describe("견적 보내기: 신청의 기간과 다른 기간은 서버가 거절", () => {
  const line = (term: string) => [{ label: baseLabel("non_affiliate", term), amount: 1000 }];
  it("2년 신청: 2y 로 보낼 수 있고 1y 는 거절", async () => {
    const t = await setup(FIXED_NOW, { requireEstimate: true });
    const r = await t.svc.submit(sampleForm({ rentalTerm: "2y" }));
    if (!r.ok) throw new Error(r.message);
    expect(await t.svc.saveEstimate(r.id, 0, { tier: "non_affiliate", term: "1y", lines: line("1년") })).toMatchObject({ ok: false, code: "INVALID" });
    expect(await t.svc.saveEstimate(r.id, 0, { tier: "non_affiliate", term: "2y", lines: line("2년") })).toEqual({ ok: true, version: 1 });
  });
  it("모르는 기간은 거절", async () => {
    const t = await setup(FIXED_NOW, { requireEstimate: true });
    const r = await t.svc.submit(sampleForm({ rentalTerm: "1y" }));
    if (!r.ok) throw new Error(r.message);
    expect(await t.svc.saveEstimate(r.id, 0, { tier: "non_affiliate", term: "5y", lines: line("1년") })).toMatchObject({ ok: false });
  });
  it("예전 신청(기간 없음): 2년으로 보낼 수 있고 승인까지 간다. 신청의 data 에 기간은 넣지 않는다", async () => {
    const t = await setup(FIXED_NOW, { requireEstimate: true });
    const r = await t.svc.submit(sampleForm());
    if (!r.ok) throw new Error(r.message);
    await t.db.query(`update applications set data = data - 'rentalTerm' where id = $1`, [r.id]);
    await savePrices(t.db, mergePrices({ terms: { "2y": { base: { affiliate_review: 57000 } } } }));
    expect(await t.svc.saveEstimate(r.id, 0, { tier: "affiliate_review", term: "2y", lines: [{ label: baseLabel("affiliate_review", "2년"), amount: 57000 }] })).toEqual({ ok: true, version: 1 });
    expect((await t.svc.agreeEstimate(r.token, 1)).ok).toBe(true);
    const v = (await t.svc.getForAdmin(r.id))!;
    expect((await t.svc.approve(r.id, approveInput({ expectedVersion: v.version }))).ok).toBe(true);
    expect((await t.svc.getForAdmin(r.id))!.data.rentalTerm).toBe("");
  });
});

// ───────── 해외 송금 ─────────

const DOMESTIC: BankAccount = { ...EMPTY_BANK, bankName: "가상은행", branch: "본점", accountType: "普通", accountNumber: "7654321", holder: "カ）サンプル" };
const OVERSEAS: BankAccount = {
  ...DOMESTIC,
  bankNameEn: "SAMPLE BANK, LTD.",
  swift: "smplJPJT",
  bankAddress: "1-2-3 SAMPLE, CHIYODA-KU, TOKYO 100-0000, JAPAN",
  branchCode: "999",
  holderEn: "SAMPLE CO., LTD.",
  holderAddress: "4-5-6 TEST, OSAKA 500-0000, JAPAN",
  holderPhone: "+81-6-0000-0000",
};

describe("입금 계좌의 해외 송금 칸", () => {
  it("비어 있으면 해외 송금 안내를 내지 않는다 (예전에 저장한 계좌도)", () => {
    expect(overseasRemit(DOMESTIC)).toBeNull();
    expect(overseasRemit(EMPTY_BANK)).toBeNull();
  });

  it("넣으면: SWIFT 는 대문자, 계좌 번호는 지점 번호 3자리 + 계좌 번호 7자리", async () => {
    const t = await setup();
    expect(await saveBank(t.db, { ...OVERSEAS, accountNumber: "765-4321" }, FIXED_NOW)).toEqual({ ok: true });
    const b = await loadBank(t.db);
    expect(b.swift).toBe("SMPLJPJT");
    expect(overseasRemit(b)).toMatchObject({ accountNumber: "9997654321", branchCode: "999", localAccount: "7654321", swift: "SMPLJPJT" });
    // 일본 안 이체의 한 줄은 그대로
    expect(bankLine(b)).toBe("가상은행 본점 普通 765-4321 カ）サンプル");
  });

  it("선택 칸(은행 주소·받는 사람)은 비우면 null", () => {
    const r = overseasRemit({ ...OVERSEAS, bankAddress: "", holderEn: "", holderAddress: "", holderPhone: "" })!;
    expect(r).toMatchObject({ bankAddress: null, holderEn: null, holderAddress: null, holderPhone: null });
  });

  it.each([
    ["SWIFT 모양", { swift: "SMPL-JP" }, "SWIFT"],
    ["지점 번호 3자리", { branchCode: "1012" }, "지점 번호"],
    ["계좌 7자리", { accountNumber: "12345678" }, "7자리"],
    ["영문 은행 이름", { bankNameEn: "가상 은행" }, "영문"],
    ["영문 받는 사람", { holderEn: "サンプル" }, "영문"],
    ["전화", { holderPhone: "phone" }, "전화"],
    ["필수 셋을 함께", { swift: "", branchCode: "" }, "함께"],
    ["일본 계좌 없이 해외만", { bankName: "", branch: "", accountType: "", accountNumber: "", holder: "" }, "먼저"],
  ])("틀린 값은 저장하지 않는다 (%s)", (_, over, msg) => {
    const r = validateBank({ ...OVERSEAS, ...over });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toContain(msg);
  });
});

describe("안내 문구·/my 의 해외 송금", () => {
  async function awaiting() {
    const t = await setup(FIXED_NOW, { requireEstimate: true });
    const r = await t.svc.submit(sampleForm());
    if (!r.ok) throw new Error(r.message);
    await t.svc.saveEstimate(r.id, 0, { tier: "non_affiliate", lines: [{ label: "기본", amount: 45000 }] });
    await t.svc.agreeEstimate(r.token, 1);
    const v0 = (await t.svc.getForAdmin(r.id))!;
    expect((await t.svc.approve(r.id, approveInput({ expectedVersion: v0.version }))).ok).toBe(true);
    return (await t.svc.getForAdmin(r.id))!;
  }

  it("칸이 비어 있으면 해외 송금 문구가 없고, 입금 안내도 예전 그대로", async () => {
    const v = await awaiting();
    const ns = noticesFor(v, { bank: DOMESTIC, viewUrl: null, options: opts });
    expect(ns.map((n) => n.kind)).toEqual(["payment_request", "payment_reminder"]);
    for (const n of ns) {
      expect(n.text).not.toContain("해외");
      expect(n.text).not.toContain("SWIFT");
    }
  });

  it("넣으면 '해외 송금 안내'가 따로 나오고, 필요한 값이 모두 들어간다 (짧게)", async () => {
    const v = await awaiting();
    const bank = (validateBank(OVERSEAS) as { ok: true; value: BankAccount }).value;
    const ns = noticesFor(v, { bank, viewUrl: "https://apply.example.jp/my#v=x", options: opts });
    expect(ns.map((n) => n.kind)).toEqual(["payment_request", "payment_overseas", "payment_reminder"]);
    const req = ns[0].text;
    expect(req).toContain("[해외 송금 시]");
    expect(req).not.toContain("SWIFT");
    const t = ns[1].text;
    expect(ns[1].title).toBe("해외 송금 안내");
    for (const s of [
      "[해외 송금 시]",
      "은행 (영문): SAMPLE BANK, LTD.",
      "SWIFT (BIC): SMPLJPJT",
      "은행 주소: 1-2-3 SAMPLE, CHIYODA-KU, TOKYO 100-0000, JAPAN",
      "계좌 번호: 9997654321",
      "지점 번호 999 + 계좌 번호 7654321",
      "받는 사람: SAMPLE CO., LTD.",
      "받는 사람 주소: 4-5-6 TEST, OSAKA 500-0000, JAPAN",
      "받는 사람 전화: +81-6-0000-0000",
      "송금 목적: 렌탈 이용료",
      `송금 메모: ${v.refNo} 성함`,
      "받는 사람 이름은 통장 명의와 똑같이",
      "송금 수수료는 고객님 부담",
      "49,500엔 (JPY)",
    ]) expect(t).toContain(s);
    // 스마폰에서 읽을 길이: 한 통 600자·25줄 안
    expect(t.length).toBeLessThanOrEqual(600);
    expect(t.split("\n").length).toBeLessThanOrEqual(25);
    expect(t.length).toBeLessThanOrEqual(NOTICE_MAX_CHARS);
    // 비어 있는 선택 칸은 줄째 없다
    const t2 = noticeText("payment_overseas", v, { bank: { ...bank, holderEn: "", holderAddress: "", holderPhone: "", bankAddress: "" }, viewUrl: null, options: opts });
    expect(t2).not.toContain("받는 사람:");
    expect(t2).not.toContain("받는 사람 주소");
    expect(t2).not.toContain("받는 사람 전화");
    expect(t2).not.toContain("은행 주소");
    expect(t2).toContain("SWIFT (BIC): SMPLJPJT");
  });
});
