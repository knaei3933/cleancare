/**
 * 캘린더 연결 口(인터페이스).
 * - key: 중복 방지 키 = 신청 id. 같은 key 로 upsert 하면 일정은 하나만 유지된다.
 * - 실제 Google 연결은 README 의 "Google 캘린더 연결" 절차대로 이 인터페이스를 구현해 끼운다.
 */
export type CalendarEvent = {
  key: string;
  title: string;
  description: string;
  /** YYYY-MM-DD (배송일) */
  date: string;
  /** HH:MM, 없으면 종일 일정 */
  start: string | null;
  end: string | null;
  timeZone: string;
};

export interface CalendarGateway {
  /** 만들거나(없으면) 고친다(있으면). */
  upsert(event: CalendarEvent): Promise<void>;
  /** 지운다. 이미 없으면 그냥 성공. */
  remove(key: string): Promise<void>;
}

export class CalendarUnavailableError extends Error {
  constructor(public readonly code: string) {
    super(`calendar unavailable: ${code}`);
  }
}
