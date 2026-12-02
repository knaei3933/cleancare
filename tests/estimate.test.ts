import { describe, expect, it } from "vitest";
import { estimateStage } from "../src/lib/applications";
import { loadOptions } from "../src/lib/config";
import {
  DEFAULT_PRICES,
  draftEstimate,
  loadPrices,
  mergePrices,
  parsePriceForm,
  savePrices,
  totalsOf,
  validateEstimateInput,
  estimateRequiredFromEnv,
  type EstimateLine,
} from "../src/lib/estimate";
import { FakeSheetsClient } from "../src/lib/sheets/types";
import { HEADER, rowFor, SheetSync, sheetLayout, STATUS_LABEL } from "../src/lib/sheets/sync";
import { dataToRaw } from "../src/lib/form";

import { approveInput, sampleForm, savedData, setup } from "./helpers";

// 견적: 대표가 견적 → 고객이 /my 에서 동의 → 대표가 승인 → 캘린더. 가상 값만 쓴다.
const opts = loadOptions();
const LINES: EstimateLine[] = [
  { label: "기본 가전렌탈 1년 (비제휴)", amount: 45000 },
  { label: "자전거 렌탈", amount: 10000 },
];
const consent = { privacyConsent: "yes", calendarConsent: "yes" };

async function world(requireEstimate = true) {
  const t = await setup(undefined, { requireEstimate });
  const r = await t.svc.submit(sampleForm({ name: "가상 견적고객", kakaoId: "estimate_demo_01", wantsDiscount: "no", bicycle: "yes" }));
  if (!r.ok) throw new Error(r.message);
  const view = async () => (await t.svc.getForAdmin(r.id))!;
  return { ...t, id: r.id, token: r.token, view };
}

describe("가격표 → 견적 초안", () => {
  it("제휴 부동산 + 할인 희망이면 제휴＋후기(38,000), 아니면 비제휴(45,000). 기본·희망 가전은 기본 요금에 포함 (고른 기본 가전은 0엔 줄로 적는다, 희망 가전은 줄 없음)", () => {
    const d = savedData({ wantsDiscount: "yes", wantsUpgrade: "no", bicycle: "no", floorSheet: "none", otherExtras: "", desiredAppliances: ["kettle", "dryer"] });
    // fix/partner-agents: 종류는 고른 부동산의 제휴 표시로 (샘플의 "가상부동산" 을 제휴로 둔다)
    const a = draftEstimate(d, opts, DEFAULT_PRICES, [d.realEstateAgency]);
    expect(a.tier).toBe("affiliate_review");
    expect(a.lines).toEqual([
      { label: expect.stringContaining("제휴 부동산＋후기"), amount: 38000 },
      { label: "기본 가전 (기본 요금에 포함): 세탁기, 냉장고", amount: 0 },
    ]);
    const b = draftEstimate({ ...d, wantsDiscount: false }, opts, DEFAULT_PRICES);
    expect(b.lines[0].amount).toBe(45000);
  });

  it("용량 업은 유료 (1년은 가격표의 값, 확인 필요 없음). 바닥 시트·자전거는 가격표의 값 + 확인 필요, 글로 적은 추가 가전·가구·기타는 0 + 확인 필요", () => {
    const d = savedData({ wantsUpgrade: "yes", floorSheet: "6to10", bicycle: "yes", extraAppliances: "선풍기", rentalFurniture: "싱글침대", otherExtras: "냉장고 시트" });
    const { lines } = draftEstimate(d, opts, DEFAULT_PRICES);
    const by = (s: string) => lines.find((l) => l.label.includes(s))!;
    expect(by("세탁기 6~7kg")).toEqual({ label: "용량 업 (유료): 세탁기 6~7kg (1년)", amount: 7000 });
    expect(by("냉장고 140~170L")).toEqual({ label: "용량 업 (유료): 냉장고 140~170L (1년)", amount: 7000 });
    expect(by("바닥 보호 시트 6~10조")).toMatchObject({ amount: 12000, check: true });
    expect(by("자전거")).toMatchObject({ amount: 10000, check: true });
    expect(by("추가 가전: 선풍기")).toMatchObject({ amount: 0, check: true });
    expect(by("렌탈 가구: 싱글침대")).toMatchObject({ amount: 0, check: true });
    expect(by("기타 추가: 냉장고 시트")).toMatchObject({ amount: 0, check: true });
  });

  it("서비스 종류가 '기타'면 기본 요금은 0 + 확인 필요", () => {
    const { lines } = draftEstimate(savedData({ serviceType: "other" }), opts, DEFAULT_PRICES);
    expect(lines[0]).toMatchObject({ amount: 0, check: true });
  });

  it("대표가 고친 가격 설정을 쓴다. 이상한 저장값은 처음 값으로", async () => {
    const { db } = await setup();
    expect(await loadPrices(db)).toEqual(DEFAULT_PRICES);
    const f = parsePriceForm((k) => ({ "term.1y.base.non_affiliate": "50,000", taxRatePercent: "10" })[k] ?? "1000", opts);
    expect(f.ok).toBe(true);
    if (!f.ok) return;
    await savePrices(db, f.value);
    const p = await loadPrices(db);
    expect(p.terms["1y"].base.non_affiliate).toBe(50000);
    expect(p.bicycle).toBe(1000);
    expect(draftEstimate(savedData({ wantsDiscount: "no" }), opts, p).lines[0].amount).toBe(50000);
    expect(mergePrices({ taxRatePercent: -1, bicycle: 1.5, base: { affiliate: "x" } })).toEqual(DEFAULT_PRICES);
    expect(parsePriceForm(() => "-5", opts).ok).toBe(false);
    expect(parsePriceForm((k) => (k === "taxRatePercent" ? "101" : "1"), opts).ok).toBe(false);
  });
});

describe("합계와 검사 (엔·정수·0 이상)", () => {
  it("소비세 10% 는 1엔 미만 버림", () => {
    expect(totalsOf(LINES, 10)).toEqual({ subtotal: 55000, tax: 5500, total: 60500 });
    expect(totalsOf([{ label: "x", amount: 1999 }], 10)).toEqual({ subtotal: 1999, tax: 199, total: 2198 });
  });

  it.each([
    [{ tier: "vip", lines: LINES }, "종류"],
    [{ tier: "affiliate", lines: [] }, "하나 이상"],
    [{ tier: "affiliate", lines: [{ label: "x", amount: -1 }] }, "0 이상"],
    [{ tier: "affiliate", lines: [{ label: "x", amount: 1.5 }] }, "정수"],
    [{ tier: "affiliate", lines: [{ label: "x", amount: 10_000_001 }] }, "이하"],
    [{ tier: "affiliate", lines: [{ label: "  ", amount: 1 }] }, "이름"],
    [{ tier: "affiliate", lines: [{ label: "가".repeat(101), amount: 1 }] }, "100자"],
    [{ tier: "affiliate", lines: Array.from({ length: 41 }, () => ({ label: "x", amount: 1 })) }, "40개"],
  ])("거절: %j", (input, msg) => {
    const r = validateEstimateInput(input);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toContain(msg);
  });

  it("'49,500엔' 같은 글자 금액도 숫자로", () => {
    const r = validateEstimateInput({ tier: "affiliate", lines: [{ label: " 기본 ", amount: "49,500엔" }] });
    expect(r).toEqual({ ok: true, tier: "affiliate", lines: [{ label: "기본", amount: 49500 }] });
  });

  it("ESTIMATE_REQUIRED 는 on(기본)/off 만", () => {
    expect(estimateRequiredFromEnv({})).toBe(true);
    expect(estimateRequiredFromEnv({ ESTIMATE_REQUIRED: "off" })).toBe(false);
    expect(() => estimateRequiredFromEnv({ ESTIMATE_REQUIRED: "no" })).toThrow();
  });
});

describe("견적 → 동의 → 승인 → 캘린더", () => {
  it("견적이 없거나 동의가 없으면 승인할 수 없다. 동의하면 승인되고 일정에 합계가 들어간다 (feat/confirm-flow: 드라이버용 이름·카카오톡 ID 도)", async () => {
    const { svc, calendar, id, token, view } = await world();
    expect(estimateStage(await view())).toBe("draft");
    const no1 = await svc.approve(id, approveInput());
    expect(no1).toMatchObject({ ok: false, code: "ESTIMATE_REQUIRED" });

    const checked = await svc.saveEstimate(id, 0, { tier: "non_affiliate", lines: [{ label: "확인 안 한 줄", amount: 0, check: true }] });
    expect(checked).toMatchObject({ ok: false, code: "INVALID" });
    const s1 = await svc.saveEstimate(id, 0, { tier: "non_affiliate", lines: LINES });
    expect(s1).toEqual({ ok: true, version: 1 });
    const v1 = await view();
    expect(estimateStage(v1)).toBe("awaiting");
    expect(v1.estimate).toMatchObject({ version: 1, subtotal: 55000, tax: 5500, total: 60500, taxRate: 10, agreedVersion: null });
    expect(v1.version).toBe(1); // 견적은 신청의 version 을 바꾸지 않는다 (고객이 고치던 화면이 막히지 않게)
    expect(await svc.approve(id, approveInput())).toMatchObject({ ok: false, code: "ESTIMATE_REQUIRED" });

    expect(await svc.agreeEstimate(token, 2)).toMatchObject({ ok: false, code: "ESTIMATE_CONFLICT" });
    expect(await svc.agreeEstimate("x".repeat(43), 1)).toMatchObject({ ok: false });
    expect(await svc.agreeEstimate(token, 1)).toEqual({ ok: true });
    expect(await svc.agreeEstimate(token, 1)).toMatchObject({ ok: false, code: "ESTIMATE_CONFLICT" }); // 두 번은 안 됨
    const v2 = await view();
    expect(estimateStage(v2)).toBe("agreed");
    expect(v2.estimate!.agreedAt).toBeInstanceOf(Date);
    expect(v2.adminAttention).toBe(true);

    expect(await svc.approve(id, approveInput())).toEqual({ ok: true });
    const ev = calendar.events.get(id)!;
    expect(ev.description).toContain("견적 합계: 60,500엔 (세금 포함, 세전 55,000엔, 견적 v1)");
    expect(ev.description).toContain("이름: 가상 견적고객");
    expect(ev.description).toContain("카카오톡 ID: estimate_demo_01");
    expect(JSON.stringify(ev)).not.toContain(token);
    const actions = (await svc.history(id)).map((h) => h.action);
    expect(actions).toEqual(["created", "estimate_issued", "estimate_agreed", "approved"]);
    // 승인된 신청의 견적은 고칠 수 없다
    expect(await svc.saveEstimate(id, 1, { tier: "non_affiliate", lines: LINES })).toMatchObject({ ok: false, code: "NOT_PENDING" });
  });

  it("대표가 견적을 고치면 version + 1, 고객의 동의는 다시 받는다. 본 것과 다른 version 이면 거절", async () => {
    const { svc, id, token, view } = await world();
    await svc.saveEstimate(id, 0, { tier: "non_affiliate", lines: LINES });
    await svc.agreeEstimate(token, 1);
    expect(estimateStage(await view())).toBe("agreed");
    expect(await svc.saveEstimate(id, 0, { tier: "non_affiliate", lines: LINES })).toMatchObject({ ok: false, code: "ESTIMATE_CONFLICT" });
    expect(await svc.saveEstimate(id, 1, { tier: "affiliate", lines: [{ label: "기본 (제휴)", amount: 40000 }] })).toEqual({ ok: true, version: 2 });
    const v = await view();
    expect(estimateStage(v)).toBe("awaiting");
    expect(v.estimate).toMatchObject({ version: 2, total: 44000, agreedVersion: null, agreedAt: null });
    expect(await svc.approve(id, approveInput())).toMatchObject({ ok: false, code: "ESTIMATE_REQUIRED" });
    expect(await svc.agreeEstimate(token, 1)).toMatchObject({ ok: false, code: "ESTIMATE_CONFLICT" }); // 옛 견적에는 동의할 수 없다
    expect(await svc.agreeEstimate(token, 2)).toEqual({ ok: true });
    expect(await svc.approve(id, approveInput())).toEqual({ ok: true });
  });

  it("고객이 신청 내용을 바꾸면 견적은 다시 봐야 함 (동의도 지워짐). 대표가 다시 보내고 고객이 동의하면 승인", async () => {
    const { svc, id, token, view } = await world();
    await svc.saveEstimate(id, 0, { tier: "non_affiliate", lines: LINES });
    await svc.agreeEstimate(token, 1);
    const v = await view();
    const u = await svc.updateByCustomer(token, { ...sampleForm(), ...dataToRaw(v.data), ...consent, rentalFurniture: "싱글침대" }, v.version);
    expect(u.ok).toBe(true);
    const after = await view();
    expect(estimateStage(after)).toBe("draft");
    expect(after.estimate).toMatchObject({ stale: true, agreedVersion: null });
    expect(await svc.agreeEstimate(token, 1)).toMatchObject({ ok: false, code: "ESTIMATE_CONFLICT" });
    expect(await svc.approve(id, approveInput({ expectedVersion: after.version }))).toMatchObject({ ok: false, code: "ESTIMATE_REQUIRED" });
    expect(await svc.saveEstimate(id, 1, { tier: "non_affiliate", lines: [...LINES, { label: "싱글침대", amount: 16000 }] })).toEqual({ ok: true, version: 2 });
    expect(await svc.agreeEstimate(token, 2)).toEqual({ ok: true });
    expect(await svc.approve(id, approveInput({ expectedVersion: after.version }))).toEqual({ ok: true });
    expect((await svc.history(id)).map((h) => h.action)).toContain("estimate_stale");
  });

  it("승인 뒤 고객이 바꾸면: 일정은 '변경 요청' 표시, 견적은 다시 → 동의 → 재승인", async () => {
    const { svc, calendar, id, token, view } = await world();
    await svc.saveEstimate(id, 0, { tier: "non_affiliate", lines: LINES });
    await svc.agreeEstimate(token, 1);
    await svc.approve(id, approveInput());
    const v = await view();
    await svc.updateByCustomer(token, { ...sampleForm(), ...dataToRaw(v.data), ...consent, roomNumber: "909" }, v.version);
    const c = await view();
    expect(c.changeRequested).toBe(true);
    expect(estimateStage(c)).toBe("draft");
    expect(calendar.events.get(id)!.description).not.toContain("견적 합계"); // 동의가 지워진 동안은 합계를 넣지 않는다
    await svc.saveEstimate(id, 1, { tier: "non_affiliate", lines: LINES });
    await svc.agreeEstimate(token, 2);
    expect(await svc.approve(id, approveInput({ expectedVersion: c.version }))).toEqual({ ok: true });
    expect(calendar.events.get(id)!.description).toContain("견적 v2");
  });

  it("취소·거절된 신청에는 동의·견적을 할 수 없다. 승인 전 취소는 전처럼 수수료 없음", async () => {
    const { svc, id, token, view } = await world();
    await svc.saveEstimate(id, 0, { tier: "non_affiliate", lines: LINES });
    expect((await svc.cancelByCustomer(token)).ok).toBe(true);
    const v = await view();
    expect(v.status).toBe("cancelled");
    expect(v.cancelFee).toBe(false);
    expect(await svc.agreeEstimate(token, 1)).toMatchObject({ ok: false, code: "CLOSED" });
    expect(await svc.saveEstimate(id, 1, { tier: "non_affiliate", lines: LINES })).toMatchObject({ ok: false, code: "CLOSED" });
  });

  it("문의: 저장·대표에게 표시·내용은 기록(history)에 넣지 않음·빈 글·하루 10건·견적 없으면 안 됨", async () => {
    const { svc, db, id, token } = await world();
    expect(await svc.inquireEstimate(token, "질문")).toMatchObject({ ok: false });
    await svc.saveEstimate(id, 0, { tier: "non_affiliate", lines: LINES });
    await svc.markSeen(id);
    expect(await svc.inquireEstimate(token, "  ")).toMatchObject({ ok: false, code: "INVALID" });
    expect(await svc.inquireEstimate(token, "가".repeat(1001))).toMatchObject({ ok: false, code: "INVALID" });
    expect(await svc.inquireEstimate(token, "자전거는 26인치로\u0007 될까요?\n가상 질문")).toEqual({ ok: true });
    expect((await svc.getForAdmin(id))!.adminAttention).toBe(true);
    const qs = await svc.estimateInquiries(id);
    expect(qs).toHaveLength(1);
    expect(qs[0]).toMatchObject({ estimateVersion: 1, message: "자전거는 26인치로 될까요?\n가상 질문" });
    expect(JSON.stringify(await svc.history(id))).not.toContain("26인치");
    for (let i = 0; i < 9; i++) await svc.inquireEstimate(token, `가상 ${i}`);
    expect(await svc.inquireEstimate(token, "11번째")).toMatchObject({ ok: false, code: "RATE_LIMITED" });
    const [{ n }] = await db.query<{ n: number }>("select count(*)::int as n from estimate_inquiries where application_id = $1", [id]);
    expect(n).toBe(10);
  });
});

describe("예전 신청 (견적 기능 전)", () => {
  it("견적 없이 전처럼 승인할 수 있다 (단계 none)", async () => {
    const { svc, id, view } = await world(false);
    expect(estimateStage(await view())).toBe("none");
    expect(await svc.approve(id, approveInput())).toEqual({ ok: true });
  });

  it("DB 에서 읽은 예전 행(estimate_required 기본값 false)도 그대로 승인된다", async () => {
    const { svc, db, id, view } = await world(true);
    await db.query("update applications set estimate_required = default where id = $1", [id]);
    expect(estimateStage(await view())).toBe("none");
    expect(await svc.approve(id, approveInput())).toEqual({ ok: true });
  });

  it("예전 신청이라도 견적을 보냈으면 동의가 필요하다", async () => {
    const { svc, id, token } = await world(false);
    await svc.saveEstimate(id, 0, { tier: "non_affiliate", lines: LINES });
    expect(await svc.approve(id, approveInput())).toMatchObject({ ok: false, code: "ESTIMATE_REQUIRED" });
    await svc.agreeEstimate(token, 1);
    expect(await svc.approve(id, approveInput())).toEqual({ ok: true });
  });
});

describe("시트: 견적 상태·합계 열 (시트에서 고칠 수 없다)", () => {
  it("상태 칸: 견적 작성 대기 → 견적 확인 대기 → 승인 대기. 견적 열의 글자", async () => {
    const { svc, id, token, view } = await world();
    expect(rowFor(await view(), opts)[HEADER.indexOf("상태 ✎")]).toBe(STATUS_LABEL.estimateDraft);
    expect(rowFor(await view(), opts)[HEADER.indexOf("견적 상태")]).toBe("작성 대기");
    await svc.saveEstimate(id, 0, { tier: "non_affiliate", lines: LINES });
    let row = rowFor(await view(), opts);
    expect(row[HEADER.indexOf("상태 ✎")]).toBe(STATUS_LABEL.estimateAwaiting);
    expect(row[HEADER.indexOf("견적 상태")]).toBe("고객 확인 대기 (v1)");
    expect(row[HEADER.indexOf("견적 합계 (세금 포함)")]).toBe("60500");
    await svc.agreeEstimate(token, 1);
    row = rowFor(await view(), opts);
    expect(row[HEADER.indexOf("상태 ✎")]).toBe(STATUS_LABEL.pending);
    expect(row[HEADER.indexOf("견적 상태")]).toMatch(/^동의함 \(v1, 2026-12-01 \d\d:\d\d\)$/);
  });

  it("시트에서 '승인됨'으로 바꿔도 동의가 없으면 넣지 않고 알림 칸에 이유", async () => {
    const { svc, db, id } = await world();
    const sheet = new FakeSheetsClient();
    const sync = new SheetSync(db, svc, sheet, opts);
    await sync.run();
    sheet.edit(id, "확정 배송일 ✎", "2026-12-07");
    sheet.edit(id, "확정 시간대 ✎", "오전");
    sheet.edit(id, "상태 ✎", STATUS_LABEL.approved);
    await sync.run();
    expect((await svc.getForAdmin(id))!.status).toBe("pending");
    expect(sheet.cell(id, "동기화 알림")).toContain("견적");
    expect(sheet.cell(id, "상태 ✎")).toBe(STATUS_LABEL.estimateDraft);
  });

  it("옮겨 가기: 본번 시트에 견적 열이 없으면 1행의 쓰인 칸 오른쪽 끝에 머리글을 더하고 멈추지 않는다", async () => {
    const { svc, db, id } = await world();
    const old = HEADER.slice(0, 37);
    // 대표가 오른쪽에 자기 열(머리글 없음, 2행에만 글)을 두었다
    const raw = [[...old], [...old.map(() => ""), "", "대표 메모"]];
    const layout = sheetLayout(raw);
    expect(layout.appendHeaders).toEqual([
      { col: 39, header: "견적 상태" },
      { col: 40, header: "견적 합계 (세금 포함)" },
      { col: 41, header: "렌탈 기간" },
      // feat/kakao-flow 의 열 (읽기만)
      ...["신청 번호", "진행 단계", "입금 상태", "입금 기한", "청구액", "입금액·일", "납품 완료일", "카카오 연결"].map((header, i) => ({ col: 42 + i, header })),
      // feat/confirm-flow 2차의 열 (읽기만)
      ...["층", "주차", "현관 비밀번호", "회수일"].map((header, i) => ({ col: 50 + i, header })),
    ]);
    const sheet = new FakeSheetsClient();
    sheet.grid = [[...old]];
    const sync = new SheetSync(db, svc, sheet, opts);
    await sync.run();
    expect(sync.status.lastError).toBeNull();
    expect(sheet.grid[0]).toEqual(HEADER);
    expect(sheet.cell(id, "견적 상태")).toBe("작성 대기");
    // 그 뒤로는 머리글을 다시 쓰지 않는다
    const w = sheet.writes;
    await sync.run();
    expect(sheet.writes).toBe(w);
  });

  it("옛 머리글이 빠졌으면 전처럼 멈춘다 (견적 열만 더할 수 있다)", () => {
    const raw = [HEADER.slice(0, 37).filter((h) => h !== "이름")];
    expect(() => sheetLayout(raw)).toThrow();
  });
});
