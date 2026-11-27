"use server";

import { ctx } from "@/src/lib/server";
import { dataToRaw, formToRaw, type FormState } from "@/src/lib/form";
import { labelOf, loadOptions } from "@/src/lib/config";

export type MyView = {
  status: "pending" | "approved" | "cancelled" | "rejected";
  changeRequested: boolean;
  cancelRequested: boolean;
  rejectComment: string | null;
  version: number;
  values: ReturnType<typeof dataToRaw>;
  rangeStart: string;
  rangeEnd: string;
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
    // 거절 코멘트는 고객에게 보여 주기 위한 것 (대표 메모·할인 판단은 보이지 않음)
    rejectComment: v.status === "rejected" ? v.rejectComment : null,
    version: v.version,
    values: dataToRaw(v.data),
    rangeStart: v.data.rangeStart,
    rangeEnd: v.data.rangeEnd,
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
  return res.ok
    ? { ok: true, message: "취소를 요청했습니다. 대표가 확인하면 취소가 확정됩니다." }
    : { ok: false, message: res.message };
}
