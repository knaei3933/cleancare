"use client";

import { useCallback, useEffect, useState } from "react";
import type { IntakeOptions } from "@/src/lib/config";
import type { ConsentDocs } from "@/src/lib/consent";
import { ApplicationForm, ConsentDocDetails } from "../components/ApplicationForm";
import { CANCEL_FEE_NOTICE } from "@/src/lib/cancel-fee";
import {
  agreeByViewLink,
  agreeMine,
  cancelMine,
  inquireMine,
  issueKakaoLinkCode,
  loadByViewLink,
  loadMine,
  unlinkKakaoMine,
  updateMine,
  withdrawCancelMine,
  type MyView,
} from "./actions";
import { yen } from "@/src/lib/estimate";
import { OVERSEAS_NOTES, REMIT_PURPOSE, type OverseasRemit } from "@/src/lib/bank";

/** #t=<원래 링크> 또는 #v=<보기 링크 (카카오·안내 문구)> */
function keyFromHash(): { kind: "t" | "v"; value: string } {
  const h = window.location.hash;
  const t = /(?:^|[#&])t=([A-Za-z0-9_-]+)/.exec(h);
  if (t) return { kind: "t", value: t[1] };
  const v = /(?:^|[#&])v=([A-Za-z0-9_.-]+)/.exec(h);
  return v ? { kind: "v", value: v[1] } : { kind: "t", value: "" };
}

export function MyClient({ options, consent, earliest, agencies }: { options: IntakeOptions; consent: ConsentDocs; earliest: string; agencies: string[] }) {
  const [token, setToken] = useState("");
  const [viewLink, setViewLink] = useState("");
  const [expired, setExpired] = useState(false);
  const [view, setView] = useState<MyView | null | undefined>(undefined);
  const [editing, setEditing] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [notice, setNotice] = useState("");

  const refresh = useCallback(async (t: string) => setView(t ? await loadMine(t) : null), []);
  const refreshView = useCallback(async (v: string) => {
    const r = v ? await loadByViewLink(v) : null;
    if (r && "expired" in r) {
      setExpired(true);
      setView(null);
    } else setView(r);
  }, []);

  useEffect(() => {
    const k = keyFromHash();
    if (k.kind === "v") {
      setViewLink(k.value);
      void refreshView(k.value);
    } else {
      setToken(k.value);
      void refresh(k.value);
    }
  }, [refresh, refreshView]);

  if (view === undefined) return <p className="muted">불러오는 중…</p>;
  if (view === null && expired) {
    return (
      <section className="done">
        <h2>링크의 기한이 지났습니다</h2>
        <p>카카오톡 채널의 채팅방 메뉴에서 [내 신청] 을 다시 눌러 새 링크를 열어 주세요. 처음 받은 내 신청 링크(저장해 둔 것)로도 볼 수 있습니다.</p>
      </section>
    );
  }
  if (view === null) {
    return (
      <section className="done">
        <h2>신청을 찾을 수 없습니다</h2>
        <p>링크가 잘렸거나 다시 발급되어 쓸 수 없게 된 링크입니다. 받은 링크 전체를 다시 열거나, 카카오톡으로 대표에게 새 링크를 요청해 주세요.</p>
      </section>
    );
  }

  const closed = view.status === "cancelled" || view.status === "rejected" || view.status === "completed";
  const isView = view.mode === "view";
  const reload = () => (isView ? refreshView(viewLink) : refresh(token));
  const stageCard: Partial<Record<MyView["stage"], { cls: string; text: string; body: string | null }>> = {
    payment_awaiting: { cls: "st-estimate", text: "입금 대기", body: "배송일 확정 · 입금을 기다리고 있습니다. 아래 안내대로 입금해 주세요. 입금을 확인하면 배송을 준비합니다 (선불)." },
    paid: { cls: "st-approved", text: "입금 확인", body: null },
    delivered: { cls: "st-approved", text: "납품 완료", body: null },
    completed: { cls: "st-approved", text: "거래 완료", body: "거래가 모두 끝났습니다. 이용해 주셔서 감사합니다." },
  };
  const status =
    !view.cancelRequested && stageCard[view.stage]
      ? stageCard[view.stage]!
      :
    view.status === "cancelled"
      ? {
          cls: "st-cancelled",
          text: "취소됨",
          body: view.approvedOnce
            ? "대표가 취소를 확인했습니다. 다시 신청하려면 새 신청서를 써 주세요."
            : "취소했습니다 (취소 수수료 없음). 다시 신청하려면 새 신청서를 써 주세요.",
        }
      : view.status === "rejected"
        ? { cls: "st-rejected", text: "접수 불가", body: null }
        : view.cancelRequested
          ? { cls: "st-changed", text: "취소 요청 확인 중", body: "취소 요청을 받았습니다. 대표가 확인하면 취소가 확정됩니다. 그때까지 정해진 일정은 그대로 있고, 대표가 확인하기 전이면 요청을 거둘 수 있습니다." }
          : view.status === "approved"
            ? { cls: "st-approved", text: "배송일 확정", body: null }
            : view.estimateStage === "awaiting"
              ? { cls: "st-estimate", text: "견적 확인 대기", body: "대표가 견적을 보냈습니다. 아래 견적을 확인하고 동의해 주세요. 동의하신 뒤 대표가 배송일을 정해 승인합니다." }
              : view.estimateStage === "draft"
                ? { cls: "st-pending", text: view.changeRequested ? "변경 확인 중" : "확인 중", body: "대표가 신청 내용을 보고 견적을 만들고 있습니다. 견적이 나오면 이 화면에서 확인하고 동의해 주세요." }
                : view.changeRequested
                  ? { cls: "st-changed", text: "변경 확인 중", body: "바꾸신 내용을 대표가 확인하고 있습니다. 확인이 끝나면 배송일을 다시 알려 드립니다." }
                  : { cls: "st-pending", text: "확인 중", body: view.estimateStage === "agreed" ? "견적에 동의하셨습니다. 대표가 배송일을 정해 승인하면 카카오톡으로 알려 드립니다." : "대표가 신청 내용을 확인하고 있습니다. 배송일이 정해지면 카카오톡으로 알려 드립니다." };

  return (
    <div className="my">
      <section className={`status-card ${status.cls}`} aria-live="polite">
        <p className="status-pill">{status.text}</p>
        {view.status === "rejected" ? (
          <div className="reject-note">
            <p>대표가 이 신청을 받을 수 없다고 알려 왔습니다.</p>
            <blockquote>{view.rejectComment}</blockquote>
            <p className="muted">궁금한 점은 카카오톡으로 문의해 주세요. 내용을 고쳐 다시 신청하려면 새 신청서를 써 주세요.</p>
          </div>
        ) : view.approved && !view.cancelRequested && view.status !== "completed" ? (
          <p className="status-date">
            <span>{view.approved.deliveryDate}</span>
            {view.approved.timeSlot && <span className="slot">{view.approved.timeSlot}</span>}
          </p>
        ) : (
          <p>{status.body}</p>
        )}
        {view.cancelFee && (view.cancelRequested || view.status === "cancelled") && (
          <p className="banner banner-warn cancel-fee" role="note">
            {CANCEL_FEE_NOTICE.customer}
          </p>
        )}
        {view.approved && !view.cancelRequested && status.body && view.stage === "payment_awaiting" && <p>{status.body}</p>}
        <p className="my-ref">
          신청 번호 <b>{view.refNo}</b>
        </p>
        <p className="muted">
          희망 기간 {view.rangeStart} ~ {view.rangeEnd}
        </p>
        <p className="muted my-term">
          {view.rentalTerm ? `렌탈 기간 ${view.rentalTerm}` : !closed ? "렌탈 기간이 아직 없습니다. '신청 내용 바꾸기'에서 고를 수 있어요." : null}
        </p>
        {view.candidates.length > 0 && !view.approved && (
          <div className="muted">
            고른 후보일
            <ul className="cand-text">
              {view.candidates.map((c) => (
                <li key={c}>{c}</li>
              ))}
            </ul>
          </div>
        )}
      </section>

      {notice && (
        <p className="banner banner-ok" role="status">
          {notice}
        </p>
      )}

      {view.payment && <PaymentCard view={view} />}

      {view.estimate && !closed && !editing && (
        <EstimateCard
          view={view}
          canInquire={!isView}
          onAgree={async () => {
            const r = isView ? await agreeByViewLink(viewLink, view.estimate!.version) : await agreeMine(token, view.estimate!.version);
            setNotice(r.message);
            await reload();
          }}
          onInquire={async (msg) => {
            const r = await inquireMine(token, msg);
            setNotice(r.message);
            if (r.ok) await refresh(token);
            return r.ok;
          }}
        />
      )}

      {isView && !closed && (
        <p className="banner banner-warn" role="note">
          이 링크(카카오톡에서 연 것)로는 보기와 견적 동의만 할 수 있습니다. 내용 변경·취소는 신청할 때 받은 내 신청 링크에서 해 주세요.
        </p>
      )}

      {!isView && !closed && view.locked && (
        <p className="banner banner-warn" role="note">
          입금이 확인된 신청은 이 화면에서 바꿀 수 없습니다. 바꿀 내용은 카카오톡 상담으로 알려 주세요.
        </p>
      )}

      {!isView && !closed && !view.cancelRequested && !editing && view.stage !== "delivered" && (
        <div className="actions">
          {!view.locked && (
            <button type="button" className="primary" onClick={() => setEditing(true)}>
              신청 내용 바꾸기
            </button>
          )}
          {!confirmCancel ? (
            <button type="button" className="danger-quiet" onClick={() => setConfirmCancel(true)}>
              {view.approvedOnce ? "취소 요청하기" : "취소하기"}
            </button>
          ) : (
            <div className="confirm" role="alertdialog" aria-label="취소 확인">
              {view.approvedOnce ? (
                <>
                  <p>
                    대표가 이미 승인한 신청이라 바로 취소할 수 없고, 취소를 요청하게 됩니다. 대표가 확인하면 취소가 확정되고, 정해진 배송 일정도
                    지워집니다. 요청한 뒤에는 내용을 바꿀 수 없습니다.
                  </p>
                  <p className="cancel-fee">{CANCEL_FEE_NOTICE.customer}</p>
                </>
              ) : (
                <p>아직 대표가 승인하기 전이라 바로 취소됩니다. 취소 수수료는 없습니다. 취소한 뒤에는 되돌릴 수 없습니다.</p>
              )}
              <div className="actions">
                <button
                  type="button"
                  className="danger"
                  onClick={async () => {
                    const r = await cancelMine(token);
                    setNotice(r.message);
                    setConfirmCancel(false);
                    await refresh(token);
                  }}
                >
                  {view.approvedOnce ? "네, 취소를 요청합니다" : "네, 취소합니다"}
                </button>
                <button type="button" onClick={() => setConfirmCancel(false)}>
                  아니요
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {!isView && !closed && view.cancelRequested && (
        <div className="actions">
          <button
            type="button"
            onClick={async () => {
              const r = await withdrawCancelMine(token);
              setNotice(r.message);
              await refresh(token);
            }}
          >
            취소 요청 거두기
          </button>
        </div>
      )}

      {!isView && view.kakaoAvailable && view.status !== "cancelled" && view.status !== "rejected" && <KakaoLinkCard
          token={token}
          linked={view.kakaoLinked}
          needConsent={!view.privacyConsentCurrent}
          privacyDoc={consent.privacy}
          onChanged={() => refresh(token)}
        />}

      {view.status === "approved" && editing && (
        <p className="banner banner-warn">내용을 바꾸면 대표가 다시 확인할 때까지 배송일이 &lsquo;변경 확인 중&rsquo;으로 바뀝니다.</p>
      )}

      {editing && (
        <ApplicationForm
          key={view.version}
          options={options}
          consent={consent}
          earliest={earliest}
          agencies={agencies}
          action={updateMine}
          initial={view.values}
          hidden={{ $token: token, $version: String(view.version) }}
          legacy={view.legacy}
          submitLabel="바꾼 내용 저장"
          onSaved={async (st) => {
            setEditing(false);
            setNotice(st.message ?? "저장했습니다.");
            await refresh(token);
          }}
        />
      )}
    </div>
  );
}

function PaymentCard({ view }: { view: MyView }) {
  const p = view.payment!;
  return (
    <section className="estimate-card pay-card" aria-labelledby="pay-card-title">
      <h2 id="pay-card-title">입금</h2>
      <dl className="pay-list">
        <dt>청구액</dt>
        <dd>{yen(p.amount)} (세금 포함)</dd>
        {p.paidOn ? (
          <>
            <dt>입금 확인</dt>
            <dd>
              {p.paidOn} {p.paidAmount !== null ? yen(p.paidAmount) : ""}
            </dd>
          </>
        ) : (
          <>
            <dt>입금 기한</dt>
            <dd>{p.dueDate ?? "-"}까지</dd>
          </>
        )}
        {p.bank && (
          <>
            <dt>계좌</dt>
            <dd className="pay-bank">{p.bank}</dd>
            <dt>입금자명</dt>
            <dd>
              <b>{view.refNo}</b> + 성함 (예: {view.refNo} 홍길동)
            </dd>
          </>
        )}
        {p.refundAmount !== null && (
          <>
            <dt>환불</dt>
            <dd>
              {yen(p.refundAmount)} {p.refundDone ? "(이체 완료)" : "(대표가 이체해 드립니다)"}
            </dd>
          </>
        )}
        {view.cancelFeeAmount !== null && view.cancelFeeAmount > 0 && (
          <>
            <dt>취소 수수료</dt>
            <dd>{yen(view.cancelFeeAmount)}</dd>
          </>
        )}
      </dl>
      {p.bank && <p className="muted">이체 수수료는 고객님 부담입니다. 입금자명에 신청 번호를 꼭 넣어 주세요.</p>}
      {p.overseas && <OverseasRemitBlock r={p.overseas} refNo={view.refNo} amount={p.amount} />}
    </section>
  );
}

/** 해외 송금 시 (한국의 은행에서 일본 계좌로). 서식에 그대로 옮겨 적는 값이라 글자를 크게, 하나씩 줄로 */
function OverseasRemitBlock({ r, refNo, amount }: { r: OverseasRemit; refNo: string; amount: number }) {
  return (
    <div className="remit" aria-labelledby="remit-title">
      <h3 id="remit-title">해외 송금 시</h3>
      <p className="muted">한국의 은행에서 일본 계좌로 보내실 때 아래 값을 그대로 적어 주세요.</p>
      <dl className="pay-list remit-list">
        <dt>송금액</dt>
        <dd>{yen(amount)} (JPY)</dd>
        <dt>은행 (영문)</dt>
        <dd className="remit-val">{r.bankNameEn}</dd>
        <dt>SWIFT (BIC)</dt>
        <dd className="remit-val">{r.swift}</dd>
        {r.bankAddress && (
          <>
            <dt>은행 주소</dt>
            <dd className="remit-val">{r.bankAddress}</dd>
          </>
        )}
        <dt>계좌 번호</dt>
        <dd>
          <span className="remit-val">{r.accountNumber}</span>
          <span className="remit-sub">
            지점 번호 {r.branchCode} + 계좌 번호 {r.localAccount}. 지점 이름은 적지 않아도 됩니다.
          </span>
        </dd>
        {r.holderEn && (
          <>
            <dt>받는 사람</dt>
            <dd className="remit-val">{r.holderEn}</dd>
          </>
        )}
        {r.holderAddress && (
          <>
            <dt>받는 사람 주소</dt>
            <dd className="remit-val">{r.holderAddress}</dd>
          </>
        )}
        {r.holderPhone && (
          <>
            <dt>받는 사람 전화</dt>
            <dd className="remit-val">{r.holderPhone}</dd>
          </>
        )}
        <dt>송금 목적</dt>
        <dd>{REMIT_PURPOSE}</dd>
        <dt>송금 메모</dt>
        <dd>
          <b>{refNo}</b> + 성함
        </dd>
      </dl>
      <ul className="remit-notes">
        {OVERSEAS_NOTES.map((n) => (
          <li key={n}>{n}</li>
        ))}
      </ul>
    </div>
  );
}

/** 카카오톡 연결: 6자리 코드를 받아 채널의 [신청 연결] 에 입력한다. 연결하면 채널에서 진행 상황을 볼 수 있다 */
function KakaoLinkCard({
  token,
  linked,
  needConsent,
  privacyDoc,
  onChanged,
}: {
  token: string;
  linked: boolean;
  /** ① 개인정보 동의가 예전 판 → 잇기 전에 지금의 판(카카오 채널 식별값을 담은 것)에 동의 */
  needConsent: boolean;
  privacyDoc: ConsentDocs["privacy"];
  onChanged: () => Promise<void>;
}) {
  const [code, setCode] = useState<string | null>(null);
  const [msg, setMsg] = useState("");
  const [agreed, setAgreed] = useState(false);
  return (
    <section className="estimate-card kakao-link" aria-labelledby="kakao-link-title">
      <h2 id="kakao-link-title">카카오톡 연결 {linked && <span className="muted">· 연결됨</span>}</h2>
      {msg && <p className="muted">{msg}</p>}
      {linked ? (
        <>
          <p>카카오톡 채널에서 [내 신청] 을 누르면 진행 상황을 볼 수 있습니다.</p>
          <button
            type="button"
            className="danger-quiet"
            onClick={async () => {
              const r = await unlinkKakaoMine(token);
              setMsg(r.message);
              await onChanged();
            }}
          >
            연결 해제
          </button>
        </>
      ) : code ? (
        <>
          <p className="link-code" aria-label="연결 코드">
            {code}
          </p>
          <p>카카오톡 채널 채팅방 메뉴의 [신청 연결] 을 누르고 이 6자리를 입력해 주세요. 10분 동안 한 번만 쓸 수 있습니다.</p>
        </>
      ) : (
        <>
          <p>카카오톡 채널과 이 신청을 이으면 채팅에서 진행 상황·견적을 보고 동의할 수 있습니다.</p>
          {needConsent && (
            <div className="consent-item kakao-consent" data-field="kakaoPrivacyConsent">
              <p className="banner banner-warn" role="note">
                개인정보 동의 문구가 바뀌었습니다 (카카오 채널 식별값(상담 연결용)을 더했습니다). 카카오톡과 잇기 전에 읽고 동의해 주세요.
              </p>
              <ConsentDocDetails doc={privacyDoc} />
              <label className="check">
                <input type="checkbox" name="kakaoPrivacyConsent" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
                <span>{privacyDoc.checkboxLabel}</span>
              </label>
            </div>
          )}
          <button
            type="button"
            disabled={needConsent && !agreed}
            onClick={async () => {
              const r = await issueKakaoLinkCode(token, needConsent ? privacyDoc.version : undefined);
              if (r.ok) {
                setCode(r.code);
                setMsg("");
                if (needConsent) await onChanged();
              } else setMsg(r.message);
            }}
          >
            {needConsent ? "동의하고 연결 코드 받기" : "연결 코드 받기"}
          </button>
        </>
      )}
    </section>
  );
}

function EstimateCard({
  view,
  onAgree,
  onInquire,
  canInquire,
}: {
  view: MyView;
  onAgree: () => Promise<void>;
  onInquire: (msg: string) => Promise<boolean>;
  canInquire: boolean;
}) {
  const e = view.estimate!;
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const canAgree = view.estimateStage === "awaiting" && !view.cancelRequested;
  return (
    <section className="estimate-card" aria-labelledby="estimate-card-title">
      <h2 id="estimate-card-title">견적 <span className="muted">v{e.version}</span></h2>
      {e.stale && <p className="banner banner-warn">신청 내용을 바꾸셔서 대표가 견적을 다시 확인하고 있습니다. 새 견적이 오면 다시 동의해 주세요.</p>}
      <table className="estimate-table">
        <tbody>
          {e.lines.map((l, i) => (
            <tr key={i}>
              <th scope="row">{l.label}</th>
              <td>{yen(l.amount)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row">소계 (세금 별도)</th>
            <td>{yen(e.subtotal)}</td>
          </tr>
          <tr>
            <th scope="row">소비세 {e.taxRate}%</th>
            <td>{yen(e.tax)}</td>
          </tr>
          <tr className="grand">
            <th scope="row">합계 (세금 포함)</th>
            <td>{yen(e.total)}</td>
          </tr>
        </tfoot>
      </table>
      {e.agreedAt && <p className="estimate-agreed">{e.agreedAt} 에 이 견적에 동의하셨습니다.</p>}
      {canAgree && (
        <button
          type="button"
          className="primary"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            await onAgree();
            setBusy(false);
          }}
        >
          이 견적에 동의합니다
        </button>
      )}
      {!e.stale && canInquire && (
        <form
          className="estimate-ask"
          onSubmit={async (ev) => {
            ev.preventDefault();
            if (!msg.trim()) return;
            setBusy(true);
            if (await onInquire(msg)) setMsg("");
            setBusy(false);
          }}
        >
          <label htmlFor="estimate-question">견적에 궁금한 점 (선택)</label>
          <textarea id="estimate-question" rows={2} maxLength={1000} value={msg} onChange={(ev) => setMsg(ev.target.value)} placeholder="예: 자전거는 26인치로 바꿀 수 있나요?" />
          <button type="submit" disabled={busy || !msg.trim()}>
            문의 보내기
          </button>
        </form>
      )}
      {view.inquiries.length > 0 && (
        <div className="estimate-sent">
          <p className="muted">보낸 문의 (답은 카카오톡으로 옵니다)</p>
          <ul>
            {view.inquiries.map((q, i) => (
              <li key={i}>
                <span className="muted">{q.at}</span> {q.message}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
