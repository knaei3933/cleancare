import type { TimeSlot } from "./config";
import { ANY_TIME_SLOT, type ApplicationData, type DeliveryCandidate } from "./validation";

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

const WD = ["일", "월", "화", "수", "목", "금", "토"];

/** 후보 하나: "2026-12-05(토) 오전·오후" */
export function candidateText(c: DeliveryCandidate, slots: TimeSlot[]): string {
  const wd = WD[new Date(`${c.date}T00:00:00Z`).getUTCDay()];
  return `${c.date}(${wd}) ${c.slots.map((s) => slots.find((t) => t.id === s)?.short ?? s).join("·")}`;
}

/** 후보 전부 (없으면 "") */
export function candidatesText(list: DeliveryCandidate[], slots: TimeSlot[]): string {
  return list.map((c) => candidateText(c, slots)).join(" / ");
}
