import { hasStreetNumber, PARKING_LABEL, type Parking } from "../validation";

export type ParkingFacts = { parking: string; parkingNote?: string };

/** route 관리 화면과 driver 화면에서 같은 주차 표시를 쓴다. id 는 화면에 내보내지 않는다. */
export function parkingText(value: ParkingFacts): string {
  const label = PARKING_LABEL[value.parking as Parking] ?? "잘 모름";
  return [label, value.parkingNote?.trim()].filter(Boolean).join(" / ");
}

/** 이미 저장된 신청 중 번지가 없어 보이는 곳은 Maps 가 실패할 수 있음을 알린다. */
export function addressNeedsMapWarning(addressJa: string): boolean {
  return !hasStreetNumber(addressJa);
}

/** 드라이버 화면의 차례. 첫 집은 '1곳째' 보다 '첫 번째' 가 자연스럽다. */
export function stopOrderLabel(position: number): string {
  return position === 1 ? "첫 번째" : `${position}번째`;
}
