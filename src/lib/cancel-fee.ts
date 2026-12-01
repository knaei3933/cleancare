// 고객 화면(클라이언트)에서도 쓰므로 서버 전용 모듈에 의존하지 않는 곳에 둔다.
/** 승인 후 취소의 수수료 안내 (금액은 정하지 않는다: 대표가 따로 연락) */
export const CANCEL_FEE_NOTICE = {
  customer: "대표가 이미 승인한 신청이라 취소 수수료가 붙습니다. 금액은 대표가 따로 연락드립니다.",
  admin: "승인한 뒤의 취소 요청이라 취소 수수료가 붙습니다. 금액은 대표가 정해 고객에게 따로 연락해 주세요.",
} as const;

const yenText = (n: number) => `${n.toLocaleString("ja-JP")}엔`;

/** 수수료의 글: "20,000엔 (세금 별도)" / "20,000엔 (세금 포함)" */
export function feeText(fee: number, taxExcluded: boolean): string {
  return `${yenText(fee)} (세금 ${taxExcluded ? "별도" : "포함"})`;
}

/** 실제로 받는 수수료 (세금 포함, 엔 미만 버림). 세금 포함으로 정한 금액은 그대로 */
export function taxIncludedFee(fee: number, taxExcluded: boolean, taxRatePercent: number): number {
  return taxExcluded ? Math.floor((fee * (100 + taxRatePercent)) / 100) : fee;
}

/**
 * feat/confirm-flow: 고객이 배송일을 확정할 때 취소·변경 조건에 동의한 신청의 수수료 안내 (그때 동의한 금액).
 * 예전에 대표가 승인만 한 신청(동의한 조건 없음)은 위의 CANCEL_FEE_NOTICE 그대로 (금액은 대표가 연락).
 * charged = 실제로 받는 금액 (세금 포함). 세금 별도로 동의한 금액이면 함께 보인다
 */
export function confirmedCancelFeeNotice(feeYen: number, taxExcluded = false, charged = feeYen): { customer: string; admin: string } {
  const agreed = feeText(feeYen, taxExcluded);
  const incl = taxExcluded ? `, 세금 포함 ${yenText(charged)}` : "";
  return {
    customer: `배송일을 확정하신 뒤의 취소라, 확정할 때 동의하신 취소 수수료 ${agreed}${incl}이 듭니다.`,
    admin: `고객이 배송일을 확정할 때 동의한 취소 수수료: ${agreed}${incl} (아래 칸에 세금 포함 금액을 넣어 두었습니다. 사정에 따라 바꿀 수 있습니다)`,
  };
}
