"use server";

import { ctx } from "@/src/lib/server";
import { dataToRaw, formToRaw, type FormState } from "@/src/lib/form";
import { labelOf, loadOptions } from "@/src/lib/config";
import { candidateText } from "@/src/lib/display";
import { legacyOptional, type LegacyOptional } from "@/src/lib/validation";
import { estimateStage, type EstimateStage } from "@/src/lib/applications";
import type { EstimateLine } from "@/src/lib/estimate";

/** 일본 시간 YYYY-MM-DD HH:mm */
const jst = (d: Date) => {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(d)
      .map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
};

export type MyView = {
  status: "pending" | "approved" | "cancelled" | "rejected";
  changeRequested: boolean;
  cancelRequested: boolean;
  /** 승인 후의 취소 요청 → 취소 수수료가 붙는다 (금액은 대표가 연락) */
  cancelFee: boolean;
  /** 대표가 한 번이라도 승인했는가. true 면 고객 혼자 취소할 수 없고 "취소 요청"만 된다 */
  approvedOnce: boolean;
  rejectComment: string | null;
  version: number;
  values: ReturnType<typeof dataToRaw>;
  rangeStart: string;
  rangeEnd: string;
  /** 고른 렌탈 기간의 이름 (예: "1년"). 예전 신청은 "" */
  rentalTerm: string;
  /** 고른 후보일 (한 줄에 하나, 예: "2026-12-05(토) 오전·오후"). 예전 신청은 [] */
  candidates: string[];
  /** 예전 신청을 고칠 때 비워 둬도 되는 칸 */
  legacy: LegacyOptional;
  approved: null | { deliveryDate: string; timeSlot: string };
  /** 견적 단계와 (보낸 것이 있으면) 그 내용. 고객에게는 줄·합계·동의만 보인다 (대표의 '확인 필요' 표시는 보내기 전에 없어진다) */
  estimateStage: EstimateStage;
  estimate: null | { version: number; lines: { label: string; amount: number }[]; taxRate: number; subtotal: number; tax: number; total: number; stale: boolean; agreedAt: string | null };
  inquiries: { at: string; message: string }[];
};

export async function loadMine(token: string): Promise<MyView | null> {
  const { svc } = await ctx();
  const v = await svc.getForCustomer(token);
  if (!v) return null;
  const opts = loadOptions();
  return {
    status: v.status,
    changeRequested: v.changeRequested,
    cancelRequested: v.cancelRequested,
    cancelFee: v.cancelFee,
    approvedOnce: v.approved !== null,
    // 거절 코멘트는 고객에게 보여 주기 위한 것 (대표 메모·할인 판단은 보이지 않음)
    rejectComment: v.status === "rejected" ? v.rejectComment : null,
    version: v.version,
    values: dataToRaw(v.data),
    rangeStart: v.data.rangeStart,
    rangeEnd: v.data.rangeEnd,
    rentalTerm: v.data.rentalTerm ? labelOf(opts.rentalTerms, v.data.rentalTerm) : "",
    candidates: v.data.deliveryCandidates.map((c) => candidateText(c, opts.timeSlots)),
    legacy: legacyOptional(v.data),
    estimateStage: estimateStage(v),
    estimate: v.estimate
      ? {
          version: v.estimate.version,
          lines: v.estimate.lines.map((l: EstimateLine) => ({ label: l.label, amount: l.amount })),
          taxRate: v.estimate.taxRate,
          subtotal: v.estimate.subtotal,
          tax: v.estimate.tax,
          total: v.estimate.total,
          stale: v.estimate.stale,
          agreedAt: v.estimate.agreedVersion === v.estimate.version && v.estimate.agreedAt ? jst(v.estimate.agreedAt) : null,
        }
      : null,
    inquiries: (await svc.estimateInquiriesForCustomer(token)).map((q) => ({ at: jst(q.at), message: q.message })),
    // 고객에게는 날짜·시간대만 보여 준다 (대표 메모·할인 판단은 보이지 않음)
    approved: v.approved && v.status === "approved"
      ? { deliveryDate: v.approved.deliveryDate, timeSlot: labelOf(opts.timeSlots, v.approved.timeSlotId) }
      : null,
  };
}

export async function updateMine(prev: FormState, fd: FormData): Promise<FormState> {
  const { svc } = await ctx();
  const token = String(fd.get("$token") ?? "");
  const version = Number(fd.get("$version"));
  const raw = formToRaw(fd);
  const res = await svc.updateByCustomer(token, raw, version);
  if (!res.ok) return { seq: prev.seq + 1, ok: false, message: res.message, errors: res.errors, values: raw };
  return { seq: prev.seq + 1, ok: true, message: "저장했습니다.", values: dataToRaw(res.view.data), version: res.view.version };
}

export async function cancelMine(token: string): Promise<{ ok: boolean; message: string }> {
  const { svc } = await ctx();
  const res = await svc.cancelByCustomer(token);
  if (!res.ok) return { ok: false, message: res.message };
  const v = await svc.getForCustomer(token);
  return v?.status === "cancelled"
    ? { ok: true, message: "취소했습니다. 취소 수수료는 없습니다." }
    : { ok: true, message: "취소를 요청했습니다. 대표가 확인하면 취소가 확정됩니다." };
}

/** 승인 후의 취소 요청을 거둔다 (정해진 배송 일정은 그대로) */
export async function withdrawCancelMine(token: string): Promise<{ ok: boolean; message: string }> {
  const { svc } = await ctx();
  const res = await svc.withdrawCancelRequest(token);
  return res.ok
    ? { ok: true, message: "취소 요청을 거뒀습니다. 정해진 배송 일정은 그대로입니다." }
    : { ok: false, message: res.message };
}

/** 견적에 동의 (본 견적의 version 을 함께 보낸다: 그사이 대표가 고쳤으면 거절) */
export async function agreeMine(token: string, estimateVersion: number): Promise<{ ok: boolean; message: string }> {
  const { svc } = await ctx();
  const res = await svc.agreeEstimate(String(token), Number(estimateVersion));
  return res.ok ? { ok: true, message: "견적에 동의했습니다. 대표가 배송일을 정해 승인하면 카카오톡으로 알려 드립니다." } : { ok: false, message: res.message };
}

/** 견적에 문의 남기기 (대표가 카카오톡으로 답한다) */
export async function inquireMine(token: string, message: string): Promise<{ ok: boolean; message: string }> {
  const { svc } = await ctx();
  const res = await svc.inquireEstimate(String(token), typeof message === "string" ? message.slice(0, 2000) : "");
  return res.ok ? { ok: true, message: "문의를 보냈습니다. 대표가 카카오톡으로 답해 드립니다." } : { ok: false, message: res.message };
}
