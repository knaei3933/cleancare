import type { Db } from "./db";
import { stripControl } from "./text";

/**
 * 입금 계좌 (오너 결정: 은행 이체만). 대표가 관리 화면 /admin/settings 에서 넣는다. 처음은 비어 있다.
 * 비밀은 아니지만, 고객에게는 입금 대기 중인 자기 신청의 화면(/my, 카카오의 '내 신청')에서만 보인다.
 * 비어 있으면 안내 문구에 "계좌는 별도 안내" 라고 쓴다.
 *
 * 해외 송금 (고객이 한국의 은행에서 일본 계좌로 보낼 때): 영문 은행 이름·SWIFT·지점 번호가 있으면 '해외 송금 시' 안내를 따로 낸다.
 * 해외에서 받을 때의 계좌 번호는 "지점 번호 3자리 + 계좌 번호 7자리" (지점 이름은 필요 없다. 은행의 해외 송금 받기 안내).
 * 은행 주소·받는 사람 영문 이름·주소·전화는 비어 있으면 안내에 내지 않는다.
 */
export type BankAccount = {
  bankName: string;
  branch: string;
  /** 普通 / 当座 등 (자유 글) */
  accountType: string;
  accountNumber: string;
  /** 명의 (가나) */
  holder: string;
  /** ── 해외 송금 ── 은행의 영문 이름 (예: XXX BANK, LTD.) */
  bankNameEn: string;
  /** SWIFT(BIC) 8 또는 11자리 */
  swift: string;
  /** 은행의 영문 주소 */
  bankAddress: string;
  /** 지점 번호 (3자리). 해외 송금의 계좌 번호 앞에 붙는다 */
  branchCode: string;
  /** 받는 사람의 영문 이름 (통장 명의와 같게) */
  holderEn: string;
  /** 받는 사람의 영문 주소 */
  holderAddress: string;
  /** 받는 사람의 전화 (+81 …) */
  holderPhone: string;
};

export const EMPTY_BANK: BankAccount = {
  bankName: "",
  branch: "",
  accountType: "",
  accountNumber: "",
  holder: "",
  bankNameEn: "",
  swift: "",
  bankAddress: "",
  branchCode: "",
  holderEn: "",
  holderAddress: "",
  holderPhone: "",
};
/** 일본 안 이체에 쓰는 칸 */
export const DOMESTIC_FIELDS = ["bankName", "branch", "accountType", "accountNumber", "holder"] as const;
/** 해외 송금에만 쓰는 칸 */
export const OVERSEAS_FIELDS = ["bankNameEn", "swift", "bankAddress", "branchCode", "holderEn", "holderAddress", "holderPhone"] as const;
export const BANK_FIELDS = [...DOMESTIC_FIELDS, ...OVERSEAS_FIELDS] as const;
export type BankField = (typeof BANK_FIELDS)[number];
export const BANK_FIELD_LABEL: Record<BankField, string> = {
  bankName: "은행",
  branch: "지점",
  accountType: "종류 (普通·当座)",
  accountNumber: "계좌 번호",
  holder: "명의 (가나)",
  bankNameEn: "은행 영문 이름",
  swift: "SWIFT (BIC)",
  bankAddress: "은행 주소 (영문)",
  branchCode: "지점 번호 (3자리)",
  holderEn: "받는 사람 영문 이름",
  holderAddress: "받는 사람 주소 (영문)",
  holderPhone: "받는 사람 전화",
};
/** 관리 화면의 칸 아래 작은 설명 (예는 가짜 값) */
export const BANK_FIELD_HINT: Partial<Record<BankField, string>> = {
  bankNameEn: "예: SAMPLE BANK, LTD.",
  swift: "8자리 또는 11자리 영문·숫자. 예: SMPLJPJT",
  bankAddress: "예: 1-2-3 SAMPLE, CHIYODA-KU, TOKYO 100-0000, JAPAN",
  branchCode: "통장의 店番. 해외 송금의 계좌 번호는 '지점 번호 3자리 + 계좌 번호 7자리'로 나갑니다.",
  holderEn: "통장 명의와 같은 영문 (비우면 안내에 내지 않음)",
  holderAddress: "비우면 안내에 내지 않음",
  holderPhone: "예: +81-3-0000-0000 (비우면 안내에 내지 않음)",
};
const MAX = 60;
const MAX_ADDRESS = 120;
const maxOf = (k: BankField) => (k === "bankAddress" || k === "holderAddress" ? MAX_ADDRESS : MAX);

/** 해외 송금 안내의 '송금 목적' 예 */
export const REMIT_PURPOSE = "렌탈 이용료";

/** 계좌가 쓸 만큼 들어 있는가 (은행·번호·명의) */
export function bankReady(b: BankAccount): boolean {
  return b.bankName !== "" && b.accountNumber !== "" && b.holder !== "";
}

/** 고객·안내 문구에 쓰는 한 줄 (일본 안 이체) */
export function bankLine(b: BankAccount): string {
  if (!bankReady(b)) return "계좌는 별도 안내";
  return [b.bankName, b.branch, b.accountType, b.accountNumber, b.holder].filter(Boolean).join(" ");
}

/** 해외 송금 안내에 내는 값 (비어 있는 선택 칸은 null) */
export type OverseasRemit = {
  bankNameEn: string;
  swift: string;
  bankAddress: string | null;
  /** 지점 번호 + 계좌 번호 (10자리) */
  accountNumber: string;
  branchCode: string;
  localAccount: string;
  holderEn: string | null;
  holderAddress: string | null;
  holderPhone: string | null;
};

/** 해외 송금 안내를 낼 수 있으면 그 값. 은행 영문 이름·SWIFT·지점 번호·7자리 계좌 번호가 모두 있어야 한다 */
export function overseasRemit(b: BankAccount): OverseasRemit | null {
  if (!bankReady(b) || !b.bankNameEn || !b.swift || !b.branchCode) return null;
  const local = b.accountNumber.replace(/-/g, "");
  if (!/^\d{3}$/.test(b.branchCode) || !/^\d{7}$/.test(local)) return null;
  const opt = (s: string) => (s === "" ? null : s);
  return {
    bankNameEn: b.bankNameEn,
    swift: b.swift,
    bankAddress: opt(b.bankAddress),
    accountNumber: `${b.branchCode}${local}`,
    branchCode: b.branchCode,
    localAccount: local,
    holderEn: opt(b.holderEn),
    holderAddress: opt(b.holderAddress),
    holderPhone: opt(b.holderPhone),
  };
}

/** '해외 송금 시' 안내의 줄들 (복사 문구용). refNo 는 송금 메모에 넣는다 */
export function overseasLines(r: OverseasRemit, refNo: string): string[] {
  return [
    `· 은행 (영문): ${r.bankNameEn}`,
    `· SWIFT (BIC): ${r.swift}`,
    r.bankAddress ? `· 은행 주소: ${r.bankAddress}` : null,
    `· 계좌 번호: ${r.accountNumber}`,
    `  (지점 번호 ${r.branchCode} + 계좌 번호 ${r.localAccount}. 지점 이름은 안 적어도 돼요)`,
    r.holderEn ? `· 받는 사람: ${r.holderEn}` : null,
    r.holderAddress ? `· 받는 사람 주소: ${r.holderAddress}` : null,
    r.holderPhone ? `· 받는 사람 전화: ${r.holderPhone}` : null,
    `· 송금 목적: ${REMIT_PURPOSE}`,
    `· 송금 메모: ${refNo} 성함`,
  ].filter((x): x is string => x !== null);
}

/** 해외 송금의 주의 (짧게) */
export const OVERSEAS_NOTES = ["받는 사람 이름은 통장 명의와 똑같이 적어 주세요.", "송금 수수료는 고객님 부담입니다."] as const;

function clean(v: unknown): string {
  return typeof v === "string" ? stripControl(v).replace(/\s+/g, " ").trim() : "";
}

export function mergeBank(v: unknown): BankAccount {
  const out = { ...EMPTY_BANK };
  if (!v || typeof v !== "object") return out;
  for (const k of BANK_FIELDS) out[k] = clean((v as Record<string, unknown>)[k]).slice(0, maxOf(k));
  return out;
}

export async function loadBank(db: Db): Promise<BankAccount> {
  const [row] = await db.query<{ value: unknown }>("select value from app_settings where key = 'bank'");
  return mergeBank(row?.value);
}

/** 영문 칸: 영문·숫자·공백과 . , - ' & ( ) / # 만 (한국 은행의 해외 송금 서식에 그대로 옮겨 적는 값) */
const LATIN = /^[A-Za-z0-9 .,\-'&()/#]+$/;

export function validateBank(input: Record<string, unknown>): { ok: true; value: BankAccount } | { ok: false; message: string } {
  const value = { ...EMPTY_BANK };
  for (const k of BANK_FIELDS) {
    const s = clean(input[k]);
    if (s.length > maxOf(k)) return { ok: false, message: `${BANK_FIELD_LABEL[k]}은(는) ${maxOf(k)}자 이내로 적어 주세요.` };
    value[k] = s;
  }
  if (value.accountNumber && !/^[0-9-]{1,20}$/.test(value.accountNumber)) return { ok: false, message: "계좌 번호는 숫자(와 -)로 적어 주세요." };
  const filled = DOMESTIC_FIELDS.filter((k) => value[k] !== "").length;
  if (filled > 0 && !bankReady(value)) return { ok: false, message: "은행·계좌 번호·명의는 함께 적어 주세요 (모두 비우면 '계좌는 별도 안내')." };

  // 해외 송금
  value.swift = value.swift.toUpperCase();
  for (const k of ["bankNameEn", "bankAddress", "holderEn", "holderAddress"] as const) {
    if (value[k] && !LATIN.test(value[k])) return { ok: false, message: `${BANK_FIELD_LABEL[k]}은(는) 영문·숫자로 적어 주세요.` };
  }
  if (value.swift && !/^[A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(value.swift)) return { ok: false, message: "SWIFT (BIC)는 영문·숫자 8자리 또는 11자리로 적어 주세요." };
  if (value.branchCode && !/^\d{3}$/.test(value.branchCode)) return { ok: false, message: "지점 번호는 숫자 3자리로 적어 주세요." };
  if (value.holderPhone && !/^\+?[0-9][0-9 ()-]{5,24}$/.test(value.holderPhone)) return { ok: false, message: "받는 사람 전화는 숫자(와 + - 괄호)로 적어 주세요." };
  const anyOverseas = OVERSEAS_FIELDS.some((k) => value[k] !== "");
  if (anyOverseas) {
    if (!bankReady(value)) return { ok: false, message: "해외 송금 칸을 쓰려면 위의 은행·계좌 번호·명의를 먼저 적어 주세요." };
    if (!value.bankNameEn || !value.swift || !value.branchCode) return { ok: false, message: "해외 송금은 은행 영문 이름·SWIFT·지점 번호를 함께 적어 주세요 (모두 비우면 해외 송금 안내를 내지 않습니다)." };
    if (!/^\d{7}$/.test(value.accountNumber.replace(/-/g, ""))) return { ok: false, message: "해외 송금 안내의 계좌 번호는 '지점 번호 3자리 + 계좌 번호 7자리'입니다. 계좌 번호를 7자리로 적어 주세요." };
  }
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
