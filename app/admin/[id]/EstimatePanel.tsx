"use client";

import { useActionState, useEffect, useState } from "react";
import { saveEstimateAction } from "../actions";
import {
  LEGACY_TERM,
  LINES_MAX,
  retargetRows,
  termOfLines,
  TIER_LABEL,
  TIERS,
  totalsOf,
  UPGRADE_WHAT,
  upgradeLabel,
  upgradeRow,
  yen,
  type EditRow,
  type EstimateLine,
  type TermChoice,
  type Tier,
  type UpgradeKey,
} from "@/src/lib/estimate";

type Row = EditRow;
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
  /**
   * 고를 수 있는 렌탈 기간과 그 요금 (null = 가격표에 없음).
   * 신청에 기간이 있으면 그 기간 하나, 예전 신청이면 설정의 모든 기간
   */
  terms: TermChoice[];
  /** 신청의 렌탈 기간 id. 예전 신청은 "" */
  appTermId: string;
  /** 고객이 고른 렌탈 기간 (예: "2년"). 예전 신청은 "" */
  term: string;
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
  // 견적의 기간: 신청의 기간. 예전 신청은 견적 줄의 이름에서 (없으면 1년)
  const initialTerm = () => p.appTermId || termOfLines(start.lines, p.terms, LEGACY_TERM);
  const [termId, setTermId] = useState<string>(initialTerm);
  const termOf = (id: string) => p.terms.find((t) => t.id === id) ?? p.terms[0];
  const cur = termOf(termId);
  // 보낼 때의 소비세는 지금의 가격 설정 (서버도 같은 값으로 다시 계산한다)
  const taxRate = p.draft.taxRate;
  // 보낸 견적이 바뀌면(보냄·고객 변경) 고치던 줄을 새 내용으로 되돌리고 보기 화면으로
  const curKey = p.current ? `${p.current.version}-${p.current.stage}` : "none";
  useEffect(() => {
    const src = p.current ?? p.draft;
    setTier(src.tier);
    setRows(toRows(src.lines));
    setTermId(p.appTermId || termOfLines(src.lines, p.terms, LEGACY_TERM));
    if (p.current) setEditing(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [curKey]);
  const parsed = rows.map((r) => amountOf(r.amount));
  const bad = parsed.some((n) => Number.isNaN(n)) || rows.some((r) => !r.label.trim());
  const totals = totalsOf(parsed.map((n) => ({ label: "", amount: Number.isNaN(n) ? 0 : n })), taxRate);
  const checks = rows.filter((r) => r.check).length;

  const set = (i: number, patch: Partial<Row>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  // 기본 요금 줄·용량 업 줄을 새 기간·종류로 (대표가 금액을 고친 줄은 금액을 두고 확인 필요). 가격표에 없는 값이면 0 + 확인 필요
  const changeTier = (t: Tier) => {
    setRows((rs) => retargetRows(rs, { term: cur, tier }, { term: cur, tier: t }));
    setTier(t);
  };
  const changeTerm = (id: string) => {
    const next = termOf(id);
    setRows((rs) => retargetRows(rs, { term: cur, tier }, { term: next, tier }));
    setTermId(next.id);
  };
  const hasUpgrade = (k: UpgradeKey) => rows.some((r) => r.label === upgradeLabel(UPGRADE_WHAT[k], cur.label));

  return (
    <section className="sheet estimate-panel" aria-labelledby="estimate-title">
      <h2 id="estimate-title">견적</h2>
      <p className="estimate-term">
        렌탈 기간 <strong>{p.term || "기록 없음"}</strong>
        {!p.term && <span className="muted"> (예전 신청. 고객에게 기간을 확인하고 견적에서 기간을 골라 주세요. 처음은 {termOf(LEGACY_TERM).label})</span>}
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
          <input type="hidden" name="term" value={cur.id} />
          <input type="hidden" name="lines" value={JSON.stringify(rows.map((r, i) => ({ label: r.label, amount: Number.isNaN(parsed[i]) ? r.amount : parsed[i], ...(r.check ? { check: true } : {}) })))} />
          <p className="note">가격표의 값으로 채웠습니다. 금액은 세금 별도·엔·정수. &lsquo;확인 필요&rsquo; 줄은 금액을 확인한 뒤 표시를 꺼야 보낼 수 있습니다.</p>
          {p.terms.length > 1 ? (
            <div className="field">
              <label htmlFor="estimate-term">렌탈 기간</label>
              <select id="estimate-term" value={cur.id} onChange={(e) => changeTerm(e.target.value)}>
                {p.terms.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label}
                  </option>
                ))}
              </select>
              <p className="hint">예전 신청이라 기간 기록이 없습니다. 고객에게 확인한 기간을 고르면 아래 기본 요금·용량 업 줄이 그 기간의 요금으로 바뀝니다.</p>
            </div>
          ) : (
            <p className="estimate-term-fixed">
              렌탈 기간 <strong>{cur.label}</strong> <span className="muted">(고객이 고른 기간. 바꾸려면 고객이 신청 내용을 바꿉니다)</span>
            </p>
          )}
          <div className="field">
            <label htmlFor="estimate-tier">기본 요금 ({cur.label})</label>
            <select id="estimate-tier" name="tier" value={tier} onChange={(e) => changeTier(e.target.value as Tier)}>
              {TIERS.map((t) => (
                <option key={t} value={t}>
                  {TIER_LABEL[t]} {cur.label} · {cur.prices.base[t] === null ? "가격표에 없음 (금액 직접 입력)" : yen(cur.prices.base[t])}
                </option>
              ))}
            </select>
            {cur.prices.base[tier] === null && <p className="hint">이 기간·종류는 가격표에 금액이 없습니다. 줄의 금액을 직접 넣거나 &lsquo;견적 가격&rsquo;에 넣어 두세요.</p>}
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
            <div className="estimate-add">
              <button type="button" onClick={() => setRows((rs) => [...rs, { label: "", amount: "0", check: false }])}>
                줄 더하기
              </button>
              {(Object.keys(UPGRADE_WHAT) as UpgradeKey[])
                .filter((k) => !hasUpgrade(k))
                .map((k) => (
                  <button key={k} type="button" onClick={() => setRows((rs) => [...rs, upgradeRow(k, cur)])}>
                    + 용량 업 {UPGRADE_WHAT[k].split(" ")[0]} ({cur.label}
                    {cur.prices[k] === null ? ", 금액 직접" : ` ${yen(cur.prices[k])}`})
                  </button>
                ))}
            </div>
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
