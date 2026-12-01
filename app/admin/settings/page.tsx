import { ctx, requireAdminOrRedirect } from "@/src/lib/server";
import { BANK_FIELD_HINT, BANK_FIELD_LABEL, DOMESTIC_FIELDS, OVERSEAS_FIELDS, bankLine, loadBank, overseasRemit, type BankField } from "@/src/lib/bank";
import { AdminShell } from "../AdminShell";
import { BankForm } from "./BankForm";

export const dynamic = "force-dynamic";

const field = (k: BankField) => ({ key: k, label: BANK_FIELD_LABEL[k], hint: BANK_FIELD_HINT[k], max: k === "bankAddress" || k === "holderAddress" ? 120 : 60 });

export default async function SettingsPage() {
  await requireAdminOrRedirect();
  const { db } = await ctx();
  const bank = await loadBank(db);
  const remit = overseasRemit(bank);
  return (
    <AdminShell current="settings">
      <h1>입금 계좌</h1>
      <p className="muted">
        고객에게는 입금 대기 중인 자기 신청의 화면(/my, 카카오톡 [내 신청])과 &lsquo;배송일 확정·입금 안내&rsquo;·&lsquo;해외 송금 안내&rsquo; 문구에만 보입니다. 비워 두면 &lsquo;계좌는 별도 안내&rsquo; 로 나갑니다.
      </p>
      <p>
        지금: <b>{bankLine(bank)}</b>
        <br />
        해외 송금: <b>{remit ? `${remit.bankNameEn} · ${remit.swift} · 계좌 번호 ${remit.accountNumber}` : "안내하지 않음"}</b>
      </p>
      <BankForm initial={bank} domestic={DOMESTIC_FIELDS.map(field)} overseas={OVERSEAS_FIELDS.map(field)} />
    </AdminShell>
  );
}
