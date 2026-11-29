"use server";

import { requireAdminOrRedirect } from "@/src/lib/server";
import { draftForAdmin, type DraftState } from "@/src/lib/ai/draft";
import { aiRuntime } from "@/src/lib/ai/runtime";

export type DraftView = { seq: number } & (DraftState | { ok: null });

/** 손님 글 → 답변 초안. 손님 글·초안은 DB 에도 로그에도 남기지 않는다 (돌려주기만 한다). */
export async function makeDraft(prev: DraftView, fd: FormData): Promise<DraftView> {
  const who = await requireAdminOrRedirect();
  const rt = aiRuntime();
  const r = await draftForAdmin(who.username, String(fd.get("message") ?? ""), { reply: rt.reply, limiter: rt.limiters.draft });
  return { seq: prev.seq + 1, ...r };
}
