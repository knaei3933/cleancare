import { createHash } from "node:crypto";
import type { Db } from "./db";
import { stripControl } from "./text";

/**
 * 배송일을 확정할 때 고객이 동의하는 취소·변경 조건 (feat/confirm-flow).
 * 대표가 /admin/settings 에서 수수료와 문구를 고친다 (app_settings key = 'confirm_terms').
 *
 * 판(version) = "terms-v<틀 번호>-<문구 전체의 SHA-256 앞 12자>" (동의 문구 consent.ts 와 같은 만듦새).
 * 수수료나 한 글자라도 바뀌면 판이 바뀌고, 고객이 본 판과 다르면 확정을 받지 않는다 (다시 읽고 동의).
 * 고객이 확정하면 그때의 판·문구·수수료를 신청에 그대로 남긴다 (나중에 설정을 바꿔도 그 고객의 조건은 그대로).
 *
 * 처음 값: 대표 결정(확정 후 고객 사정 취소 20,000엔) + 응대 가이드(서비스_가격_CS가이드.md 6장·7장)에서 뽑은 짧은 조건.
 */
const TEMPLATE = 1;

export type TermsSettings = { cancelFeeYen: number; lines: string[] };
export type ConfirmTerms = TermsSettings & { version: string; title: string; items: string[] };

export const DEFAULT_TERMS: TermsSettings = {
  cancelFeeYen: 20_000,
  lines: [
    "이 화면에서 확정하기 전에는 수수료 없이 취소할 수 있습니다.",
    "확정 후의 취소는 [취소 요청] 뒤 대표가 확인해야 끝납니다. 요청만으로 일정이 지워지지 않습니다.",
    "확정 후 날짜·내용을 바꾸려면 다시 확인이 필요합니다. 새 날짜를 확정하기 전까지는 지금 확정한 일정이 그대로입니다.",
    "입금 후에 취소하시면 입금액에서 취소 수수료를 뺀 금액을 돌려 드립니다.",
    "렌탈 가전의 오래되어 생긴 고장은 회수일까지 수리·교환해 드립니다. 잘못 쓰거나 용량을 넘겨 쓰거나 훼손된 경우는 확인 뒤 따로 안내합니다.",
  ],
};

export const TERMS_LIMITS = { lines: 10, lineChars: 200, feeMax: 1_000_000 } as const;

const yenText = (n: number) => `${n.toLocaleString("ja-JP")}엔`;

/** 수수료 줄 (첫 줄, 금액은 설정에서) */
export function cancelFeeLine(fee: number): string {
  return fee > 0 ? `확정 후 고객 사정으로 취소: 취소 수수료 ${yenText(fee)}` : "확정 후 고객 사정으로 취소: 취소 수수료 없음";
}

export function buildTerms(s: TermsSettings): ConfirmTerms {
  const title = "취소·변경 조건";
  const items = [cancelFeeLine(s.cancelFeeYen), ...s.lines];
  const h = createHash("sha256").update(JSON.stringify({ title, items })).digest("hex").slice(0, 12);
  return { ...s, title, items, version: `terms-v${TEMPLATE}-${h}` };
}

const cleanLine = (v: unknown) => (typeof v === "string" ? stripControl(v).replace(/\s+/g, " ").trim() : "");

/** 저장된 값을 읽는다 (모양이 이상하면 처음 값) */
export function mergeTerms(v: unknown): TermsSettings {
  if (!v || typeof v !== "object") return DEFAULT_TERMS;
  const o = v as { cancelFeeYen?: unknown; lines?: unknown };
  const fee = typeof o.cancelFeeYen === "number" && Number.isInteger(o.cancelFeeYen) && o.cancelFeeYen >= 0 && o.cancelFeeYen <= TERMS_LIMITS.feeMax ? o.cancelFeeYen : DEFAULT_TERMS.cancelFeeYen;
  const lines = Array.isArray(o.lines) ? o.lines.map(cleanLine).filter(Boolean).slice(0, TERMS_LIMITS.lines).map((l) => l.slice(0, TERMS_LIMITS.lineChars)) : DEFAULT_TERMS.lines;
  return { cancelFeeYen: fee, lines };
}

export async function loadTerms(db: Db): Promise<ConfirmTerms> {
  const [row] = await db.query<{ value: unknown }>("select value from app_settings where key = 'confirm_terms'");
  return buildTerms(row ? mergeTerms(row.value) : DEFAULT_TERMS);
}

/** 관리 화면의 입력 (수수료는 글, 문구는 한 줄에 하나) */
export function validateTerms(input: { cancelFeeYen: unknown; lines: unknown }): { ok: true; value: TermsSettings } | { ok: false; message: string } {
  const feeText = String(input.cancelFeeYen ?? "").replace(/[,\s엔円]/g, "");
  if (!/^\d{1,7}$/.test(feeText) || Number(feeText) > TERMS_LIMITS.feeMax) return { ok: false, message: `취소 수수료는 0~${TERMS_LIMITS.feeMax.toLocaleString("ja-JP")} 의 정수(엔)로 적어 주세요.` };
  const raw = typeof input.lines === "string" ? input.lines.split(/\r?\n/) : [];
  const lines = raw.map(cleanLine).filter(Boolean);
  if (lines.length > TERMS_LIMITS.lines) return { ok: false, message: `조건은 ${TERMS_LIMITS.lines}줄까지 적을 수 있습니다.` };
  const long = lines.find((l) => l.length > TERMS_LIMITS.lineChars);
  if (long) return { ok: false, message: `한 줄은 ${TERMS_LIMITS.lineChars}자 이내로 적어 주세요.` };
  return { ok: true, value: { cancelFeeYen: Number(feeText), lines } };
}

export async function saveTerms(db: Db, input: { cancelFeeYen: unknown; lines: unknown }, now: Date): Promise<{ ok: true; terms: ConfirmTerms } | { ok: false; message: string }> {
  const v = validateTerms(input);
  if (!v.ok) return v;
  await db.query(
    "insert into app_settings (key, value, updated_at) values ('confirm_terms', $1, $2) on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at",
    [JSON.stringify(v.value), now],
  );
  return { ok: true, terms: buildTerms(v.value) };
}
