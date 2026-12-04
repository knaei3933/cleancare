"use server";

import { linkKeyFromEnv } from "@/src/lib/kakao-link";
import { clientSource, ctx } from "@/src/lib/server";
import { formToRaw, type FormState } from "@/src/lib/form";
import { normalizePostalCode } from "@/src/lib/validation";
import { rememberCustomerToken } from "@/src/lib/my-device";

export async function submitApplication(prev: FormState, fd: FormData): Promise<FormState> {
  const { svc } = await ctx();
  const raw = formToRaw(fd);
  // 봇이 낸 서명 토큰(/apply#e=…)과 예비의 옛 코드(/apply#k=…). 화면이 # 뒤에서 읽어 숨은 칸으로 보낸다
  const k = fd.get("$kakao");
  const e = fd.get("$kakaoEntry");
  const linkKey = linkKeyFromEnv(process.env).key ?? undefined;
  const res = await svc.submit(raw, {
    source: await clientSource(),
    kakaoApplyCode: typeof k === "string" && k.length <= 64 ? k : undefined,
    kakaoEntryToken: typeof e === "string" && e.length <= 200 ? e : undefined,
    kakaoLinkKey: linkKey,
  });
  if (!res.ok) return { seq: prev.seq + 1, ok: false, message: res.message, errors: res.errors, values: raw };
  // 봇 버튼(/apply#e=)으로 온 손님의 폰: 채널 메뉴의 /my 로 와도 이 신청이 보이게 기억한다 (실패해도 신청은 그대로)
  if (res.kakaoLinked || (typeof e === "string" && e !== "")) await rememberCustomerToken(res.token).catch(() => {});
  return { seq: prev.seq + 1, ok: true, token: res.token, refNo: res.refNo, kakaoLinked: res.kakaoLinked };
}

export type PostalLookupResult =
  | { ok: true; addresses: { prefecture: string; city: string; town: string }[] }
  | { ok: false; reason: "INVALID" | "NOT_FOUND" | "UNAVAILABLE" | "RATE_LIMITED" };

/**
 * 우편번호로 주소 찾기 (/apply 와 /my 의 신청서가 쓴다). 받는 값은 우편번호 하나뿐이고, 밖에는 숫자 7자리만 보낸다.
 * 실패해도 고객은 주소를 직접 적을 수 있다.
 */
export async function lookupPostalCode(code: unknown): Promise<PostalLookupResult> {
  if (typeof code !== "string" || code.length > 20) return { ok: false, reason: "INVALID" };
  const norm = normalizePostalCode(code);
  if (!norm) return { ok: false, reason: "INVALID" };
  const { postal } = await ctx();
  if (!postal.limit.allow(await clientSource())) return { ok: false, reason: "RATE_LIMITED" };
  try {
    const r = await postal.lookup.lookup(norm);
    return r.ok ? { ok: true, addresses: r.addresses } : { ok: false, reason: r.reason };
  } catch {
    return { ok: false, reason: "UNAVAILABLE" };
  }
}
