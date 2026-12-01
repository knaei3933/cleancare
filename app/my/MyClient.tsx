"use client";

import { useCallback, useEffect, useState } from "react";
import type { IntakeOptions } from "@/src/lib/config";
import type { ConsentDocs } from "@/src/lib/consent";
import { ApplicationForm } from "../components/ApplicationForm";
import { CANCEL_FEE_NOTICE } from "@/src/lib/cancel-fee";
import { cancelMine, loadMine, updateMine, withdrawCancelMine, type MyView } from "./actions";

function tokenFromHash(): string {
  const m = /(?:^|[#&])t=([A-Za-z0-9_-]+)/.exec(window.location.hash);
  return m ? m[1] : "";
}

export function MyClient({ options, consent, earliest, agencies }: { options: IntakeOptions; consent: ConsentDocs; earliest: string; agencies: string[] }) {
  const [token, setToken] = useState("");
  const [view, setView] = useState<MyView | null | undefined>(undefined);
  const [editing, setEditing] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [notice, setNotice] = useState("");

  const refresh = useCallback(async (t: string) => setView(t ? await loadMine(t) : null), []);

  useEffect(() => {
    const t = tokenFromHash();
    setToken(t);
    void refresh(t);
  }, [refresh]);

  if (view === undefined) return <p className="muted">불러오는 중…</p>;
  if (view === null) {
    return (
      <section className="done">
        <h2>신청을 찾을 수 없습니다</h2>
        <p>링크가 잘렸거나 다시 발급되어 쓸 수 없게 된 링크입니다. 받은 링크 전체를 다시 열거나, 카카오톡으로 대표에게 새 링크를 요청해 주세요.</p>
      </section>
    );
  }

  const closed = view.status === "cancelled" || view.status === "rejected";
  const status =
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
            : view.changeRequested
              ? { cls: "st-changed", text: "변경 확인 중", body: "바꾸신 내용을 대표가 확인하고 있습니다. 확인이 끝나면 배송일을 다시 알려 드립니다." }
              : { cls: "st-pending", text: "확인 중", body: "대표가 신청 내용을 확인하고 있습니다. 배송일이 정해지면 카카오톡으로 알려 드립니다." };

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
        ) : view.approved && !view.cancelRequested ? (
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
        <p className="muted">
          희망 기간 {view.rangeStart} ~ {view.rangeEnd}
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

      {!closed && !view.cancelRequested && !editing && (
        <div className="actions">
          <button type="button" className="primary" onClick={() => setEditing(true)}>
            신청 내용 바꾸기
          </button>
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

      {!closed && view.cancelRequested && (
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
