import type { ApplicationData } from "./validation";

/**
 * 고객이 신청을 움직였을 때의 소식 (커밋 뒤에 한 번). 대표의 동작에서는 나오지 않는다.
 * 대표의 카카오톡 "나와의 채팅" 알림(kakao-notify)이 쓴다.
 * - fields: 바뀐 칸의 키만 (값은 담지 않는다)
 * - text: 고객이 쓴 글 (문의만. 받는 쪽이 앞 60자로 자른다)
 */
export type CustomerEventKind =
  | "submitted"
  | "changed"
  | "cancelled"
  | "cancel_requested"
  | "cancel_withdrawn"
  | "estimate_agreed"
  | "inquiry"
  | "date_confirmed"
  | "date_declined"
  | "rental_end_chosen";

export type CustomerEvent = {
  kind: CustomerEventKind;
  applicationId: string;
  refNo: string;
  name: string;
  fields?: (keyof ApplicationData)[];
  text?: string;
  via?: "web" | "link" | "kakao";
};
