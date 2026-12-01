"use client";

import { useActionState, useEffect, useState } from "react";
import { saveEstimateAction } from "../actions";
import { baseLabel, LINES_MAX, TIER_LABEL, TIERS, totalsOf, yen, type EstimateLine, type Tier } from "@/src/lib/estimate";

type Row = { label: string; amount: string; check: boolean };
export type EstimatePanelProps = {
  id: string;
  /** 지금 보낸 견적 (없으면 null) */
  current: null | {
    version: number;
    tier: Tier;
    lines: EstimateLine[];
    taxRate: number;
    subtotal: number;
    tax: number;
    total: number;
    stage: "draft" | "awaiting" | "agreed";
    issuedAt: string;
    agreedAt: string | null;
  };
  /** 가격 설정과 고객이 고른 항목으로 만든 초안 */
  draft: { tier: Tier; lines: EstimateLine[]; taxRate: number };
  /** 고객이 고른 렌탈 기간의 기본 요금 (null = 가격표에 없음) */
  basePrices: Record<Tier, number | null>;
  /** 고객이 고른 렌탈 기간 (예: "2년"). 예전 신청은 "" */
  term: string;
  /** 초안·기본 요금 줄에 쓰는 기간 (예전 신청은 1년) */
  draftTerm: string;
  /** 승인 대기이고 취소 요청이 없을 때만 고칠 수 있다 */
  canEdit: boolean;
  inquiries: { at: string; estimateVersion: number | null; message: string }[];
  /** 견적 없이도 승인할 수 있는 예전 신청 (견적은 내도 되고 안 내도 된다) */
  optional?: boolean;
};

const toRows = (lines: EstimateLine[]): Row[] => lines.map((l) => ({ label: l.label, amount: String(l.amount), check: !!l.check }));
const amountOf = (s: string) => (/^\d{1,8}$/.test(s.replace(/[,\s]/g, "")) ? Number(s.replace(/[,\s]/g, "")) : NaN);

export function EstimatePanel(p: EstimatePanelProps) {
  const [state, action, pending] = useActionState(saveEstimateAction, { seq: 0, ok: false });
  const [editing, setEditing] = useState(!p.current && p.canEdit && !p.optional);
  // 고칠 때는 보낸 견적에서 시작 (처음이면 가격표의 초안)
  const start = p.current ?? p.draft;
  const [tier, setTier] = useState<Tier>(start.tier);
  const [rows, setRows] = useState<Row[]>(() => toRows(start.lines));
  // 보낼 때의 소비세는 지금의 가격 설정 (서버도 같은 값으로 다시 계산한다)
  const taxRate = p.draft.taxRate;
  // 보낸 견적이 바뀌면(보냄·고객 변경) 고치던 줄을 새 내용으로 되돌리고 보기 화면으로
  const curKey = p.current ? `${p.current.version}-${p.current.stage}` : "none";
  useEffect(() => {
    const src = p.current ?? p.draft;
    setTier(src.tier);
    setRows(toRows(src.lines));
    if (p.current) setEditing(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [curKey]);
  const parsed = rows.map((r) => amountOf(r.amount));
  const bad = parsed.some((n) => Number.isNaN(n)) || rows.some((r) => !r.label.trim());
  const totals = totalsOf(parsed.map((n) => ({ label: "", amount: Number.isNaN(n) ? 0 : n })), taxRate);
  const checks = rows.filter((r) => r.check).length;

  const set = (i: number, patch: Partial<Row>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const changeTier = (t: Tier) => {
    // 첫 줄이 기본 요금 줄이면 이름·금액을 새 종류로 바꾼다 (대표가 이미 손댄 줄은 그대로). 가격표에 없는 값이면 0 + 확인 필요
    setRows((rs) =>
      rs.map((r, j) =>
        j === 0 && r.label === baseLabel(tier, p.draftTerm) && amountOf(r.amount) === (p.basePrices[tier] ?? 0)
          ? { label: baseLabel(t, p.draftTerm), amount: String(p.basePrices[t] ?? 0), check: p.basePrices[t] === null }
          : r,
      ),
    );
    setTier(t);
  };

  return (
    <section className="sheet estimate-panel" aria-labelledby="estimate-title">
      <h2 id="estimate-title">견적</h2>
      <p className="estimate-term">
        렌탈 기간 <strong>{p.term || "기록 없음"}</strong>
        {!p.term && <span className="muted"> (예전 신청. 초안은 {p.draftTerm} 요금이라 고객에게 기간을 확인해 주세요)</span>}
      </p>
      {state.message && (
        <p className={`banner ${state.ok ? "banner-ok" : "banner-error"}`} role={state.ok ? "status" : "alert"}>
          {state.message}
        </p>
      )}
      {p.current && !editing && (
        <>
          <p className={`estimate-stage stage-${p.current.stage}`}>
            {p.current.stage === "agreed"
              ? `고객이 v${p.current.version} 에 동의함 (${p.current.agreedAt}). 승인할 수 있습니다.`
              : p.current.stage === "awaiting"
                ? `v${p.current.version} 을 보냄 (${p.current.issuedAt}). 고객의 동의를 기다립니다.`
                : `고객이 신청 내용을 바꿨습니다. 견적 v${p.current.version} 을 확인하고 다시 보내 주세요.`}
          </p>
          <EstimateTable lines={p.current.lines} subtotal={p.current.subtotal} tax={p.current.tax} total={p.current.total} taxRate={p.current.taxRate} />
          {p.canEdit && (
            <button type="button" onClick={() => setEditing(true)}>
              {p.current.stage === "draft" ? "견적 다시 보내기" : "견적 고치기 (고객의 동의를 다시 받습니다)"}
            </button>
          )}
        </>
      )}
      {!p.current && !p.canEdit && <p className="muted">견적이 없습니다.</p>}
      {!p.current && p.canEdit && p.optional && !editing && (
        <>
          <p className="muted">견적 기능 전의 신청이라 견적 없이도 승인할 수 있습니다. 견적을 보내면 고객의 동의를 받은 뒤 승인합니다.</p>
          <button type="button" onClick={() => setEditing(true)}>
            견적 만들기
          </button>
        </>
      )}
      {editing && (
        <form action={action} className="form estimate-form">
          <input type="hidden" name="id" value={p.id} />
          <input type="hidden" name="expectedVersion" value={p.current?.version ?? 0} />
          <input type="hidden" name="lines" value={JSON.stringify(rows.map((r, i) => ({ label: r.label, amount: Number.isNaN(parsed[i]) ? r.amount : parsed[i], ...(r.check ? { check: true } : {}) })))} />
          <p className="note">가격표의 값으로 채웠습니다. 금액은 세금 별도·엔·정수. &lsquo;확인 필요&rsquo; 줄은 금액을 확인한 뒤 표시를 꺼야 보낼 수 있습니다.</p>
          <div className="field">
            <label htmlFor="estimate-tier">기본 요금</label>
            <select id="estimate-tier" name="tier" value={tier} onChange={(e) => changeTier(e.target.value as Tier)}>
              {TIERS.map((t) => (
                <option key={t} value={t}>
                  {TIER_LABEL[t]} ({p.basePrices[t] === null ? `${p.draftTerm} 가격표에 없음` : `${p.draftTerm} ${yen(p.basePrices[t])}`})
                </option>
              ))}
            </select>
          </div>
          <ol className="estimate-rows">
            {rows.map((r, i) => (
              <li key={i} className={r.check ? "needs-check" : undefined}>
                <input aria-label={`${i + 1}번째 줄 이름`} value={r.label} maxLength={100} onChange={(e) => set(i, { label: e.target.value })} />
                <input
                  aria-label={`${i + 1}번째 줄 금액 (엔)`}
                  inputMode="numeric"
                  className="amount"
                  value={r.amount}
                  aria-invalid={Number.isNaN(parsed[i])}
                  onChange={(e) => set(i, { amount: e.target.value })}
                />
                <button type="button" className="danger-quiet" aria-label={`${i + 1}번째 줄 지우기`} onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}>
                  지우기
                </button>
                {r.check && (
                  <label className="check-flag">
                    <input type="checkbox" checked onChange={() => set(i, { check: false })} />
                    <span>확인 필요 (금액을 확인했으면 끄기)</span>
                  </label>
                )}
              </li>
            ))}
          </ol>
          {rows.length < LINES_MAX && (
            <button type="button" onClick={() => setRows((rs) => [...rs, { label: "", amount: "0", check: false }])}>
              줄 더하기
            </button>
          )}
          <dl className="estimate-sum">
            <dt>소계 (세금 별도)</dt>
            <dd>{yen(totals.subtotal)}</dd>
            <dt>소비세 {taxRate}%</dt>
            <dd>{yen(totals.tax)}</dd>
            <dt>합계 (세금 포함)</dt>
            <dd className="grand">{yen(totals.total)}</dd>
          </dl>
          {bad && <p className="error">줄 이름을 적고, 금액은 0 이상의 정수로 적어 주세요.</p>}
          {checks > 0 && <p className="error">확인 필요 표시가 {checks}줄 남아 있습니다.</p>}
          <div className="actions">
            <button type="submit" className="primary" disabled={pending || bad || checks > 0 || rows.length === 0}>
              {p.current ? "고친 견적 보내기" : "견적 보내기"}
            </button>
            {p.current && (
              <button type="button" onClick={() => setEditing(false)}>
                그만두기
              </button>
            )}
          </div>
        </form>
      )}
      {p.inquiries.length > 0 && (
        <div className="estimate-inquiries">
          <h3>고객의 견적 문의</h3>
          <ul>
            {p.inquiries.map((q, i) => (
              <li key={i}>
                <span className="muted">
                  {q.at}
                  {q.estimateVersion ? ` · v${q.estimateVersion}` : ""}
                </span>
                <p className="pre">{q.message}</p>
              </li>
            ))}
          </ul>
          <p className="muted">답은 카카오톡으로 보내 주세요.</p>
        </div>
      )}
    </section>
  );
}

export function EstimateTable({ lines, subtotal, tax, total, taxRate }: { lines: EstimateLine[]; subtotal: number; tax: number; total: number; taxRate: number }) {
  return (
    <table className="estimate-table">
      <tbody>
        {lines.map((l, i) => (
          <tr key={i}>
            <th scope="row">{l.label}</th>
            <td>{yen(l.amount)}</td>
          </tr>
        ))}
      </tbody>
      <tfoot>
        <tr>
          <th scope="row">소계 (세금 별도)</th>
          <td>{yen(subtotal)}</td>
        </tr>
        <tr>
          <th scope="row">소비세 {taxRate}%</th>
          <td>{yen(tax)}</td>
        </tr>
        <tr className="grand">
          <th scope="row">합계 (세금 포함)</th>
          <td>{yen(total)}</td>
        </tr>
      </tfoot>
    </table>
  );
}
