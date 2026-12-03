import { describe, expect, it } from "vitest";
import { parseCandidates, validateApplication } from "../src/lib/validation";
import { loadOptions } from "../src/lib/config";
import { dataToRaw, formToRaw } from "../src/lib/form";
import { candidatesText } from "../src/lib/display";
import { stripControl } from "../src/lib/text";
import { approveInput, FIXED_NOW, sampleForm, savedData, setup } from "./helpers";

// feat/schedule-sheet: 기간 안의 배송 후보일(여러 날) + 날마다 시간대(오전/오후, 둘 다 가능). 가상 값만 쓴다.
const opts = loadOptions();
const check = (over: Parameters<typeof sampleForm>[0], now = FIXED_NOW, previous?: ReturnType<typeof savedData>) =>
  validateApplication(sampleForm(over), opts, now, previous);
const err = (r: ReturnType<typeof check>) => (r.ok ? undefined : r.errors.deliveryCandidates);

describe("후보일 검사 (서버)", () => {
  it("날짜 순으로 묶어 저장한다 (같은 날은 하나, 시간대는 설정 순)", () => {
    const r = check({ deliveryCandidates: ["2026-12-09|pm", "2026-12-07|pm", "2026-12-07|am", "2026-12-07|pm"] });
    expect(r.ok).toBe(true);
    if (r.ok)
      expect(r.value.deliveryCandidates).toEqual([
        { date: "2026-12-07", slots: ["am", "pm"] },
        { date: "2026-12-09", slots: ["pm"] },
      ]);
  });

  it("하나도 없으면 거절 (새 신청)", () => {
    expect(err(check({ deliveryCandidates: [] }))).toMatch(/1개 이상/);
    expect(err(check({ deliveryCandidates: undefined }))).toMatch(/1개 이상/);
  });

  it(`최대 ${opts.delivery.maxCandidates}일까지 (11일은 거절)`, () => {
    const days = (n: number) => Array.from({ length: n }, (_, i) => `2026-12-${String(5 + i).padStart(2, "0")}|am`);
    const wide = { rangeStart: "2026-12-05", rangeEnd: "2026-12-20" };
    expect(check({ ...wide, deliveryCandidates: days(opts.delivery.maxCandidates) }).ok).toBe(true);
    expect(err(check({ ...wide, deliveryCandidates: days(opts.delivery.maxCandidates + 1) }))).toMatch(/까지/);
  });

  it("기간 밖·입주일 앞·내일보다 앞은 거절", () => {
    expect(err(check({ deliveryCandidates: ["2026-12-12|am"] }))).toMatch(/기간/);
    expect(err(check({ moveInDate: "2026-12-05", rangeStart: "2026-12-05", deliveryCandidates: ["2026-12-04|am"] }))).toMatch(/기간/);
    const r = check({ moveInDate: "2026-11-25", rangeStart: "2026-12-01", rangeEnd: "2026-12-08", deliveryCandidates: ["2026-12-01|am"] });
    expect(r.ok).toBe(false);
  });

  it("모양이 틀리거나 없는 시간대·없는 날짜는 거절", () => {
    for (const bad of ["2026-12-07", "2026-12-07|eve", "2026-02-30|am", "<script>|am", "2026-12-07|am|pm"]) {
      expect(err(check({ deliveryCandidates: [bad] }))).toMatch(/다시 골라/);
    }
  });

  it("아주 많이 보내면 일찍 거절", () => {
    expect(parseCandidates(Array.from({ length: 500 }, () => "2026-12-07|am"), opts).error).toBeDefined();
  });

  it("수정: 후보를 안 바꿨으면 날짜가 지나도 '내일 이후' 검사를 하지 않는다. 바꾸면 한다", () => {
    const later = new Date("2026-12-08T01:00:00Z");
    const prev = savedData();
    expect(check({}, later, prev).ok).toBe(true);
    expect(err(check({ deliveryCandidates: ["2026-12-07|am"] }, later, prev))).toMatch(/이후/);
  });

  it("폼 ↔ 저장 값이 그대로 오간다 (dataToRaw → FormData → formToRaw)", () => {
    const d = savedData();
    const raw = dataToRaw(d);
    const fd = new FormData();
    for (const v of raw.deliveryCandidates as string[]) fd.append("deliveryCandidates", v);
    expect(parseCandidates(formToRaw(fd).deliveryCandidates, opts).list).toEqual(d.deliveryCandidates);
    expect(candidatesText(d.deliveryCandidates, opts.timeSlots)).toBe("2026-12-07(월) 오전·오후 / 2026-12-09(수) 오후");
  });
});

describe("제어 문자", () => {
  it("한 줄 칸은 모두 빼고, 여러 줄 칸은 줄바꿈만 남긴다", () => {
    expect(stripControl("가\u0000나\n다\t라\u007f\u0085")).toBe("가나다라");
    expect(stripControl("첫 줄\r\n둘째\u0007 줄\r셋째", { multiline: true })).toBe("첫 줄\n둘째 줄\n셋째");
  });

  it("폼의 글자 칸에 적용된다", () => {
    const r = check({ name: "테스트\u0000 홍\n길동", addressJa: "東京都\u001b架空区サンプル町1-2-3", otherExtras: "냉장고\r\n시트\u0008" });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.name).toBe("테스트 홍길동");
      expect(r.value.addressJa).toBe("東京都架空区サンプル町1-2-3");
      expect(r.value.otherExtras).toBe("냉장고\n시트");
    }
  });

  it("대표 메모·거절 이유에도 (줄바꿈은 남김)", async () => {
    const { svc, calendar } = await setup();
    const a = await svc.submit(sampleForm());
    if (!a.ok) throw new Error(a.message);
    expect((await svc.approve(a.id, approveInput({ adminNote: "메모\u0000\n둘째 줄" }))).ok).toBe(true);
    expect((await svc.getForAdmin(a.id))!.adminNote).toBe("메모\n둘째 줄");
    expect(calendar.events.get(a.id)!.description).toContain("메모: 메모\n둘째 줄");
    const b = await svc.submit(sampleForm({ name: "가상 거절" }));
    if (!b.ok) throw new Error(b.message);
    expect((await svc.reject(b.id, 1, "이유\u001b 입니다")).ok).toBe(true);
    expect((await svc.getForAdmin(b.id))!.rejectComment).toBe("이유 입니다");
  });
});

describe("후보일이 없는 예전 신청도 전과 같이 돈다", () => {
  it("읽기·승인·캘린더·거절", async () => {
    const { svc, db, calendar } = await setup();
    const a = await svc.submit(sampleForm());
    if (!a.ok) throw new Error(a.message);
    await db.query("update applications set data = data - 'deliveryCandidates' where id = $1", [a.id]);
    const v = (await svc.getForAdmin(a.id))!;
    expect(v.data.deliveryCandidates).toEqual([]);
    expect((await svc.approve(a.id, approveInput())).ok).toBe(true);
    const ev = calendar.events.get(a.id)!;
    expect(ev.date).toBe("2026-12-07");
    expect(ev.start).toBe("08:00");
    const my = (await svc.getForCustomer(a.token))!;
    expect(my.status).toBe("approved");
  });

  it("승인은 후보 밖의 날도 희망 기간 안이면 된다 (지금의 승인 흐름 그대로)", async () => {
    const { svc } = await setup();
    const a = await svc.submit(sampleForm());
    if (!a.ok) throw new Error(a.message);
    expect((await svc.approve(a.id, approveInput({ deliveryDate: "2026-12-10", timeSlotId: "pm" }))).ok).toBe(true);
  });
});
