import type { TimeSlot } from "./config";
import { ANY_TIME_SLOT, type ApplicationData } from "./validation";

/** 이용 부동산의 표시. 예전 신청에서 비어 있던 것은 전처럼 "-" */
export function realEstateText(d: Pick<ApplicationData, "realEstateVia" | "realEstateAgency">): string {
  if (d.realEstateVia === "direct") return "부동산 없이 직접 신청";
  return d.realEstateAgency || "-";
}

/** 고객의 희망 시간대 표시 */
export function preferredSlotText(slots: TimeSlot[], id: string): string {
  if (id === ANY_TIME_SLOT) return "시간대 상관없음";
  const t = slots.find((x) => x.id === id);
  return t ? `${t.short} ${t.start}~${t.end} 희망` : id;
}
