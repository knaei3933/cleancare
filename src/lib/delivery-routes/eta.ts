import type { TimeSlot } from "../config";

export type StopTimingInput = {
  stopId: string;
  approvedTimeSlotId: string | null;
  serviceMinutes: number;
};

export type PlannedWindow = {
  start: string;
  end: string;
  slotId: string | null;
  /** 承諾した午前/午後から、めやすが外れたか。確定データは自動では変えない。 */
  slotMismatch: boolean;
};

export type TimingSettings = {
  travelMinutes: number;
};

function minutesOf(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
}

function clockOf(total: number): string {
  const normalized = ((total % 1440) + 1440) % 1440;
  const h = Math.floor(normalized / 60);
  const m = normalized % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/**
 * 有料 API を使わない最初のめやす。
 * 「時間帯の始まり + 最初の移動 + 前の軒の作業と移動」で幅を作る。幅の長さは、その軒の作業時間。
 */
export function plannedWindows(
  stops: StopTimingInput[],
  slots: TimeSlot[],
  settings: TimingSettings,
): Map<string, PlannedWindow> {
  const result = new Map<string, PlannedWindow>();
  let minutes: number | null = null;
  for (const stop of stops) {
    const slot = slots.find((x) => x.id === stop.approvedTimeSlotId) ?? null;
    // 現在の軒の時間帯の始まりまで戻す。午前の順番が午後に変わったときでも、
    // その軒の約束の時間帯を基準にして、外れていることを分かるようにする。
    const slotStart = slot ? minutesOf(slot.start) : 8 * 60;
    if (minutes === null) {
      minutes = slotStart + settings.travelMinutes;
    } else {
      minutes = Math.max(slotStart, minutes + settings.travelMinutes);
    }
    const start = minutes;
    const end = start + stop.serviceMinutes;
    const slotEnd = slot ? minutesOf(slot.end) : 13 * 60;
    result.set(stop.stopId, {
      start: clockOf(start),
      end: clockOf(end),
      slotId: slot?.id ?? null,
      slotMismatch: start < slotStart || end > slotEnd,
    });
    minutes = end;
  }
  return result;
}
