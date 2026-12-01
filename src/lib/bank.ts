import type { Db } from "./db";
import { stripControl } from "./text";

/**
 * 입금 계좌 (오너 결정: 은행 이체만). 대표가 관리 화면 /admin/settings 에서 넣는다. 처음은 비어 있다.
 * 비밀은 아니지만, 고객에게는 입금 대기 중인 자기 신청의 화면(/my, 카카오의 '내 신청')에서만 보인다.
 * 비어 있으면 안내 문구에 "계좌는 별도 안내" 라고 쓴다.
 */
export type BankAccount = {
  bankName: string;
  branch: string;
  /** 普通 / 当座 등 (자유 글) */
  accountType: string;
  accountNumber: string;
  /** 명의 (가나) */
  holder: string;
};

export const EMPTY_BANK: BankAccount = { bankName: "", branch: "", accountType: "", accountNumber: "", holder: "" };
export const BANK_FIELDS = ["bankName", "branch", "accountType", "accountNumber", "holder"] as const;
export const BANK_FIELD_LABEL: Record<(typeof BANK_FIELDS)[number], string> = {
  bankName: "은행",
  branch: "지점",
  accountType: "종류 (普通·当座)",
  accountNumber: "계좌 번호",
  holder: "명의 (가나)",
};
const MAX = 60;

/** 계좌가 쓸 만큼 들어 있는가 (은행·번호·명의) */
export function bankReady(b: BankAccount): boolean {
  return b.bankName !== "" && b.accountNumber !== "" && b.holder !== "";
}

/** 고객·안내 문구에 쓰는 한 줄 */
export function bankLine(b: BankAccount): string {
  if (!bankReady(b)) return "계좌는 별도 안내";
  return [b.bankName, b.branch, b.accountType, b.accountNumber, b.holder].filter(Boolean).join(" ");
}

function clean(v: unknown): string {
  return typeof v === "string" ? stripControl(v).replace(/\s+/g, " ").trim() : "";
}

export function mergeBank(v: unknown): BankAccount {
  const out = { ...EMPTY_BANK };
  if (!v || typeof v !== "object") return out;
  for (const k of BANK_FIELDS) out[k] = clean((v as Record<string, unknown>)[k]).slice(0, MAX);
  return out;
}

export async function loadBank(db: Db): Promise<BankAccount> {
  const [row] = await db.query<{ value: unknown }>("select value from app_settings where key = 'bank'");
  return mergeBank(row?.value);
}

export function validateBank(input: Record<string, unknown>): { ok: true; value: BankAccount } | { ok: false; message: string } {
  const value = { ...EMPTY_BANK };
  for (const k of BANK_FIELDS) {
    const s = clean(input[k]);
    if (s.length > MAX) return { ok: false, message: `${BANK_FIELD_LABEL[k]}은(는) ${MAX}자 이내로 적어 주세요.` };
    value[k] = s;
  }
  if (value.accountNumber && !/^[0-9-]{1,20}$/.test(value.accountNumber)) return { ok: false, message: "계좌 번호는 숫자(와 -)로 적어 주세요." };
  const filled = BANK_FIELDS.filter((k) => value[k] !== "").length;
  if (filled > 0 && !bankReady(value)) return { ok: false, message: "은행·계좌 번호·명의는 함께 적어 주세요 (모두 비우면 '계좌는 별도 안내')." };
  return { ok: true, value };
}

export async function saveBank(db: Db, input: Record<string, unknown>, now: Date): Promise<{ ok: true } | { ok: false; message: string }> {
  const v = validateBank(input);
  if (!v.ok) return v;
  await db.query(
    "insert into app_settings (key, value, updated_at) values ('bank', $1, $2) on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at",
    [JSON.stringify(v.value), now],
  );
  return { ok: true };
}
