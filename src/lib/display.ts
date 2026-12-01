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

const AUTO_LOCK_TEXT: Record<string, string> = { yes: "있음", no: "없음", unknown: "모름" };

/** 오토록의 표시. 예전 신청(이 칸이 생기기 전)은 "" */
export function autoLockText(v: string): string {
  return AUTO_LOCK_TEXT[v] ?? "";
}

/** 엘리베이터와 오토록을 한 칸에 (시트의 "엘리베이터" 열). 예전 신청은 전처럼 "있음"/"없음" 만 */
export function elevatorText(d: Pick<ApplicationData, "elevator" | "autoLock">): string {
  const ev = d.elevator ? "있음" : "없음";
  return d.autoLock ? `${ev}, 오토록 ${autoLockText(d.autoLock)}` : ev;
}

/**
 * 연락처를 한 줄로 (시트의 "연락처" 열·관리 목록).
 * 새 신청: "카카오톡 ID: x / 전화: y". 예전 신청(한 칸)은 전처럼 그 값. 예전 신청에 ID 를 더 적었으면 둘 다.
 */
export function contactText(d: Pick<ApplicationData, "contact" | "kakaoId" | "phone">): string {
  const parts = [d.kakaoId ? `카카오톡 ID: ${d.kakaoId}` : "", d.phone ? `전화: ${d.phone}` : ""].filter(Boolean);
  if (parts.length === 0) return d.contact;
  if (d.contact) parts.push(`예전 연락처: ${d.contact}`);
  return parts.join(" / ");
}
