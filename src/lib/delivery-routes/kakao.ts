import { labelOf, type TimeSlot } from "../config";

export type KakaoNoticeInput = {
  refNo: string;
  routeDate: string;
  windowStart: string;
  windowEnd: string;
  timeSlotId: string | null;
  timeSlots: TimeSlot[];
  viewUrl: string;
};

function hourOf(hhmm: string): string {
  const [h, m] = hhmm.split(":").map(Number);
  return m === 0 ? `${h}시` : `${h}시 ${String(m).padStart(2, "0")}분`;
}

function dateOf(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  const weekday = ["일", "월", "화", "수", "목", "금", "토"][new Date(`${iso}T00:00:00Z`).getUTCDay()];
  return `${m}/${d}(${weekday})`;
}

/** 대표가 카카오톡 1:1 채팅에 붙여 넣는 한국어 문장。自動送信はしない。 */
export function routeKakaoText(input: KakaoNoticeInput): string {
  const slot = labelOf(input.timeSlots, input.timeSlotId);
  const window = `${hourOf(input.windowStart)}~${hourOf(input.windowEnd)}경`;
  const lines = [
    "안녕하세요, 클린케어입니다.",
    `신청 번호: ${input.refNo}`,
    `${dateOf(input.routeDate)} ${slot} ${window}에 찾아갑니다.`,
    "미리 일정을 확인해 주시고, 그때 자리에 계시면 감사하겠습니다.",
    `자세히 보기: ${input.viewUrl}`,
    "(링크는 7일 동안 열립니다.)",
  ];
  return lines.join("\n");
}
