"use server";

import { revalidatePath } from "next/cache";
import { ctx, requireAdminOrRedirect } from "@/src/lib/server";
import { loadOptions } from "@/src/lib/config";
import { loadPrices, parsePriceForm, savePrices } from "@/src/lib/estimate";
import { forgetAiPrices } from "@/src/lib/ai/prices";

export type PriceState = { seq: number; ok: boolean; message?: string };

export async function savePricesAction(prev: PriceState, fd: FormData): Promise<PriceState> {
  await requireAdminOrRedirect();
  const { db } = await ctx();
  // REVIEW2-term-pricing M1: 폼에 칸이 없는 기간(2년)의 저장된 값은 그대로 남긴다
  const r = parsePriceForm((k) => fd.get(k), loadOptions(), await loadPrices(db));
  if (!r.ok) return { seq: prev.seq + 1, ok: false, message: r.message };
  await savePrices(db, r.value);
  forgetAiPrices(); // REVIEW-ai-items M1: 카카오 AI 도 다음 질문부터 새 값
  revalidatePath("/admin/prices");
  return { seq: prev.seq + 1, ok: true, message: "저장했습니다. 다음에 만드는 견적 초안부터 이 값을 씁니다 (이미 보낸 견적은 그대로)." };
}
