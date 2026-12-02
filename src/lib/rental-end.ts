import { percentOfYen } from "./addons";

export const RENTAL_END_CHOICES = ["pickup", "extend", "purchase", "move"] as const;
export type RentalEndChoiceKind = (typeof RENTAL_END_CHOICES)[number];

export const RENTAL_END_LABELS: Record<RentalEndChoiceKind, string> = {
  pickup: "회수",
  extend: "연장",
  purchase: "구매",
  move: "운반",
};

export type RentalEndChoiceView = {
  seq: number;
  status: "requested" | "approved" | "declined";
  choice: RentalEndChoiceKind;
  note: string;
  move: null | {
    fromAddress: string;
    fromBuilding: string;
    fromRoom: string;
    toAddress: string;
    toBuilding: string;
    toRoom: string;
  };
  requestedAt: Date;
  decidedAt: Date | null;
  decisionNote: string;
};

export type RentalEndWindow = { pickupDate: string; start: string; end: string; dueDays: number | null };

/** 사용 11개월쯤의 알림 구간: 회수 예정일의 45일 전부터 30일 전까지 (경계 포함) */
export function rentalEndWindow(pickupDate: string, today: string): RentalEndWindow | null {
  if (!isDate(pickupDate) || !isDate(today)) return null;
  const due = utcDays(pickupDate) - utcDays(today);
  if (due < 30 || due > 45) return null;
  return { pickupDate, start: addDaysIso(pickupDate, -45), end: addDaysIso(pickupDate, -30), dueDays: due };
}

/** 대표가 목록에서 바로 쓸 수 있는지. 고객의 선택이 열려 있으면 창 밖이라도 다시 보여 준다 */
type EndAttentionInput = {
  status: string;
  pickup: null | { date: string; manual?: boolean };
  endContactedAt: Date | null;
  endChoice: RentalEndChoiceView | null;
};

export function rentalEndNeedsAttention(v: EndAttentionInput, today: string): RentalEndWindow | null {
  if (v.status !== "approved" && v.status !== "completed") return null;
  const w = v.pickup ? rentalEndWindow(v.pickup.date, today) : null;
  if (w) return w;
  if (v.endChoice?.status === "requested" && v.pickup) {
    const due = utcDays(v.pickup.date) - utcDays(today);
    return { pickupDate: v.pickup.date, start: addDaysIso(v.pickup.date, -45), end: addDaysIso(v.pickup.date, -30), dueDays: due >= 0 ? due : null };
  }
  return null;
}

export type RentalEndInput = {
  choice: RentalEndChoiceKind;
  note: string;
  move: null | RentalEndChoiceView["move"];
};

export function validateRentalEndInput(raw: Record<string, unknown>): { ok: true; value: RentalEndInput } | { ok: false; message: string } {
  const choice = raw.choice;
  if (typeof choice !== "string" || !(RENTAL_END_CHOICES as readonly string[]).includes(choice)) return { ok: false, message: "회수·연장·구매·운반 중 하나를 골라 주세요." };
  const note = cleanText(raw.note, 500);
  const move =
    choice === "move"
      ? {
          fromAddress: cleanText(raw.fromAddress, 200),
          fromBuilding: cleanText(raw.fromBuilding, 100),
          fromRoom: cleanText(raw.fromRoom, 20),
          toAddress: cleanText(raw.toAddress, 200),
          toBuilding: cleanText(raw.toBuilding, 100),
          toRoom: cleanText(raw.toRoom, 20),
        }
      : null;
  if (choice === "move" && (!move!.fromAddress || !move!.toAddress || !move!.toBuilding || !move!.toRoom)) {
    return { ok: false, message: "운반을 고르면 옮기기 전 주소와 옮길 주소·맨션·호실을 적어 주세요." };
  }
  return { ok: true, value: { choice: choice as RentalEndChoiceKind, note, move } };
}

export function parseRentalEndChoice(raw: unknown): RentalEndChoiceView | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const v = raw as Record<string, unknown>;
  if (typeof v.seq !== "number" || typeof v.choice !== "string" || !(RENTAL_END_CHOICES as readonly string[]).includes(v.choice)) return null;
  if (typeof v.status !== "string" || !["requested", "approved", "declined"].includes(v.status)) return null;
  if (typeof v.requestedAt !== "string" || !isIsoTime(v.requestedAt)) return null;
  const m = v.move && typeof v.move === "object" ? (v.move as Record<string, unknown>) : null;
  return {
    seq: v.seq,
    status: v.status as RentalEndChoiceView["status"],
    choice: v.choice as RentalEndChoiceKind,
    note: typeof v.note === "string" ? v.note.slice(0, 500) : "",
    move: m
      ? {
          fromAddress: text(m.fromAddress, 200),
          fromBuilding: text(m.fromBuilding, 100),
          fromRoom: text(m.fromRoom, 20),
          toAddress: text(m.toAddress, 200),
          toBuilding: text(m.toBuilding, 100),
          toRoom: text(m.toRoom, 20),
        }
      : null,
    requestedAt: new Date(v.requestedAt),
    decidedAt: isIsoTime(v.decidedAt) ? new Date(v.decidedAt) : null,
    decisionNote: typeof v.decisionNote === "string" ? v.decisionNote.slice(0, 500) : "",
  };
}

/** 연장: 처음 1년 기본 요금을 100% 로 보고, 1년 연장분은 80%. 1엔 미만은 버린다 (기존 % 계산과 같다) */
export function oneYearExtensionPrice(basePrice: number | null): number | null {
  return basePrice === null ? null : percentOfYen(basePrice, 80);
}

export function rentalEndNotice(
  v: { refNo: string; pickup: null | { date: string; manual?: boolean }; data: unknown; endChoice: RentalEndChoiceView | null },
  viewUrl: string,
  extensionPrice: number | null,
): string {
  const pickup = v.pickup?.date ?? "미정";
  const ext = extensionPrice === null ? "1년 기본 요금의 80% (요금 확인 후)" : `1년 기본 요금의 80% (${percentOfYen(extensionPrice, 100).toLocaleString("ja-JP")}엔 세금 별도를 100%로 계산)`;
  return [
    `[렌탈 종료 안내] ${v.refNo}`,
    "",
    `회수 예정일은 ${pickup} 무렵입니다. 다음 중 하나를 골라 주세요.`,
    "· 회수: 남은 기간에 클린케어가 정한 날에 회수합니다. 급하게 부탁하시면 추가 회수 비용이 생길 수 있습니다.",
    `· 연장: 1년 연장은 처음 1년 기본 요금의 80%입니다. 예: ${ext}`,
    "· 구매: 사용한 제품을 구매로 바꿀 수 있습니다. 상태·재고를 확인한 뒤 금액을 안내합니다.",
    "· 운반: 이사 시 렌탈 제품 운반은 무료입니다. 렌탈 제품 외 물건은 별도 안내 금액으로 옮길 수 있습니다. 운반을 고르면 이사 전·후 주소를 입력해 주세요.",
    "",
    `아래 내 신청 화면에서 골라 주세요: ${viewUrl}`,
    "선택은 대표가 확인하고 확정합니다. 궁금한 점은 이 채팅으로 알려 주세요.",
  ].join("\n");
}

function cleanText(v: unknown, max: number): string {
  return typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max) : "";
}

function text(v: unknown, max: number): string {
  return typeof v === "string" ? v.slice(0, max) : "";
}

function isDate(v: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(`${v}T00:00:00Z`));
}

function isIsoTime(v: unknown): v is string {
  return typeof v === "string" && v.length > 0 && Number.isFinite(Date.parse(v));
}

function utcDays(iso: string): number {
  return Date.parse(`${iso}T00:00:00Z`) / 86_400_000;
}

function addDaysIso(iso: string, days: number): string {
  return new Date(utcDays(iso) * 86_400_000 + days * 86_400_000).toISOString().slice(0, 10);
}
