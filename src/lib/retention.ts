/**
 * 보관 기간 (개인정보를 필요 없어진 뒤 오래 두지 않기 위해).
 * - RETENTION_DAYS_DONE: 배송 완료(승인되어 배송일이 지난 신청). 배송일 + N일 이 되는 날(일본 시간)부터 지운다.
 * - RETENTION_DAYS_CLOSED: 거절·취소된 신청. 거절·취소한 날(일본 시간) + N일 이 되는 날부터 지운다.
 * 설정이 없거나 비어 있으면 끔 (아무것도 지우지 않음). 기본은 끔.
 * 지울 때는 신청 행을 통째로 지운다 (처리 기록도 함께). 남기는 것은 "언제·어느 쪽·며칠 기준·몇 건" 뿐.
 * 캘린더 일정은 건드리지 않는다.
 */
export type RetentionPolicy = { doneDays: number | null; closedDays: number | null };

function parseDays(name: string, raw: string | undefined): number | null {
  const v = raw?.trim();
  if (!v) return null;
  if (!/^[1-9]\d{0,4}$/.test(v)) throw new Error(`${name} 은 1 이상의 정수(일수)로 적어 주세요. 끄려면 비워 둡니다.`);
  return Number(v);
}

export function retentionFromEnv(env: Record<string, string | undefined>): RetentionPolicy {
  return {
    doneDays: parseDays("RETENTION_DAYS_DONE", env.RETENTION_DAYS_DONE),
    closedDays: parseDays("RETENTION_DAYS_CLOSED", env.RETENTION_DAYS_CLOSED),
  };
}

export const RETENTION_OFF: RetentionPolicy = { doneDays: null, closedDays: null };
