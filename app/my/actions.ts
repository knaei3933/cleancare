"use server";

import { ctx } from "@/src/lib/server";
import { dataToRaw, formToRaw, type FormState } from "@/src/lib/form";
import { labelOf, loadOptions } from "@/src/lib/config";
import { candidateText } from "@/src/lib/display";
import { legacyOptional, type LegacyOptional } from "@/src/lib/validation";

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
  /** 고른 후보일 (한 줄에 하나, 예: "2026-12-05(토) 오전·오후"). 예전 신청은 [] */
  candidates: string[];
  /** 예전 신청을 고칠 때 비워 둬도 되는 칸 */
  legacy: LegacyOptional;
  approved: null | { deliveryDate: string; timeSlot: string };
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
    candidates: v.data.deliveryCandidates.map((c) => candidateText(c, opts.timeSlots)),
    legacy: legacyOptional(v.data),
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
