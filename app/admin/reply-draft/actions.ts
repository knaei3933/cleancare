"use server";

import { ctx, requireAdminOrRedirect } from "@/src/lib/server";
import { aiPrices } from "@/src/lib/ai/prices";
import { draftForAdmin, type DraftState } from "@/src/lib/ai/draft";
import { aiRuntime } from "@/src/lib/ai/runtime";

export type DraftView = { seq: number } & (DraftState | { ok: null });

/** 손님 글 → 답변 초안. 손님 글·초안은 DB 에도 로그에도 남기지 않는다 (돌려주기만 한다). */
export async function makeDraft(prev: DraftView, fd: FormData): Promise<DraftView> {
  const who = await requireAdminOrRedirect();
  const rt = aiRuntime(process.env, process.cwd(), await aiPrices(async () => (await ctx()).db)); // REVIEW-ai-items M1: 견적과 같은 값
  const r = await draftForAdmin(who.username, String(fd.get("message") ?? ""), { reply: rt.reply, limiter: rt.limiters.draft });
  return { seq: prev.seq + 1, ...r };
}
