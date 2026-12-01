import { describe, expect, it } from "vitest";
import { FakeSheetsClient, SheetsUnavailableError } from "../src/lib/sheets/types";
import { HEADER, SheetSync, parseOX, parseSheetDate, parseSheetSlot, STATUS_LABEL } from "../src/lib/sheets/sync";
import { colName, GoogleSheetsClient } from "../src/lib/sheets/google";
import { sheetsConfigFromEnv } from "../src/lib/sheets/config";
import { loadOptions } from "../src/lib/config";
import { dataToRaw } from "../src/lib/form";
import { approveInput, sampleForm, setup } from "./helpers";

// 스프레드시트 동기화. 실제 시트에는 쓰지 않는다: FakeSheetsClient(메모리)와 가짜 fetch 로만. 가상 값만 쓴다.
const opts = loadOptions();
const H = {
  status: "상태 ✎",
  date: "확정 배송일 ✎",
  slot: "확정 시간대 ✎",
  discount: "할인 적용 ✎",
  note: "메모 ✎",
  reason: "거절 이유 ✎",
  sync: "동기화 알림",
  name: "이름",
  cands: "후보일·시간대",
};

async function world() {
  const t = await setup();
  const sheet = new FakeSheetsClient();
  const sync = new SheetSync(t.db, t.svc, sheet, opts);
  const submit = async (over: Parameters<typeof sampleForm>[0] = {}) => {
    const r = await t.svc.submit(sampleForm(over));
    if (!r.ok) throw new Error(r.message);
    return r;
  };
  return { ...t, sheet, sync, submit };
}

describe("앱 → 시트", () => {
  it("빈 시트에 머리글과 1 신청 1 행을 쓴다. 다시 돌려도 쓰지 않는다", async () => {
    const { sheet, sync, submit } = await world();
    const a = await submit({ name: "가상 하나" });
    const b = await submit({ name: "가상 둘" });
    await sync.run();
    expect(sheet.grid[0]).toEqual(HEADER);
    expect(sheet.grid.length).toBe(3);
    expect(sheet.cell(a.id, H.name)).toBe("가상 하나");
    expect(sheet.cell(b.id, H.status)).toBe(STATUS_LABEL.pending);
    expect(sheet.cell(a.id, H.cands)).toBe("2026-12-07(월) 오전·오후 / 2026-12-09(수) 오후");
    const writes = sheet.writes;
    await sync.run();
    expect(sheet.writes).toBe(writes);
  });

  it("변경·승인·거절·취소는 같은 행을 덮어쓴다 (행이 늘지 않음)", async () => {
    const { svc, sheet, sync, submit } = await world();
    const a = await submit();
    await sync.run();
    const v = (await svc.getForAdmin(a.id))!;
    await svc.updateByCustomer(a.token, { ...sampleForm(), ...dataToRaw(v.data), name: "가상 바꿈", privacyConsent: "yes", calendarConsent: "yes" }, v.version);
    await svc.approve(a.id, approveInput({ expectedVersion: 2, adminNote: "1층 맡김" }));
    await sync.run();
    expect(sheet.grid.length).toBe(2);
    expect(sheet.cell(a.id, H.name)).toBe("가상 바꿈");
    expect(sheet.cell(a.id, H.status)).toBe(STATUS_LABEL.approved);
    expect(sheet.cell(a.id, H.date)).toBe("2026-12-07");
    expect(sheet.cell(a.id, H.slot)).toBe("오전");
    expect(sheet.cell(a.id, H.note)).toBe("1층 맡김");
    await svc.cancelByCustomer(a.token);
    await sync.run();
    expect(sheet.cell(a.id, H.status)).toBe(STATUS_LABEL.cancelRequested);
  });

  it("앱이 바뀌면 알림을 받아 저절로 맞춘다 (onChange → schedule)", async () => {
    const t = await setup();
    const sheet = new FakeSheetsClient();
    const sync = new SheetSync(t.db, t.svc, sheet, opts, { debounceMs: 1 });
    t.svc.onChange(() => sync.schedule());
    const a = await t.svc.submit(sampleForm());
    if (!a.ok) throw new Error();
    await new Promise((r) => setTimeout(r, 30));
    await sync.run();
    expect(sheet.cell(a.id, H.status)).toBe(STATUS_LABEL.pending);
  });

  it("1행이 이 앱의 머리글이 아닌 시트에는 아무것도 쓰지 않는다", async () => {
    const { sheet, sync, submit } = await world();
    await submit();
    sheet.grid = [["대표의 다른 표", "금액"], ["x", "1"]];
    await expect(sync.run()).rejects.toThrow();
    expect(sheet.grid).toEqual([["대표의 다른 표", "금액"], ["x", "1"]]);
    expect(sync.status.lastError).toBe("SHEETS_HEADER_MISMATCH");
  });

  it("지운 행은 다시 붙이고, 같은 ID 의 두 번째 행과 없는 신청의 행은 비운다", async () => {
    const { sheet, sync, submit } = await world();
    const a = await submit();
    const b = await submit({ name: "가상 둘" });
    await sync.run();
    const ghost = "00000000-0000-4000-8000-000000000000";
    sheet.grid.splice(1, 1); // 대표가 a 의 행을 지움
    sheet.grid.push([...sheet.grid[1]]); // b 의 행을 복사
    sheet.grid.push([ghost, "승인 대기"]); // 보관 기간으로 지워진 신청
    await sync.run();
    const ids = sheet.grid.map((r) => r[0]).filter(Boolean);
    expect(ids.filter((x) => x === a.id)).toHaveLength(1);
    expect(ids.filter((x) => x === b.id)).toHaveLength(1);
    expect(ids).not.toContain(ghost);
  });

  it("'=...' 같은 값도 글자 그대로 넘긴다 (Google 쪽은 RAW 로 써서 수식이 되지 않음)", async () => {
    const { sheet, sync, submit } = await world();
    const a = await submit({ name: "=IMPORTXML(\"http://example.invalid\")" });
    await sync.run();
    expect(sheet.cell(a.id, H.name)).toBe("=IMPORTXML(\"http://example.invalid\")");
  });
});

describe("시트 → 앱 (고칠 수 있는 칸만)", () => {
  it("고칠 수 없는 칸(이름)은 앱의 값으로 되돌린다", async () => {
    const { svc, sheet, sync, submit } = await world();
    const a = await submit({ name: "가상 원래" });
    await sync.run();
    sheet.edit(a.id, H.name, "가상 시트에서 바꿈");
    await sync.run();
    expect(sheet.cell(a.id, H.name)).toBe("가상 원래");
    expect((await svc.getForAdmin(a.id))!.data.name).toBe("가상 원래");
  });

  it("메모: 시트에서 고치면 앱에 들어가고, 승인된 신청이면 캘린더 설명도 바뀐다", async () => {
    const { svc, sheet, sync, submit, calendar } = await world();
    const a = await submit();
    await svc.approve(a.id, approveInput());
    await sync.run();
    sheet.edit(a.id, H.note, "가상 메모\n둘째 줄");
    await sync.run();
    const v = (await svc.getForAdmin(a.id))!;
    expect(v.adminNote).toBe("가상 메모\n둘째 줄");
    expect(calendar.events.get(a.id)!.description).toContain("메모: 가상 메모\n둘째 줄");
    const h = (await svc.history(a.id)).at(-1)!;
    expect(h.action).toBe("note_changed");
    expect(h.detail.via).toBe("sheet");
  });

  it("승인: 배송일·시간대를 적고 상태를 '승인됨' → 앱의 승인과 같이 캘린더·고객 화면에", async () => {
    const { svc, sheet, sync, submit, calendar } = await world();
    const a = await submit();
    await sync.run();
    sheet.edit(a.id, H.date, "2026/12/9"); // 시트가 날짜를 이렇게 보여 줄 수 있다
    await sync.run(); // 승인 전의 초안은 지우지 않는다
    expect(sheet.cell(a.id, H.date)).toBe("2026/12/9");
    sheet.edit(a.id, H.slot, "오후");
    sheet.edit(a.id, H.discount, "O");
    sheet.edit(a.id, H.status, "승인됨");
    const r = await sync.run();
    expect(r.applied).toBe(1);
    const v = (await svc.getForAdmin(a.id))!;
    expect(v.status).toBe("approved");
    expect(v.approved).toMatchObject({ deliveryDate: "2026-12-09", timeSlotId: "pm", discountApplied: true });
    expect(calendar.events.get(a.id)!.start).toBe("13:00");
    expect((await svc.getForCustomer(a.token))!.status).toBe("approved");
    expect(sheet.cell(a.id, H.date)).toBe("2026-12-09");
    expect((await svc.history(a.id)).find((h) => h.action === "approved")!.detail.via).toBe("sheet");
  });

  it("승인: 배송일이 없거나 기간 밖이면 넣지 않고 이유를 알림 칸에, 상태는 되돌린다 (초안은 남김)", async () => {
    const { svc, sheet, sync, submit } = await world();
    const a = await submit();
    await sync.run();
    sheet.edit(a.id, H.slot, "오전");
    sheet.edit(a.id, H.status, "승인됨");
    const r = await sync.run();
    expect(r.rejected).toBe(1);
    expect(sheet.cell(a.id, H.status)).toBe(STATUS_LABEL.pending);
    expect(sheet.cell(a.id, H.sync)).toMatch(/확정 배송일/);
    expect(sheet.cell(a.id, H.slot)).toBe("오전");
    const v = (await svc.getForAdmin(a.id))!;
    expect(v.status).toBe("pending");
    expect(v.adminAttention).toBe(true);
    expect((await svc.history(a.id)).at(-1)!.action).toBe("sheet_rejected");

    sheet.edit(a.id, H.date, "2026-12-20");
    sheet.edit(a.id, H.status, "승인됨");
    await sync.run();
    expect(sheet.cell(a.id, H.sync)).toMatch(/희망 범위/);
    expect((await svc.getForAdmin(a.id))!.status).toBe("pending");
  });

  it("거절: 이유가 있어야 하고, 있으면 앱의 거절과 같이 고객 화면에 이유가 보인다", async () => {
    const { svc, sheet, sync, submit } = await world();
    const a = await submit();
    await sync.run();
    sheet.edit(a.id, H.status, "거절됨");
    await sync.run();
    expect((await svc.getForAdmin(a.id))!.status).toBe("pending");
    expect(sheet.cell(a.id, H.sync)).toMatch(/거절 이유/);
    sheet.edit(a.id, H.reason, "가상 사유: 차량이 없습니다");
    sheet.edit(a.id, H.status, "거절됨");
    await sync.run();
    const my = (await svc.getForCustomer(a.token))!;
    expect(my.status).toBe("rejected");
    expect(my.rejectComment).toBe("가상 사유: 차량이 없습니다");
    expect(sheet.cell(a.id, H.sync)).toBe("");
  });

  it("취소됨: 고객의 취소 요청이 있을 때만. 있으면 앱의 취소 승인과 같이 일정을 지운다", async () => {
    const { svc, sheet, sync, submit, calendar } = await world();
    const a = await submit();
    await svc.approve(a.id, approveInput());
    await sync.run();
    sheet.edit(a.id, H.status, "취소됨");
    await sync.run();
    expect((await svc.getForAdmin(a.id))!.status).toBe("approved");
    expect(sheet.cell(a.id, H.status)).toBe(STATUS_LABEL.approved);
    await svc.cancelByCustomer(a.token);
    await sync.run();
    sheet.edit(a.id, H.status, "취소됨");
    await sync.run();
    expect((await svc.getForAdmin(a.id))!.status).toBe("cancelled");
    expect(calendar.events.has(a.id)).toBe(false);
  });

  it("없는 상태 값·승인된 신청의 배송일 변경은 되돌린다", async () => {
    const { svc, sheet, sync, submit } = await world();
    const a = await submit();
    await svc.approve(a.id, approveInput());
    await sync.run();
    sheet.edit(a.id, H.status, "완료");
    await sync.run();
    expect(sheet.cell(a.id, H.status)).toBe(STATUS_LABEL.approved);
    sheet.edit(a.id, H.date, "2026-12-08");
    await sync.run();
    expect(sheet.cell(a.id, H.date)).toBe("2026-12-07");
    expect((await svc.getForAdmin(a.id))!.approved!.deliveryDate).toBe("2026-12-07");
  });
});

describe("겹침: 앱이 이긴다", () => {
  it("시트에서 승인하는 사이 고객이 내용을 바꿨으면 승인하지 않는다", async () => {
    const { svc, sheet, sync, submit } = await world();
    const a = await submit();
    await sync.run();
    sheet.edit(a.id, H.date, "2026-12-07");
    sheet.edit(a.id, H.slot, "오전");
    sheet.edit(a.id, H.status, "승인됨");
    const v = (await svc.getForAdmin(a.id))!;
    await svc.updateByCustomer(a.token, { ...sampleForm(), ...dataToRaw(v.data), roomNumber: "909", privacyConsent: "yes", calendarConsent: "yes" }, v.version);
    const r = await sync.run();
    expect(r.rejected).toBe(1);
    expect((await svc.getForAdmin(a.id))!.status).toBe("pending");
    expect(sheet.cell(a.id, H.sync)).toMatch(/앱 우선/);
    expect(sheet.cell(a.id, "호실")).toBe("909");
    // 새 내용을 보고 다시 승인하면 들어간다
    sheet.edit(a.id, H.status, "승인됨");
    await sync.run();
    expect((await svc.getForAdmin(a.id))!.status).toBe("approved");
  });

  it("메모를 양쪽에서 바꾸면 앱의 메모가 남는다", async () => {
    const { svc, sheet, sync, submit } = await world();
    const a = await submit();
    await svc.approve(a.id, approveInput({ adminNote: "처음" }));
    await sync.run();
    sheet.edit(a.id, H.note, "시트에서");
    await svc.updateAdminNote(a.id, "처음", "앱에서");
    await sync.run();
    expect((await svc.getForAdmin(a.id))!.adminNote).toBe("앱에서");
    expect(sheet.cell(a.id, H.note)).toBe("앱에서");
    expect(sheet.cell(a.id, H.sync)).toMatch(/앱 우선/);
  });

  it("고객이 다른 칸을 바꾼 것은 메모와 겹치지 않는다 (시트의 메모가 들어감)", async () => {
    const { svc, sheet, sync, submit } = await world();
    const a = await submit();
    await sync.run();
    sheet.edit(a.id, H.note, "가상 메모");
    const v = (await svc.getForAdmin(a.id))!;
    await svc.updateByCustomer(a.token, { ...sampleForm(), ...dataToRaw(v.data), roomNumber: "808", privacyConsent: "yes", calendarConsent: "yes" }, v.version);
    await sync.run();
    const after = (await svc.getForAdmin(a.id))!;
    expect(after.adminNote).toBe("가상 메모");
    expect(after.data.roomNumber).toBe("808");
  });
});

describe("열을 넣기·지우기·옮기기 (REVIEW-schedule-sheet M1)", () => {
  /** 대표가 시트에서 열을 하나 넣는다 (at 번째 열 앞에, 모든 행에) */
  function insertColumn(sheet: FakeSheetsClient, at: number, header: string, fill: (i: number) => string) {
    sheet.grid = sheet.grid.map((r, i) => {
      const row = [...r];
      while (row.length < at) row.push("");
      row.splice(at, 0, i === 0 ? header : fill(i));
      return row;
    });
  }

  it("열을 넣어도 메모가 어긋나 읽히지 않고, 대표의 열은 그대로 둔다", async () => {
    const { svc, sheet, sync, submit, calendar } = await world();
    const a = await submit();
    await svc.approve(a.id, approveInput({ adminNote: "중요 메모", discountApplied: false }));
    await sync.run();
    // B 와 C 사이에 "담당자" 열 (전에는 메모 자리에 할인의 X 가 읽혀 DB 의 메모가 X 가 되었다)
    insertColumn(sheet, 2, "담당자", () => "가상 담당");
    const before = sheet.grid.map((r) => [...r]);
    const r = await sync.run();
    expect(r).toMatchObject({ applied: 0, rejected: 0 });
    const v = (await svc.getForAdmin(a.id))!;
    expect(v.adminNote).toBe("중요 메모");
    expect(calendar.events.get(a.id)!.description).toContain("메모: 중요 메모");
    expect(sheet.grid).toEqual(before);
    expect(sheet.cell(a.id, "담당자")).toBe("가상 담당");
    expect((await svc.history(a.id)).map((h) => h.action)).not.toContain("note_changed");
    expect((await svc.history(a.id)).map((h) => h.action)).not.toContain("sheet_rejected");

    // 옮긴 뒤에도 고칠 수 있는 칸은 이름으로 찾아 들어가고, 대표의 열은 안 건드린다
    sheet.edit(a.id, H.note, "새 메모");
    await sync.run();
    expect((await svc.getForAdmin(a.id))!.adminNote).toBe("새 메모");
    expect(sheet.cell(a.id, "담당자")).toBe("가상 담당");
    const h = (await svc.history(a.id)).at(-1)!;
    expect(h.detail).toMatchObject({ from: "중요 메모", to: "새 메모", via: "sheet" });

    // 새 신청은 우리 열에만 쓰고, 대표의 열은 비워 둔다
    const b = await submit({ name: "가상 새고객" });
    await sync.run();
    expect(sheet.cell(b.id, H.name)).toBe("가상 새고객");
    expect(sheet.cell(b.id, "담당자")).toBe("");
    expect(sheet.grid[0]).toEqual(before[0]);
  });

  it("앱의 열을 지우면 이번에는 읽지도 쓰지도 않고, 이유(없는 머리글)를 남긴다", async () => {
    const { svc, sheet, sync, submit } = await world();
    const a = await submit();
    await svc.approve(a.id, approveInput({ adminNote: "중요 메모" }));
    await sync.run();
    const col = sheet.grid[0].indexOf(H.date);
    sheet.grid = sheet.grid.map((r) => r.filter((_, i) => i !== col));
    await submit({ name: "가상 그사이" });
    const before = sheet.grid.map((r) => [...r]);
    await expect(sync.run()).rejects.toThrow();
    expect(sync.status.lastError).toBe("SHEETS_HEADER_MISMATCH");
    expect(sync.status.lastErrorDetail).toContain("확정 배송일 ✎");
    expect(sheet.grid).toEqual(before);
    expect((await svc.getForAdmin(a.id))!.adminNote).toBe("중요 메모");
    expect((await svc.history(a.id)).map((h) => h.action)).not.toContain("sheet_rejected");
  });

  it("머리글 이름을 바꾸거나 두 번 있으면 멈춘다", async () => {
    const { sheet, sync, submit } = await world();
    await submit();
    await sync.run();
    const at = sheet.grid[0].indexOf(H.note);
    sheet.grid[0][at] = "메모";
    await expect(sync.run()).rejects.toThrow();
    expect(sync.status.lastErrorDetail).toContain("메모 ✎");
    sheet.grid[0][at] = H.note;
    sheet.grid[0].push(H.note);
    await expect(sync.run()).rejects.toThrow();
    expect(sync.status.lastErrorDetail).toContain("두 번");
    sheet.grid[0].pop();
    await sync.run();
    expect(sync.status.lastError).toBeNull();
  });

  it("열의 순서를 바꿔도(맨 앞에 대표의 열, ID 가 가운데) 이름으로 읽고 쓴다", async () => {
    const { svc, sheet, sync, submit } = await world();
    const a = await submit();
    await sync.run();
    // 열 순서를 거꾸로, 맨 앞에 대표의 열
    sheet.grid = sheet.grid.map((r, i) => [i === 0 ? "대표 체크" : "✓", ...HEADER.map((_, j) => r[j] ?? "").reverse()]);
    const before = sheet.grid.map((r) => [...r]);
    await sync.run();
    expect(sheet.grid).toEqual(before);
    sheet.edit(a.id, H.date, "2026-12-08");
    sheet.edit(a.id, H.slot, "오후");
    sheet.edit(a.id, H.status, "승인됨");
    await sync.run();
    const v = (await svc.getForAdmin(a.id))!;
    expect(v.approved).toMatchObject({ deliveryDate: "2026-12-08", timeSlotId: "pm" });
    expect(sheet.cell(a.id, "대표 체크")).toBe("✓");
    expect(sheet.cell(a.id, H.status)).toBe(STATUS_LABEL.approved);
  });
});

describe("시트 글자 읽기", () => {
  it("날짜·시간대·O/X", () => {
    expect(parseSheetDate("2026/12/9")).toBe("2026-12-09");
    expect(parseSheetDate("2026-02-30")).toBeNull();
    expect(parseSheetSlot("오후", opts)).toBe("pm");
    expect(parseSheetSlot("am", opts)).toBe("am");
    expect(parseSheetSlot("저녁", opts)).toBeNull();
    expect(parseOX("TRUE")).toBe(true);
    expect(parseOX("X")).toBe(false);
    expect(parseOX("")).toBeNull();
  });
});

describe("설정 (환경 변수)", () => {
  const id = "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_xy";
  it("기본은 꺼짐", () => {
    expect(sheetsConfigFromEnv({})).toEqual({ provider: "off" });
  });
  it("google: 시트 ID·서비스 계정 키 파일이 필요하고, 간격은 60~3600초", () => {
    expect(() => sheetsConfigFromEnv({ SHEETS_PROVIDER: "google", GOOGLE_SERVICE_ACCOUNT_KEY_FILE: "/k.json" })).toThrow(/SHEETS_SPREADSHEET_ID/);
    expect(() => sheetsConfigFromEnv({ SHEETS_PROVIDER: "google", SHEETS_SPREADSHEET_ID: id })).toThrow(/GOOGLE_SERVICE_ACCOUNT_KEY_FILE/);
    expect(() => sheetsConfigFromEnv({ SHEETS_PROVIDER: "google", SHEETS_SPREADSHEET_ID: id, GOOGLE_SERVICE_ACCOUNT_KEY_FILE: "/k.json", SHEETS_SYNC_INTERVAL_SECONDS: "10" })).toThrow(/60~3600/);
    expect(sheetsConfigFromEnv({ SHEETS_PROVIDER: "google", SHEETS_SPREADSHEET_ID: id, GOOGLE_SERVICE_ACCOUNT_KEY_FILE: "/k.json" })).toEqual({
      provider: "google",
      spreadsheetId: id,
      sheetGid: 0,
      intervalSeconds: 180,
      keyFile: "/k.json",
    });
  });
  it("오류 문구에 값을 넣지 않는다", () => {
    try {
      sheetsConfigFromEnv({ SHEETS_PROVIDER: "google", SHEETS_SPREADSHEET_ID: "secret-ish-value!!", GOOGLE_SERVICE_ACCOUNT_KEY_FILE: "/k.json" });
    } catch (e) {
      expect(String(e)).not.toContain("secret-ish-value");
    }
  });
});

describe("Google Sheets 클라이언트 (가짜 서버)", () => {
  function fakeSheetsApi(opts: { rowCount?: number; columnCount?: number; failFirst?: number } = {}) {
    const calls: { method: string; url: URL; body: unknown; auth: string | null }[] = [];
    let fail = opts.failFirst;
    const f = async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method: init?.method ?? "GET", url, body, auth: new Headers(init?.headers).get("authorization") });
      if (url.host !== "sheets.googleapis.com") throw new Error("unexpected host");
      if (fail) {
        const s = fail;
        fail = undefined;
        return new Response(JSON.stringify({ error: { message: "가상 비밀 내용" } }), { status: s });
      }
      if (url.searchParams.get("fields")) {
        return Response.json({
          sheets: [
            { properties: { sheetId: 7, title: "다른 탭", gridProperties: { rowCount: 10, columnCount: 5 } } },
            { properties: { sheetId: 0, title: "신청's", gridProperties: { rowCount: opts.rowCount ?? 1000, columnCount: opts.columnCount ?? 26 } } },
          ],
        });
      }
      if (url.pathname.includes("/values/")) return Response.json({ values: [["신청 ID", "상태 ✎"], ["a", null]] });
      return Response.json({});
    };
    return { calls, f };
  }

  it("gid 로 탭을 찾아 읽고, RAW 로 쓰고, 모자라는 열·행은 늘린다", async () => {
    const api = fakeSheetsApi({ rowCount: 3 });
    let n = 0;
    const c = new GoogleSheetsClient({ spreadsheetId: "SHEET_ID_FAKE", sheetGid: 0, getAccessToken: async () => `tok${++n}`, fetch: api.f as typeof fetch });
    expect(await c.read()).toEqual([["신청 ID", "상태 ✎"], ["a", ""]]);
    const get = api.calls.find((x) => x.url.pathname.includes("/values/"))!;
    expect(decodeURIComponent(get.url.pathname)).toContain("'신청''s'");
    await c.write([{ row: 5, col: 27, values: ["=1+1", "b"] }]);
    const grow = api.calls.find((x) => x.url.pathname.endsWith(":batchUpdate") && !x.url.pathname.includes("values"))!;
    expect(grow.body).toEqual({
      requests: [
        { appendDimension: { sheetId: 0, dimension: "ROWS", length: 52 } },
        { appendDimension: { sheetId: 0, dimension: "COLUMNS", length: 3 } },
      ],
    });
    const put = api.calls.find((x) => x.url.pathname.endsWith("/values:batchUpdate"))!;
    expect(put.body).toEqual({ valueInputOption: "RAW", data: [{ range: "'신청''s'!AB5", majorDimension: "ROWS", values: [["=1+1", "b"]] }] });
  });

  it("401 이면 토큰을 새로 받아 한 번 더. 다른 오류는 코드만 (본문은 넣지 않음)", async () => {
    const api = fakeSheetsApi({ failFirst: 401 });
    const refreshed: boolean[] = [];
    const c = new GoogleSheetsClient({
      spreadsheetId: "SHEET_ID_FAKE",
      sheetGid: 0,
      getAccessToken: async (o) => {
        refreshed.push(!!o?.refresh);
        return "tok";
      },
      fetch: api.f as typeof fetch,
    });
    await c.read();
    expect(refreshed.slice(0, 2)).toEqual([false, true]);
    const api2 = fakeSheetsApi({ failFirst: 403 });
    const c2 = new GoogleSheetsClient({ spreadsheetId: "SHEET_ID_FAKE", sheetGid: 0, getAccessToken: async () => "tok", fetch: api2.f as typeof fetch });
    const e = await c2.read().catch((x) => x);
    expect(e).toBeInstanceOf(SheetsUnavailableError);
    expect(e.code).toBe("SHEETS_403");
    expect(String(e.message)).not.toContain("가상 비밀");
  });

  it("없는 gid 는 SHEETS_NO_TAB", async () => {
    const api = fakeSheetsApi();
    const c = new GoogleSheetsClient({ spreadsheetId: "SHEET_ID_FAKE", sheetGid: 99, getAccessToken: async () => "tok", fetch: api.f as typeof fetch });
    await expect(c.read()).rejects.toMatchObject({ code: "SHEETS_NO_TAB" });
  });

  it("열 이름", () => {
    expect([0, 25, 26, 27, 51, 52].map(colName)).toEqual(["A", "Z", "AA", "AB", "AZ", "BA"]);
  });

  it("시트가 안 닿으면 상태에 코드만 남고 앱은 그대로", async () => {
    const { sheet, sync, submit } = await world();
    await submit();
    sheet.failNext = "SHEETS_403";
    await expect(sync.run()).rejects.toThrow();
    expect(sync.status.lastError).toBe("SHEETS_403");
    await sync.run();
    expect(sync.status.lastError).toBeNull();
  });
});
