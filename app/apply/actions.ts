"use server";

import { clientSource, ctx } from "@/src/lib/server";
import { formToRaw, type FormState } from "@/src/lib/form";

export async function submitApplication(prev: FormState, fd: FormData): Promise<FormState> {
  const { svc } = await ctx();
  const raw = formToRaw(fd);
  const res = await svc.submit(raw, { source: await clientSource() });
  if (!res.ok) return { seq: prev.seq + 1, ok: false, message: res.message, errors: res.errors, values: raw };
  return { seq: prev.seq + 1, ok: true, token: res.token };
}
