import { ctx, requireAdminOrRedirect } from "@/src/lib/server";
import { BANK_FIELD_HINT, BANK_FIELD_LABEL, DOMESTIC_FIELDS, OVERSEAS_FIELDS, bankLine, loadBank, overseasRemit, type BankField } from "@/src/lib/bank";
import { AdminShell } from "../AdminShell";
import { BankForm } from "./BankForm";
import { TermsForm } from "./TermsForm";
import { loadTerms, TERMS_LIMITS } from "@/src/lib/confirm-terms";

export const dynamic = "force-dynamic";

const field = (k: BankField) => ({ key: k, label: BANK_FIELD_LABEL[k], hint: BANK_FIELD_HINT[k], max: k === "bankAddress" || k === "holderAddress" ? 120 : 60 });

export default async function SettingsPage() {
  await requireAdminOrRedirect();
  const { db } = await ctx();
  const bank = await loadBank(db);
  const remit = overseasRemit(bank);
  const terms = await loadTerms(db);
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

      <h1 id="terms">배송일 확정 때의 취소·변경 조건</h1>
      <p className="muted">
        고객이 내 신청 화면에서 배송일을 확정할 때 이 조건을 읽고 체크해야 [이 일정으로 확정합니다] 를 누를 수 있습니다. 확정한 고객에게는 그때의 조건(판·문구·시각)이 남습니다.
      </p>
      <div className="terms-preview">
        <p>
          지금 고객에게 보이는 조건 <span className="muted">(판 {terms.version})</span>
        </p>
        <ul>
          {terms.items.map((t) => (
            <li key={t}>{t}</li>
          ))}
        </ul>
      </div>
      <TermsForm fee={terms.cancelFeeYen} taxExcluded={terms.feeTaxExcluded} lines={terms.lines} maxLines={TERMS_LIMITS.lines} maxChars={TERMS_LIMITS.lineChars} />
    </AdminShell>
  );
}
