import { CANDIDATE_FIELD, encodeCandidates, type ApplicationData, type FieldErrors, type RawForm } from "./validation";
import { ADDON_FIELD, addonQtyField } from "./addons";

const MULTI = new Set(["basicAppliances", "desiredAppliances", CANDIDATE_FIELD, ADDON_FIELD]);

/** FormData → RawForm (체크박스는 배열, 나머지는 문자열). 파일 등은 버린다. */
export function formToRaw(fd: FormData): RawForm {
  const out: RawForm = {};
  for (const [k, v] of fd.entries()) {
    if (typeof v !== "string" || k.startsWith("$")) continue;
    if (MULTI.has(k)) out[k] = [...((out[k] as string[] | undefined) ?? []), v];
    else out[k] = v;
  }
  for (const k of MULTI) out[k] ??= [];
  return out;
}

/** 저장된 값 → 폼 기본값 */
export function dataToRaw(d: ApplicationData): RawForm {
  const yn = (b: boolean) => (b ? "yes" : "no");
  const { addons: _addons, ...rest } = d;
  return {
    ...rest,
    residentsCount: String(d.residentsCount),
    elevator: yn(d.elevator),
    bicycle: yn(d.bicycle),
    wantsDiscount: yn(d.wantsDiscount),
    wantsUpgrade: yn(d.wantsUpgrade),
    deliveryCandidates: encodeCandidates(d.deliveryCandidates),
    [ADDON_FIELD]: d.addons.map((a) => a.id),
    ...Object.fromEntries(d.addons.map((a) => [addonQtyField(a.id), String(a.qty)])),
    // 동의 체크는 고칠 때마다 다시 받는다 (문구가 바뀌었을 수 있으므로 미리 체크해 두지 않는다)
    privacyConsent: "",
    calendarConsent: "",
  };
}

export type FormState = {
  seq: number;
  ok: boolean;
  message?: string;
  errors?: FieldErrors;
  values?: RawForm;
  /** 새 신청일 때만: 비밀 링크용 토큰 (화면에 한 번 보여 준다) */
  token?: string;
  /** 새 신청일 때만: 신청 번호 (CC…)와 카카오톡에 이어졌는가 (카카오의 '신청하기' 링크로 낸 때) */
  refNo?: string;
  kakaoLinked?: boolean;
  version?: number;
};
