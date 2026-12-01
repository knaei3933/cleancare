import { FLOW_LABEL } from "../flow";
import { PARKING_LABEL } from "../validation";
import { groupCellText } from "../addons";
import type { Db } from "../db";
import { estimateStage, type ApplicationService, type ApplicationView, type Fail } from "../applications";
import { labelOf, type IntakeOptions } from "../config";
import { isIsoDate } from "../dates";
import { candidatesText, contactText, elevatorText, preferredSlotText, realEstateText } from "../display";
import { stripControl } from "../text";
import { SheetsUnavailableError, type SheetsClient } from "./types";

/**
 * 앱 ⇄ 스프레드시트 동기화. 1 신청 = 1 행, A 열(신청 ID)로 행을 찾는다.
 *
 * 앱 → 시트: 신청·변경·승인·거절·취소 때마다(그리고 정기적으로) 그 행을 앱의 값으로 덮어쓴다. 행은 늘리지 않는다.
 * 시트 → 앱: 정기적으로 읽어, 고칠 수 있는 칸(✎)만 앱에 넣는다. 승인·거절·취소는 앱의 같은 처리(ApplicationService)를
 *   지나간다 → 캘린더·고객 화면·기록이 앱에서 한 것과 같다. 나머지 칸의 변경은 버리고 앱의 값으로 다시 쓴다.
 *
 * 겹침 (앱과 시트에서 같은 것이 바뀜) — 앱이 이긴다:
 *   - 상태(승인·거절·취소): 시트가 마지막으로 쓴 뒤 앱의 신청이 바뀌었으면(version 이 다름) 시트의 상태 변경은 넣지 않는다.
 *   - 메모: 앱에서도 메모가 바뀌었을 때만 겹침 (고객이 다른 칸을 바꾼 것은 메모와 겹치지 않는다).
 *   넣지 못한 변경은 그 행의 "동기화 알림" 칸에 이유를 적고, 앱의 기록(sheet_rejected)과 관리 목록의 확인 표시를 남긴다.
 *
 * 안전: 1행 첫 칸이 "신청 ID" 가 아니고 시트가 비어 있지도 않으면 아무것도 쓰지 않는다 (다른 표를 덮지 않게).
 */

export type ColumnKey =
  | "id"
  | "status"
  | "deliveryDate"
  | "timeSlot"
  | "discount"
  | "upgrade"
  | "note"
  | "rejectReason"
  | "syncNote"
  | "candidates"
  | "range"
  | "moveInDate"
  | "name"
  | "contact"
  | "postalCode"
  | "addressJa"
  | "buildingNameJa"
  | "roomNumber"
  | "elevator"
  | "realEstate"
  | "residentsCount"
  | "entryType"
  | "serviceType"
  | "basicAppliances"
  | "desiredAppliances"
  | "extraAppliances"
  | "rentalFurniture"
  | "floorSheet"
  | "bicycle"
  | "otherExtras"
  | "wantsDiscount"
  | "wantsUpgrade"
  | "preferredTimeSlot"
  | "cancelFee"
  | "calendar"
  | "createdAt"
  | "updatedAt"
  | "estimateStatus"
  | "estimateTotal"
  | "rentalTerm"
  | "refNo"
  | "flowStage"
  | "paymentStatus"
  | "paymentDue"
  | "billed"
  | "paid"
  | "deliveredAt"
  | "kakao"
  | "floor"
  | "parking"
  | "doorCode"
  | "pickup";

/**
 * editable = 시트에서 고칠 수 있는 칸 (머리글 끝에 ✎)
 * addable = 나중에 더한 열. 본번 시트에 이 머리글이 없으면(다른 머리글은 모두 있을 때만) 앱이 1행의 오른쪽 끝(쓰인 칸의 다음)에 머리글을 더한다.
 *   → 머리글이 바뀌는 사이에도 동기화가 멈추지 않는다. 대표가 그 열을 다른 곳으로 옮겨도 이름으로 찾는다.
 */
export const COLUMNS: { key: ColumnKey; header: string; editable?: boolean; addable?: boolean }[] = [
  { key: "id", header: "신청 ID" },
  { key: "status", header: "상태 ✎", editable: true },
  { key: "deliveryDate", header: "확정 배송일 ✎", editable: true },
  { key: "timeSlot", header: "확정 시간대 ✎", editable: true },
  { key: "discount", header: "할인 적용 ✎", editable: true },
  { key: "upgrade", header: "용량 업 적용 ✎", editable: true },
  { key: "note", header: "메모 ✎", editable: true },
  { key: "rejectReason", header: "거절 이유 ✎", editable: true },
  { key: "syncNote", header: "동기화 알림" },
  { key: "candidates", header: "후보일·시간대" },
  { key: "range", header: "희망 기간" },
  { key: "moveInDate", header: "입주일" },
  { key: "name", header: "이름" },
  { key: "contact", header: "연락처" },
  { key: "postalCode", header: "우편번호" },
  { key: "addressJa", header: "주소" },
  { key: "buildingNameJa", header: "맨션" },
  { key: "roomNumber", header: "호실" },
  { key: "elevator", header: "엘리베이터" },
  { key: "realEstate", header: "이용 부동산" },
  { key: "residentsCount", header: "입주 인원" },
  { key: "entryType", header: "입국 형태" },
  { key: "serviceType", header: "서비스 종류" },
  { key: "basicAppliances", header: "기본 가전" },
  { key: "desiredAppliances", header: "희망 가전" },
  { key: "extraAppliances", header: "추가 가전" },
  { key: "rentalFurniture", header: "렌탈 가구" },
  { key: "floorSheet", header: "바닥 보호 시트" },
  { key: "bicycle", header: "자전거" },
  { key: "otherExtras", header: "기타 추가" },
  { key: "wantsDiscount", header: "할인 희망" },
  { key: "wantsUpgrade", header: "용량 업 희망" },
  { key: "preferredTimeSlot", header: "희망 시간대 (예전 신청)" },
  { key: "cancelFee", header: "취소 수수료" },
  { key: "calendar", header: "캘린더 반영" },
  { key: "createdAt", header: "신청 일시" },
  { key: "updatedAt", header: "마지막 변경" },
  // 견적 (estimate). 시트에서 고칠 수 없다 (견적은 관리 화면에서만)
  { key: "estimateStatus", header: "견적 상태", addable: true },
  { key: "estimateTotal", header: "견적 합계 (세금 포함)", addable: true },
  // 렌탈 기간 (feat/term-capup). 예전 신청은 빈 칸. 시트에서 고칠 수 없다
  { key: "rentalTerm", header: "렌탈 기간", addable: true },
  // 입금·납품·카카오 (feat/kakao-flow). 모두 읽기만: 입금·납품은 관리 화면에서만 바꾼다 (잘못 친 값으로 돈의 기록이 바뀌지 않게)
  { key: "refNo", header: "신청 번호", addable: true },
  { key: "flowStage", header: "진행 단계", addable: true },
  { key: "paymentStatus", header: "입금 상태", addable: true },
  { key: "paymentDue", header: "입금 기한", addable: true },
  { key: "billed", header: "청구액", addable: true },
  { key: "paid", header: "입금액·일", addable: true },
  { key: "deliveredAt", header: "납품 완료일", addable: true },
  { key: "kakao", header: "카카오 연결", addable: true },
  // 배송 현장 정보·회수일 (feat/confirm-flow 2차). 읽기만. 현관 비밀번호는 비밀 값이라 시트에는 '입력됨' 만 (값은 관리 화면·캘린더에서)
  { key: "floor", header: "층", addable: true },
  { key: "parking", header: "주차", addable: true },
  { key: "doorCode", header: "현관 비밀번호", addable: true },
  { key: "pickup", header: "회수일", addable: true },
];

const PAYMENT_LABEL: Record<ApplicationView["payment"]["status"], string> = {
  none: "",
  awaiting: "입금 대기",
  confirmed: "입금 확인",
  refund_pending: "환불 대기",
  refunded: "환불 완료",
};

export const HEADER = COLUMNS.map((c) => c.header);
const COL = Object.fromEntries(COLUMNS.map((c, i) => [c.key, i])) as Record<ColumnKey, number>;
/** 승인할 때 함께 읽는 칸. 승인 대기 행에서는 대표가 먼저 적어 둔 값(초안)을 지우지 않는다 */
const DRAFT_KEYS: ColumnKey[] = ["deliveryDate", "timeSlot", "discount", "upgrade", "rejectReason"];
const EDITABLE_KEYS = COLUMNS.filter((c) => c.editable).map((c) => c.key);

export const STATUS_LABEL = {
  estimateDraft: "견적 작성 대기",
  estimateAwaiting: "견적 확인 대기",
  pending: "승인 대기",
  changed: "재승인 대기",
  approved: "승인됨",
  cancelRequested: "취소 요청",
  cancelled: "취소됨",
  rejected: "거절됨",
  completed: "거래 완료",
} as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function statusLabel(v: ApplicationView): string {
  if (v.status === "cancelled") return STATUS_LABEL.cancelled;
  if (v.status === "rejected") return STATUS_LABEL.rejected;
  if (v.status === "completed") return STATUS_LABEL.completed;
  if (v.cancelRequested) return STATUS_LABEL.cancelRequested;
  if (v.status === "approved") return STATUS_LABEL.approved;
  const stage = estimateStage(v);
  if (stage === "draft") return STATUS_LABEL.estimateDraft;
  if (stage === "awaiting") return STATUS_LABEL.estimateAwaiting;
  return v.changeRequested ? STATUS_LABEL.changed : STATUS_LABEL.pending;
}

/** 견적 상태 칸 */
export function estimateStatusText(v: ApplicationView): string {
  const e = v.estimate;
  const stage = estimateStage(v);
  if (!e) return stage === "draft" ? "작성 대기" : "";
  if (e.stale) return `다시 확인 필요 (고객 변경, v${e.version})`;
  if (e.agreedVersion === e.version) return `동의함 (v${e.version}, ${jst(e.agreedAt!)})`;
  return `고객 확인 대기 (v${e.version})`;
}

/** 일본 시간 YYYY-MM-DD HH:mm */
function jst(d: Date): string {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(d)
      .map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}

/** 앱의 값으로 만든 한 행 (동기화 알림 칸은 비움) */
export function rowFor(v: ApplicationView, opts: IntakeOptions): string[] {
  const d = v.data;
  const ox = (b: boolean) => (b ? "O" : "X");
  const names = (ids: string[], list: { id: string; label: string }[]) => ids.map((x) => labelOf(list, x)).join(", ");
  const slotShort = (id: string | null) => opts.timeSlots.find((t) => t.id === id)?.short ?? "";
  const a = v.approved;
  const values: Record<ColumnKey, string> = {
    id: v.id,
    status: statusLabel(v),
    deliveryDate: a?.deliveryDate ?? "",
    timeSlot: a ? slotShort(a.timeSlotId) : "",
    discount: a ? ox(a.discountApplied) : "",
    upgrade: a ? ox(a.upgradeApplied) : "",
    note: v.adminNote,
    rejectReason: v.status === "rejected" ? (v.rejectComment ?? "") : "",
    syncNote: "",
    candidates: candidatesText(d.deliveryCandidates, opts.timeSlots),
    range: `${d.rangeStart} ~ ${d.rangeEnd}`,
    moveInDate: d.moveInDate,
    name: d.name,
    // form-v3: 카카오톡 ID·전화번호는 열을 늘리지 않고 이 칸에 함께 (본번 시트의 머리글을 바꾸지 않기 위해)
    contact: contactText(d),
    postalCode: d.postalCode,
    addressJa: d.addressJa,
    buildingNameJa: d.buildingNameJa,
    roomNumber: d.roomNumber,
    // form-v3: 오토록도 이 칸에 함께 ("있음, 오토록 있음"). 예전 신청은 전처럼 "있음"/"없음"
    elevator: elevatorText(d),
    realEstate: realEstateText(d),
    residentsCount: String(d.residentsCount),
    entryType: labelOf(opts.entryTypes, d.entryType),
    serviceType: labelOf(opts.serviceTypes, d.serviceType),
    basicAppliances: names(d.basicAppliances, opts.basicAppliances.options),
    desiredAppliances: names(d.desiredAppliances, opts.desiredAppliances.options),
    // addon-prices: 고른 품목은 열을 늘리지 않고 이 칸에 함께 ("서큘레이터 ×2 / (글) …"). 예전 신청은 전처럼 글만
    extraAppliances: groupCellText(d, opts, "extraAppliances"),
    rentalFurniture: groupCellText(d, opts, "rentalFurniture"),
    floorSheet: labelOf(opts.floorSheet, d.floorSheet),
    bicycle: ox(d.bicycle),
    otherExtras: d.otherExtras,
    wantsDiscount: d.wantsDiscount ? "희망" : "아니요",
    wantsUpgrade: d.wantsUpgrade ? "희망" : "아니요",
    preferredTimeSlot: d.preferredTimeSlot ? preferredSlotText(opts.timeSlots, d.preferredTimeSlot) : "",
    cancelFee: v.cancelFee ? "있음" : "",
    calendar: v.calendarStatus === "synced" ? "반영됨" : v.calendarStatus === "error" ? `실패 (${v.calendarError ?? ""})` : "",
    createdAt: jst(v.createdAt),
    updatedAt: jst(v.updatedAt),
    estimateStatus: estimateStatusText(v),
    estimateTotal: v.estimate ? String(v.estimate.total) : "",
    rentalTerm: d.rentalTerm ? labelOf(opts.rentalTerms, d.rentalTerm) : "",
    refNo: v.refNo,
    flowStage: FLOW_LABEL[v.stage],
    paymentStatus: PAYMENT_LABEL[v.payment.status],
    paymentDue: v.payment.status === "awaiting" ? (v.payment.dueDate ?? "") : "",
    billed: v.payment.amount !== null ? String(v.payment.amount) : "",
    paid: v.payment.paid ? `${v.payment.paid.amount} (${v.payment.paid.on})` : "",
    deliveredAt: v.deliveredAt ? jst(v.deliveredAt).slice(0, 10) : "",
    // 키·해시는 쓰지 않는다
    kakao: v.kakaoLinked ? "연결됨" : "",
    floor: d.floor,
    parking: [d.parking ? PARKING_LABEL[d.parking] : "", d.parkingNote].filter(Boolean).join(" · "),
    doorCode: d.doorCode ? "입력됨 (관리 화면에서)" : "",
    pickup: v.pickup ? (v.pickup.manual ? v.pickup.date : `${v.pickup.date} 무렵 (어림)`) : "",
  };
  return COLUMNS.map((c) => values[c.key]);
}

// ───────── 시트의 글자 읽기 ─────────

const clean = (s: string | undefined) => stripControl(s ?? "", { multiline: true }).trim();

/** "2026-12-07", "2026/12/7", "2026.12.07" → "2026-12-07". 아니면 null */
export function parseSheetDate(s: string): string | null {
  const m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s.trim());
  if (!m) return null;
  const iso = `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
  return isIsoDate(iso) ? iso : null;
}

/** "오전" / "am" / "오전 (8시~오후 1시)" / "08:00" → 시간대 id */
export function parseSheetSlot(s: string, opts: IntakeOptions): string | null {
  const t = s.trim().toLowerCase();
  if (!t) return null;
  const hit = opts.timeSlots.find((x) => x.id === t || x.short === t || x.label.toLowerCase() === t || x.start === t || `${x.start}~${x.end}` === t);
  return hit?.id ?? null;
}

/** O/X (체크박스 TRUE/FALSE 도). 빈 칸은 null */
export function parseOX(s: string): boolean | null {
  const t = s.trim().toLowerCase();
  if (!t) return null;
  if (["o", "○", "◯", "yes", "true", "예", "적용"].includes(t)) return true;
  if (["x", "×", "no", "false", "아니요", "미적용"].includes(t)) return false;
  return null;
}

/** 칸을 비교할 때의 모양 (시트가 날짜를 2026/12/07 로 보여 줘도 같은 값으로 본다) */
function norm(key: ColumnKey, s: string): string {
  const c = clean(s);
  if (key === "deliveryDate") return parseSheetDate(c) ?? c;
  return c;
}

// ───────── 동기화 ─────────

type Snapshot = { version: number; cells: Partial<Record<ColumnKey, string>>; note: string };

export type SheetSyncStatus = {
  enabled: boolean;
  lastOkAt: Date | null;
  lastError: string | null;
  /** lastError 의 자세한 이유 (예: 없는 머리글의 이름). 시트의 값은 넣지 않는다 */
  lastErrorDetail: string | null;
  lastErrorAt: Date | null;
  /** 지난 번에 시트에서 넣은 변경 / 넣지 못한 변경 */
  applied: number;
  rejected: number;
};

export type SheetSyncResult = { applied: number; rejected: number; written: number };

export class SheetSync {
  private running: Promise<SheetSyncResult> | null = null;
  private again = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  readonly status: SheetSyncStatus = { enabled: true, lastOkAt: null, lastError: null, lastErrorDetail: null, lastErrorAt: null, applied: 0, rejected: 0 };

  constructor(
    private readonly db: Db,
    private readonly svc: ApplicationService,
    private readonly client: SheetsClient,
    private readonly opts: IntakeOptions,
    private readonly cfg: { debounceMs?: number; log?: (line: string) => void } = {},
  ) {}

  /** 앱에서 신청이 바뀌면 조금 기다렸다가 한 번 맞춘다 (여러 번 바뀌어도 한 번) */
  schedule(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.run().catch(() => undefined);
    }, this.cfg.debounceMs ?? 1500);
    this.timer.unref?.();
  }

  /** 한 번 맞춘다. 이미 도는 중이면 끝난 뒤 한 번 더 돈다 (같은 프로세스 안에서 겹치지 않게) */
  run(): Promise<SheetSyncResult> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    const p = (async () => {
      try {
        let r = await this.once();
        while (this.again) {
          this.again = false;
          r = await this.once();
        }
        return r;
      } finally {
        this.running = null;
      }
    })();
    this.running = p;
    return p;
  }

  private async once(): Promise<SheetSyncResult> {
    try {
      const r = await this.reconcile();
      this.status.lastOkAt = new Date();
      this.status.lastError = null;
      this.status.lastErrorDetail = null;
      this.status.applied = r.applied;
      this.status.rejected = r.rejected;
      if (r.applied || r.rejected) this.cfg.log?.(`[sheets] applied=${r.applied} rejected=${r.rejected} written=${r.written}`);
      return r;
    } catch (e) {
      const code = e instanceof SheetsUnavailableError ? e.code : e instanceof SheetLayoutError ? e.code : "SHEETS_ERROR";
      this.status.lastError = code;
      this.status.lastErrorDetail = e instanceof SheetLayoutError ? e.detail : null;
      this.status.lastErrorAt = new Date();
      // 코드만 남긴다 (시트의 내용·토큰은 찍지 않는다)
      this.cfg.log?.(`[sheets] failed: ${code}`);
      throw e;
    }
  }

  private async reconcile(): Promise<SheetSyncResult> {
    const raw = await this.client.read();
    // REVIEW-schedule-sheet M1: 열은 1행의 머리글 이름으로 찾는다 (대표가 열을 넣거나 지우거나 옮겨도 어긋나지 않게).
    // 우리 머리글이 하나라도 없거나 두 번 있으면 이번에는 읽지도 쓰지도 않는다. 대표가 넣은 모르는 열은 읽지도 쓰지도 않는다.
    const layout = sheetLayout(raw);
    // 아래는 "논리 행"(COLUMNS 순서) 으로 다룬다. 쓸 때 실제 열 위치로 바꾼다
    const grid = raw.map((r, i) => (i === 0 ? r : COLUMNS.map((_, j) => r[layout.pos[j]] ?? "")));
    const physicalBlank = (i: number) => (raw[i] ?? []).every((c) => !c.trim());

    const snaps = await this.loadSnapshots();
    let apps = await this.svc.list();
    let byId = new Map(apps.map((a) => [a.id, a]));

    // 시트의 행: id → 행 번호(1부터). 같은 id 가 두 번 있으면 뒤의 것은 지운다 (1 신청 1 행)
    const rowOf = new Map<string, number>();
    const clearRows: number[] = [];
    for (let i = 1; i < grid.length; i++) {
      const id = (grid[i][0] ?? "").trim().toLowerCase();
      if (!UUID.test(id)) continue;
      if (rowOf.has(id) || !byId.has(id)) clearRows.push(i + 1);
      else rowOf.set(id, i + 1);
    }

    // 1) 시트 → 앱
    const notes = new Map<string, string>();
    const drafts = new Map<string, Partial<Record<ColumnKey, string>>>();
    let applied = 0;
    let rejected = 0;
    for (const [id, rowNo] of rowOf) {
      const snap = snaps.get(id);
      const app = byId.get(id)!;
      if (!snap) continue; // 앱이 쓴 적 없는 행 → 앱의 값으로 덮기만 한다
      const row = grid[rowNo - 1];
      const cell = (k: ColumnKey) => clean(row[COL[k]]);
      const edited = EDITABLE_KEYS.filter((k) => norm(k, row[COL[k]] ?? "") !== norm(k, snap.cells[k] ?? ""));
      if (edited.length === 0) continue;
      const out = await this.applyEdits(app, snap, edited, cell);
      applied += out.applied;
      if (out.rejected) {
        rejected++;
        notes.set(id, out.message);
        await this.svc.recordSheetIssue(id, { code: out.code, column: out.column, message: out.message });
      } else if (out.applied) {
        notes.set(id, "");
      }
      if (out.keepDrafts) drafts.set(id, Object.fromEntries(DRAFT_KEYS.map((k) => [k, cell(k)])));
    }
    if (applied || rejected) {
      apps = await this.svc.list();
      byId = new Map(apps.map((a) => [a.id, a]));
    }

    // 2) 앱 → 시트: 머리글 + 신청마다 한 행 (없으면 빈 행을 쓰거나 끝에 붙인다)
    const writes: CellWrite[] = [];
    if (layout.writeHeader) writes.push(...diffCells(1, raw[0] ?? [], HEADER));
    for (const h of layout.appendHeaders) writes.push({ row: 1, col: h.col, values: [h.header] });
    const freeRows: number[] = [...clearRows];
    // 빈 행 = 대표의 열까지 모두 빈 행 (대표가 자기 열에만 적은 행은 쓰지 않는다)
    for (let i = 1; i < grid.length; i++) if (physicalBlank(i)) freeRows.push(i + 1);
    freeRows.sort((a, b) => a - b);
    let next = Math.max(grid.length, 1) + 1;
    const newSnaps: { id: string; snap: Snapshot }[] = [];
    const ordered = [...apps].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    for (const app of ordered) {
      let rowNo = rowOf.get(app.id);
      if (rowNo === undefined) {
        rowNo = freeRows.shift() ?? next++;
        rowOf.set(app.id, rowNo);
      }
      const values = rowFor(app, this.opts);
      // 승인 대기 행: 대표가 승인하려고 먼저 적어 둔 칸(초안)은 지우지 않는다
      const draft = drafts.get(app.id) ?? (this.isDraftable(app) ? this.currentDrafts(grid[rowNo - 1], snaps.get(app.id)) : undefined);
      if (draft && this.isDraftable(app)) for (const k of DRAFT_KEYS) if (draft[k] !== undefined) values[COL[k]] = draft[k]!;
      const prevNote = snaps.get(app.id)?.note ?? "";
      const note = notes.has(app.id) ? notes.get(app.id)! : prevNote;
      values[COL.syncNote] = note;
      writes.push(...toPhysical(rowNo, diffCells(rowNo, grid[rowNo - 1] ?? [], values), layout.pos));
      newSnaps.push({ id: app.id, snap: { version: app.version, cells: Object.fromEntries(EDITABLE_KEYS.map((k) => [k, values[COL[k]]])), note } });
    }
    for (const r of freeRows) {
      if (clearRows.includes(r)) writes.push(...toPhysical(r, diffCells(r, grid[r - 1] ?? [], HEADER.map(() => "")), layout.pos));
    }

    await this.client.write(writes);
    await this.saveSnapshots(newSnaps);
    return { applied, rejected, written: writes.length };
  }

  private isDraftable(app: ApplicationView): boolean {
    return app.status === "pending" && !app.cancelRequested;
  }

  /** 승인 대기 행의 초안 칸은 시트에 있는 그대로 둔다 (앱이 한 번 쓴 뒤로는 대표의 칸) */
  private currentDrafts(row: string[] | undefined, snap: Snapshot | undefined): Partial<Record<ColumnKey, string>> | undefined {
    if (!row || !snap) return undefined;
    return Object.fromEntries(DRAFT_KEYS.map((k) => [k, clean(row[COL[k]])]));
  }

  /**
   * 한 행의 시트 변경을 앱에 넣는다.
   * - 상태 칸: 승인됨 / 거절됨 / 취소됨(취소 요청일 때) 으로만. 앱의 같은 처리를 지나간다. expectedVersion = 시트가 마지막으로 쓴 때의 version
   * - 메모 칸: 앱의 메모가 그 뒤로 바뀌지 않았을 때만
   * - 승인 대기 행의 배송일·시간대·할인·용량 업·거절 이유: 상태를 바꿀 때 함께 읽는 초안. 따로 바꾼 것은 그대로 둔다
   * - 그 밖(승인된 행의 배송일 등): 넣지 않고 되돌린다
   */
  private async applyEdits(
    app: ApplicationView,
    snap: Snapshot,
    edited: ColumnKey[],
    cell: (k: ColumnKey) => string,
  ): Promise<{ applied: number; rejected: boolean; message: string; code: string; column: string; keepDrafts: boolean }> {
    const ok = (n: number, keepDrafts = false) => ({ applied: n, rejected: false, message: "", code: "", column: "", keepDrafts });
    const no = (code: string, column: ColumnKey, message: string, keepDrafts = false) => ({
      applied: 0,
      rejected: true,
      message: `${stamp()} ${message}`,
      code,
      column: COLUMNS[COL[column]].header,
      keepDrafts,
    });
    const conflict = (column: ColumnKey) =>
      no("CONFLICT", column, "앱에서 먼저 바뀌어 시트의 변경을 넣지 않았습니다 (앱 우선). 새 내용을 보고 다시 고쳐 주세요.");
    const fromFail = (f: Fail, column: ColumnKey, keepDrafts = false) =>
      f.code === "VERSION_CONFLICT" || f.code === "NOTE_CONFLICT" ? conflict(column) : no(f.code, column, f.message, keepDrafts);

    const draftable = this.isDraftable(app);
    let n = 0;

    if (edited.includes("status")) {
      const want = cell("status");
      if (want === STATUS_LABEL.approved) {
        if (!draftable) return no("NOT_ALLOWED", "status", "지금 상태에서는 승인할 수 없습니다.");
        const date = parseSheetDate(cell("deliveryDate"));
        const slot = parseSheetSlot(cell("timeSlot"), this.opts);
        if (!date) return no("INVALID", "deliveryDate", "확정 배송일을 2026-12-07 꼴로 적은 뒤 상태를 '승인됨'으로 바꿔 주세요.", true);
        if (!slot) return no("INVALID", "timeSlot", `확정 시간대를 ${this.opts.timeSlots.map((t) => t.short).join(" 또는 ")}으로 적어 주세요.`, true);
        const r = await this.svc.approve(
          app.id,
          {
            expectedVersion: snap.version,
            deliveryDate: date,
            timeSlotId: slot,
            discountApplied: parseOX(cell("discount")) ?? app.approved?.discountApplied ?? false,
            upgradeApplied: parseOX(cell("upgrade")) ?? app.approved?.upgradeApplied ?? false,
            adminNote: cell("note"),
          },
          { via: "sheet" },
        );
        return r.ok ? ok(1) : fromFail(r, "status", true);
      }
      if (want === STATUS_LABEL.rejected) {
        if (app.status !== "pending" && app.status !== "approved") return no("NOT_ALLOWED", "status", "이미 끝난 신청입니다.");
        if (!cell("rejectReason")) return no("INVALID", "rejectReason", "거절 이유(고객에게 보임)를 적은 뒤 상태를 '거절됨'으로 바꿔 주세요.", true);
        const r = await this.svc.reject(app.id, snap.version, cell("rejectReason"), { via: "sheet" });
        if (!r.ok) return fromFail(r, "status", true);
        n++;
      } else if (want === STATUS_LABEL.cancelled) {
        if (!app.cancelRequested) return no("NOT_ALLOWED", "status", "'취소됨'은 고객의 취소 요청이 있을 때만 고를 수 있습니다.");
        const r = await this.svc.approveCancel(app.id, snap.version, { via: "sheet" });
        if (!r.ok) return fromFail(r, "status");
        n++;
      } else {
        return no(
          "NOT_ALLOWED",
          "status",
          `상태는 '${STATUS_LABEL.approved}'·'${STATUS_LABEL.rejected}'·'${STATUS_LABEL.cancelled}'(취소 요청일 때)으로만 바꿀 수 있습니다.`,
          draftable,
        );
      }
    }
    // 상태를 바꾸지 않고 승인·거절 칸만 바꿈: 승인 대기 행이면 초안으로 둔다, 아니면 되돌린다 (메모는 따로 넣는다)
    const locked = edited.includes("status") ? [] : edited.filter((k) => DRAFT_KEYS.includes(k));
    const lockedFail =
      locked.length > 0 && !draftable
        ? no("NOT_ALLOWED", locked[0], "승인 대기가 아닌 신청의 배송일·시간대·할인·거절 이유는 시트에서 바꿀 수 없습니다 (앱도 같습니다).")
        : null;

    if (edited.includes("note")) {
      const r = await this.svc.updateAdminNote(app.id, snap.cells.note ?? "", cell("note"), { via: "sheet" });
      if (!r.ok) return fromFail(r, "note", draftable);
      if (r.changed) n++;
    }
    if (lockedFail) return { ...lockedFail, applied: n };
    return ok(n, draftable);
  }

  private async loadSnapshots(): Promise<Map<string, Snapshot>> {
    const rows = await this.db.query<{ application_id: string; version: number; cells: Snapshot["cells"]; note: string }>(
      "select application_id, version, cells, note from sheet_sync_rows",
    );
    return new Map(rows.map((r) => [r.application_id, { version: r.version, cells: r.cells, note: r.note }]));
  }

  private async saveSnapshots(list: { id: string; snap: Snapshot }[]): Promise<void> {
    if (list.length === 0) return;
    const now = new Date();
    await this.db.transaction(async (tx) => {
      for (const { id, snap } of list) {
        // 신청이 그 사이 지워졌으면(보관 기간) 넣지 않는다
        await tx.query(
          `insert into sheet_sync_rows (application_id, version, cells, note, updated_at)
           select $1, $2, $3, $4, $5 where exists (select 1 from applications where id = $1)
           on conflict (application_id) do update set version = $2, cells = $3, note = $4, updated_at = $5`,
          [id, snap.version, JSON.stringify(snap.cells), snap.note, now],
        );
      }
    });
  }
}

export class SheetLayoutError extends Error {
  /** detail: 사람이 읽는 이유 (머리글 이름만. 시트의 값은 넣지 않는다) */
  constructor(
    public readonly code: string,
    public readonly detail: string = "",
  ) {
    super(code);
  }
}

/**
 * 1행에서 우리 열의 위치를 찾는다. pos[j] = COLUMNS[j] 가 있는 실제 열 번호(0 = A).
 * - 시트가 아주 비었으면: A 열부터 우리 순서대로 (머리글을 쓴다)
 * - 아니면 우리 머리글이 모두 꼭 한 번씩 있어야 한다. 없거나 겹치면 SHEETS_HEADER_MISMATCH (읽지도 쓰지도 않음)
 * - 다만 나중에 더한 열(addable)만 없으면 오른쪽 끝에 머리글을 더하고 그대로 돈다 (견적 열을 더한 때의 옮겨 가기)
 */
export function sheetLayout(raw: string[][]): { pos: number[]; writeHeader: boolean; appendHeaders: { col: number; header: string }[] } {
  const blank = raw.every((r) => r.every((c) => !c.trim()));
  if (blank) return { pos: COLUMNS.map((_, j) => j), writeHeader: true, appendHeaders: [] };
  const first = (raw[0] ?? []).map((c) => c.trim());
  const missing: string[] = [];
  const twice: string[] = [];
  const pos = HEADER.map((h) => {
    const at = first.indexOf(h);
    if (at < 0) missing.push(h);
    else if (first.indexOf(h, at + 1) >= 0) twice.push(h);
    return at;
  });
  if (missing.length === HEADER.length) throw new SheetLayoutError("SHEETS_HEADER_MISMATCH", "1행이 이 앱의 머리글이 아닙니다");
  // 나중에 더한 열(addable)만 없으면: 쓰인 칸(어느 행이든)의 오른쪽 끝 다음부터 머리글을 더한다 (대표의 칸을 덮지 않는다)
  const addable = new Set(COLUMNS.filter((c) => c.addable).map((c) => c.header));
  const appendHeaders: { col: number; header: string }[] = [];
  if (!twice.length && missing.length > 0 && missing.every((h) => addable.has(h))) {
    let width = 0;
    for (const r of raw) for (let i = r.length - 1; i >= 0; i--) if ((r[i] ?? "").trim()) { width = Math.max(width, i + 1); break; }
    for (const h of missing) {
      const j = HEADER.indexOf(h);
      pos[j] = width;
      appendHeaders.push({ col: width, header: h });
      width++;
    }
    return { pos, writeHeader: false, appendHeaders };
  }
  if (missing.length || twice.length) {
    const parts = [missing.length ? `없는 머리글: ${missing.join(", ")}` : "", twice.length ? `두 번 있는 머리글: ${twice.join(", ")}` : ""];
    throw new SheetLayoutError("SHEETS_HEADER_MISMATCH", parts.filter(Boolean).join(" / "));
  }
  return { pos, writeHeader: false, appendHeaders };
}

/** 논리 열(COLUMNS 순서)의 쓰기 → 실제 열의 쓰기 (이어진 실제 열끼리 다시 묶는다) */
function toPhysical(row: number, logical: CellWrite[], pos: number[]): CellWrite[] {
  const cells = logical.flatMap((w) => w.values.map((v, i) => ({ col: pos[w.col + i], v }))).sort((a, b) => a.col - b.col);
  const out: CellWrite[] = [];
  for (const c of cells) {
    const last = out.at(-1);
    if (last && last.col + last.values.length === c.col) last.values.push(c.v);
    else out.push({ row, col: c.col, values: [c.v] });
  }
  return out;
}

type CellWrite = { row: number; col: number; values: string[] };

/**
 * 한 행에서 다른 칸만 골라 이어진 덩어리로 쓴다. 바뀌지 않은 칸은 쓰지 않는다
 * → 읽은 뒤 쓰기 전 사이에 대표가 고친 다른 칸을 덮지 않는다.
 */
function diffCells(row: number, have: string[], want: string[]): CellWrite[] {
  const out: CellWrite[] = [];
  let cur: CellWrite | null = null;
  for (let i = 0; i < want.length; i++) {
    if ((have[i] ?? "") === want[i]) {
      cur = null;
      continue;
    }
    if (cur && cur.col + cur.values.length === i) cur.values.push(want[i]);
    else {
      cur = { row, col: i, values: [want[i]] };
      out.push(cur);
    }
  }
  return out;
}

function stamp(): string {
  return `[${jst(new Date())}]`;
}
