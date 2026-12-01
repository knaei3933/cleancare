import { ctx, requireAdminOrRedirect } from "@/src/lib/server";
import { BANK_FIELDS, BANK_FIELD_LABEL, bankLine, loadBank } from "@/src/lib/bank";
import { AdminShell } from "../AdminShell";
import { BankForm } from "./BankForm";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  await requireAdminOrRedirect();
  const { db } = await ctx();
  const bank = await loadBank(db);
  return (
    <AdminShell current="settings">
      <h1>입금 계좌</h1>
      <p className="muted">
        고객에게는 입금 대기 중인 자기 신청의 화면(/my, 카카오톡 [내 신청])과 &lsquo;배송일 확정·입금 안내&rsquo; 문구에만 보입니다. 비워 두면 &lsquo;계좌는 별도 안내&rsquo; 로 나갑니다.
      </p>
      <p>
        지금: <b>{bankLine(bank)}</b>
      </p>
      <BankForm initial={bank} fields={BANK_FIELDS.map((k) => ({ key: k, label: BANK_FIELD_LABEL[k] }))} />
    </AdminShell>
  );
}
