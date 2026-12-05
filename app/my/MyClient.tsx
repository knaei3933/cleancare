"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { IntakeOptions } from "@/src/lib/config";
import type { ConsentDocs } from "@/src/lib/consent";
import type { FormPricing } from "@/src/lib/form-pricing";
import { ApplicationForm, ConsentDocDetails } from "../components/ApplicationForm";
import { CANCEL_FEE_NOTICE, confirmedCancelFeeNotice } from "@/src/lib/cancel-fee";
import type { ConsentDoc } from "@/src/lib/consent";
import {
  agreeByViewLink,
  agreeMine,
  cancelMine,
  confirmByViewLink,
  confirmMine,
  declineByViewLink,
  declineMine,
  inquireMine,
  issueKakaoLinkCode,
  linkMineByEntry,
  loadByViewLink,
  loadMine,
  loadRemembered,
  forgetThisDevice,
  openByRecovery,
  unlinkKakaoMine,
  updateMine,
  withdrawCancelMine,
  type MyView,
} from "./actions";
import { REMEMBERED_TOKEN } from "@/src/lib/my-device-shared";
import { RentalEndCard } from "./RentalEndCard";
import { bindMyHashChanges } from "./my-link";
import { isEntryOnly } from "./my-link";
import { yen } from "@/src/lib/estimate";
import { OVERSEAS_NOTES, REMIT_PURPOSE, type OverseasRemit } from "@/src/lib/bank";

export function MyClient({ options, consent, earliest, agencies, pricing }: { options: IntakeOptions; consent: ConsentDocs; earliest: string; agencies: string[]; pricing: FormPricing }) {
  const [token, setToken] = useState("");
  const [viewLink, setViewLink] = useState("");
  const [entryToken, setEntryToken] = useState("");
  const [entryOnly, setEntryOnly] = useState(false);
  const [expired, setExpired] = useState(false);
  // 서버 액션이 실패(네트워크·카카오 인앱 브라우저)해도 '불러오는 중…' 에 멈추지 않게
  const [loadFailed, setLoadFailed] = useState(false);
  // 이 기기에 기억한 신청 (카카오에서 신청·연결한 폰). 토큰 없는 /my·기한 지난 보기 링크에서 쓴다
  const [remembered, setRemembered] = useState<{ refNo: string; viewToken?: string } | null>(null);
  const [rememberedHere, setRememberedHere] = useState(false);
  // 번호·연락처로 기억한 기기는 2시간 보기 링크(#v=)로 연다. 같은 화면에서 한 번만 (새 링크도 못 열면 되풀이하지 않는다)
  const followedRemembered = useRef(false);
  const openRememberedView = useCallback((viewToken: string) => {
    if (followedRemembered.current) return false;
    followedRemembered.current = true;
    setRememberedHere(true);
    window.location.replace(`#v=${viewToken}`);
    return true;
  }, []);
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

  // 쿠키·원래 링크가 없는 브라우저(카카오 인앱 ↔ 기본 브라우저)에서도 번호·연락처로 연다. 성공하면 기존 #v= 길로 넘긴다
  const recoveryCard = (
    <RecoveryCard
      onOpen={async (refNo, contact) => {
        const r = await openByRecovery(refNo, contact);
        if (!r.ok) return r;
        window.location.hash = `v=${r.viewToken}`;
        return { ok: true, message: `신청 ${r.refNo} 을 엽니다.` };
      }}
    />
  );

  useEffect(() => {
    const stop = bindMyHashChanges(window, (k) => {
      setEntryToken(k.entry ?? "");
      setEntryOnly(isEntryOnly(k));
      if (k.kind === "v") {
        setViewLink(k.value);
        void (async () => {
          try {
            const r = k.value ? await loadByViewLink(k.value) : null;
            if (r && !("expired" in r)) {
              setView(r);
              return;
            }
            // 보기 링크가 기한 지남·무효: 이 기기에 기억한 신청이 있으면 그것을 연다
            const mine = await loadRemembered().catch(() => null);
            if (mine?.viewToken) {
              if (openRememberedView(mine.viewToken)) return;
            } else if (mine) {
              setViewLink("");
              setToken(REMEMBERED_TOKEN);
              setRememberedHere(true);
              await refresh(REMEMBERED_TOKEN);
              return;
            }
            if (r) setExpired(true);
            setView(null);
          } catch {
            setLoadFailed(true);
            setView(null);
          }
        })();
      } else {
        setToken(k.value);
        void (async () => {
          try {
            if (!k.value) {
              // 토큰 없는 /my (채널 메뉴의 링크 등): 이 기기에 기억한 신청을 연다. #e= 가 있으면 1탭 연결 후보로만
              const mine = await loadRemembered().catch(() => null);
              if (mine?.viewToken && !k.entry && openRememberedView(mine.viewToken)) return;
              if (mine && !mine.viewToken && !k.entry) {
                setToken(REMEMBERED_TOKEN);
                setRememberedHere(true);
                await refresh(REMEMBERED_TOKEN);
                return;
              }
              setRemembered(mine);
              setView(null);
              return;
            }
            if (k.entry && k.value) {
              // 연결이 실패해도 로그인(내 신청 보기)은 그대로 이어 간다
              const r = await linkMineByEntry(k.value, k.entry).catch(() => null);
              if (r?.ok) window.history.replaceState(null, "", window.location.pathname + window.location.search);
            }
            await refresh(k.value);
          } catch {
            setLoadFailed(true);
            setView(null);
          }
        })();
      }
    });
    return stop;
  }, [refresh, refreshView, openRememberedView]);

  // /my#e= 만 왔을 때는 불러올 신청 링크가 없다. 여기서 멈추지 않고 로그인 카드를 보여 준다.
  if (view === undefined && entryOnly && entryToken) {
    return (
      <>
      <KakaoEntryLoginCard
        entryToken={entryToken}
        remembered={remembered}
        privacyDoc={consent.privacy}
        onLogin={async (token, agreedPrivacyVersion) => {
          const r = await linkMineByEntry(token, entryToken, agreedPrivacyVersion);
          if (r.ok) {
            // 번호·연락처로 기억한 기기: 연결한 뒤 보기 링크로 연다 (원래 링크의 권한은 없다)
            const fresh = token === REMEMBERED_TOKEN && remembered?.viewToken ? await loadRemembered().catch(() => null) : null;
            if (fresh?.viewToken) {
              followedRemembered.current = false;
              openRememberedView(fresh.viewToken);
              return r;
            }
            setToken(token);
            window.history.replaceState(null, "", window.location.pathname + window.location.search);
            await refresh(token);
          }
          return r;
        }}
      />
      {recoveryCard}
      </>
    );
  }
  if (view === undefined) return <p className="muted">불러오는 중…</p>;
  if (view === null && loadFailed && !entryToken) {
    return (
      <section className="done">
        <h2>지금은 불러오지 못했습니다</h2>
        <p>통신이 잠시 끊겼을 수 있습니다. 다시 시도하거나, 카카오톡 채널의 [내 신청] 을 다시 눌러 주세요.</p>
        <button type="button" onClick={() => window.location.reload()}>
          다시 시도
        </button>
      </section>
    );
  }
  if (view === null && expired) {
    return (
      <section className="done">
        <h2>링크의 기한이 지났습니다</h2>
        <p>카카오톡 채널의 채팅방 메뉴에서 [내 신청] 을 다시 눌러 새 링크를 열어 주세요. 처음 받은 내 신청 링크(저장해 둔 것)로도 볼 수 있습니다.</p>
        {recoveryCard}
      </section>
    );
  }
  if (view === null && entryToken) {
    return (
      <>
      <KakaoEntryLoginCard
        entryToken={entryToken}
        remembered={remembered}
        privacyDoc={consent.privacy}
        onLogin={async (token, agreedPrivacyVersion) => {
          const r = await linkMineByEntry(token, entryToken, agreedPrivacyVersion);
          if (r.ok) {
            // 번호·연락처로 기억한 기기: 연결한 뒤 보기 링크로 연다 (원래 링크의 권한은 없다)
            const fresh = token === REMEMBERED_TOKEN && remembered?.viewToken ? await loadRemembered().catch(() => null) : null;
            if (fresh?.viewToken) {
              followedRemembered.current = false;
              openRememberedView(fresh.viewToken);
              return r;
            }
            setToken(token);
            window.history.replaceState(null, "", window.location.pathname + window.location.search);
            await refresh(token);
          }
          return r;
        }}
      />
      {recoveryCard}
      </>
    );
  }
  if (view === null && token === "" && !expired) {
    // 토큰 없이 연 /my (채널 메뉴의 고정 링크 등). 카카오 id 는 웹으로 오지 않으므로 채팅방의 [내 신청] 으로 안내한다
    return (
      <section className="done">
        <h2>내 신청 열기</h2>
        <p>
          카카오톡 채팅방에 <b>내 신청</b> 이라고 보내 주세요. 본인만 열 수 있는 링크가 담긴 카드가 바로 옵니다. 카드의 [자세히 보기] 를 누르면 신청이
          보입니다.
        </p>
        <p className="muted">신청할 때 받은 내 신청 링크(#t=…)를 저장해 두었다면 그 링크로도 열 수 있습니다.</p>
        {recoveryCard}
      </section>
    );
  }
  if (view === null) {
    return (
      <section className="done">
        <h2>신청을 찾을 수 없습니다</h2>
        <p>링크가 잘렸거나 다시 발급되어 쓸 수 없게 된 링크입니다. 받은 링크 전체를 다시 열거나, 아래에 신청 번호와 연락처를 넣어 주세요.</p>
        {recoveryCard}
      </section>
    );
  }

  const closed = view.status === "cancelled" || view.status === "rejected" || view.status === "completed";
  // 확정할 때 동의한 수수료가 있으면 그 금액, 예전(대표가 승인만 한) 신청은 '금액은 대표가 연락'
  const feeText = view.agreedCancelFee
    ? confirmedCancelFeeNotice(view.agreedCancelFee.fee, view.agreedCancelFee.taxExcluded, view.agreedCancelFee.charged).customer
    : CANCEL_FEE_NOTICE.customer;
  const isView = view.mode === "view";
  const reload = () => (isView ? refreshView(viewLink) : refresh(token));
  const stageCard: Partial<Record<MyView["stage"], { cls: string; text: string; body: string | null }>> = {
    date_proposed: { cls: "st-estimate", text: "배송일 확인 요청", body: "대표가 배송일을 골랐습니다. 아래에서 날짜와 취소·변경 조건을 확인하고 확정해 주세요. 확정하셔야 예약이 정해집니다." },
    date_declined: { cls: "st-changed", text: "다른 날 조정 중", body: "보내 주신 요청을 대표가 보고 있습니다. 새 날을 고르면 카카오톡으로 알려 드립니다." },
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
        ) : null}
        {view.deliveryEstimate && (
          <p className="route-estimate">
            当日の到着のめやす: {view.deliveryEstimate.start}〜{view.deliveryEstimate.end}
          </p>
        )}
        {!(view.approved && !view.cancelRequested && view.status !== "completed") && (
          <p>{status.body}</p>
        )}
        {view.cancelFee && (view.cancelRequested || view.status === "cancelled") && (
          <p className="banner banner-warn cancel-fee" role="note">
            {feeText}
          </p>
        )}
        {view.approved && !view.cancelRequested && status.body && view.stage === "payment_awaiting" && <p>{status.body}</p>}
        {view.pickup && !view.cancelRequested && (
          <p className="muted my-pickup">
            회수 {view.pickup.manual ? `일 ${view.pickup.date}` : `예정 ${view.pickup.date} 무렵 (날짜는 따로 연락드립니다)`}
          </p>
        )}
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

      {!isView && (view.stage === "delivered" || view.status === "completed") && view.pickup && (
        <RentalEndCard token={token} view={view} pricing={pricing} onSaved={() => refresh(token)} />
      )}

      {notice && (
        <p className="banner banner-ok" role="status">
          {notice}
        </p>
      )}

      {view.proposal && !editing && (
        <ProposalCard
          view={view}
          calendarDoc={consent.calendar}
          onConfirm={async (a) => {
            const r = isView ? await confirmByViewLink(viewLink, a) : await confirmMine(token, a);
            setNotice(r.message);
            if (r.ok) window.scrollTo({ top: 0 });
            await reload();
            return r;
          }}
          onDecline={async (msg) => {
            const r = isView ? await declineByViewLink(viewLink, view.proposal!.seq, msg) : await declineMine(token, view.proposal!.seq, msg);
            setNotice(r.message);
            await reload();
            return r;
          }}
        />
      )}

      {view.payment && <PaymentCard view={view} />}

      {view.agreedTerms && !view.proposal && (
        <details className="estimate-card agreed-terms">
          <summary>확정할 때 동의하신 취소·변경 조건 ({view.agreedTerms.at})</summary>
          <ul>
            {view.agreedTerms.items.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
        </details>
      )}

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
          이 링크(카카오톡에서 연 것)로는 보기·견적 동의·배송일 확정만 할 수 있습니다. 내용 변경·취소는 신청할 때 받은 내 신청 링크에서 해 주세요.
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
                    배송일이 확정된 신청이라 바로 취소할 수 없고, 취소를 요청하게 됩니다. 대표가 확인하면 취소가 확정되고, 정해진 배송 일정도
                    지워집니다. 요청한 뒤에는 내용을 바꿀 수 없습니다.
                  </p>
                  <p className="cancel-fee">{feeText}</p>
                </>
              ) : (
                <p>아직 배송일을 확정하기 전이라 바로 취소됩니다. 취소 수수료는 없습니다. 취소한 뒤에는 되돌릴 수 없습니다.</p>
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

      {rememberedHere && (
        <p className="muted">
          이 기기에 기억된 신청입니다.{" "}
          <button
            type="button"
            className="danger-quiet"
            onClick={async () => {
              await forgetThisDevice().catch(() => null);
              setRememberedHere(false);
              setToken("");
              setViewLink("");
              window.history.replaceState(null, "", window.location.pathname + window.location.search);
              setView(null);
            }}
          >
            이 기기에서 잊기
          </button>
        </p>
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
          pricing={pricing}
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

const WD = ["일", "월", "화", "수", "목", "금", "토"];
const withWeekday = (iso: string) => `${iso}(${WD[new Date(`${iso}T00:00:00Z`).getUTCDay()]})`;

/**
 * 대표가 고른 배송일의 확정 (feat/confirm-flow). 취소·변경 조건을 읽고 체크해야 [이 일정으로 확정합니다] 를 누를 수 있다 (서버도 같은 검사).
 * ② 캘린더 동의가 예전 판이면 새 판도 함께 읽고 체크. 어려우면 바라는 날을 적어 보낸다.
 */
function ProposalCard({
  view,
  calendarDoc,
  onConfirm,
  onDecline,
}: {
  view: MyView;
  calendarDoc: ConsentDoc;
  onConfirm: (a: { seq: number; termsVersion: string; agreed: boolean; calendarConsentVersion?: string }) => Promise<{ ok: boolean }>;
  onDecline: (msg: string) => Promise<{ ok: boolean }>;
}) {
  const p = view.proposal!;
  const [agree, setAgree] = useState(false);
  const [cal, setCal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const needCal = !view.calendarConsentCurrent;
  if (p.declined) {
    return (
      <section className="estimate-card confirm-card" aria-labelledby="confirm-title">
        <h2 id="confirm-title">다른 날을 요청하셨습니다</h2>
        <p>
          {withWeekday(p.deliveryDate)} {p.timeSlot} 은 어렵다고 {p.declined.at}에 보내 주셨습니다. 대표가 새 날을 고르면 다시 알려 드립니다.
        </p>
        <blockquote className="pre">{p.declined.message}</blockquote>
      </section>
    );
  }
  const terms = view.terms;
  return (
    <section className="estimate-card confirm-card" aria-labelledby="confirm-title">
      <h2 id="confirm-title">{p.reschedule ? "바뀐 배송일 확인" : "배송일 확인"}</h2>
      <p className="confirm-date">
        <span>{withWeekday(p.deliveryDate)}</span>
        <span className="slot">{p.timeSlot}</span>
      </p>
      {p.fit === "outside" && (
        <p className="banner banner-warn fit-note" role="note">
          고르신 후보일이 아닌 날입니다. 희망 기간 안에서 대표가 고른 날이에요. 어려우시면 아래에서 바라는 날을 알려 주세요.
        </p>
      )}
      {p.fit === "date_only" && (
        <p className="banner banner-warn fit-note" role="note">
          고르신 날이지만 고르신 시간대가 아닙니다. 어려우시면 아래에서 알려 주세요.
        </p>
      )}
      {p.reschedule && view.approved && (
        <p className="muted">
          지금 확정된 날({view.approved.deliveryDate} {view.approved.timeSlot})은 새 날을 확정하실 때까지 그대로입니다.
        </p>
      )}
      {terms && (
        <div className="terms-box">
          <h3>{terms.title}</h3>
          <ul>
            {terms.items.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
        </div>
      )}
      {needCal && (
        <div className="terms-box">
          <p>배송 담당자가 현장에서 연락할 수 있게 캘린더에 이름·연락처가 들어가도록 안내가 바뀌었습니다.</p>
          <ConsentDocDetails doc={calendarDoc} />
          <label className="check">
            <input type="checkbox" name="confirmCalendarConsent" checked={cal} onChange={(e) => setCal(e.target.checked)} />
            <span>{calendarDoc.checkboxLabel}</span>
          </label>
        </div>
      )}
      <label className="check confirm-agree">
        <input type="checkbox" name="confirmTermsAgree" checked={agree} onChange={(e) => setAgree(e.target.checked)} />
        <span>위 취소·변경 조건을 읽었고 동의합니다. (필수)</span>
      </label>
      <button
        type="button"
        className="primary big confirm-go"
        disabled={!agree || (needCal && !cal) || busy || !terms}
        onClick={async () => {
          setBusy(true);
          await onConfirm({ seq: p.seq, termsVersion: terms!.version, agreed: agree, ...(needCal ? { calendarConsentVersion: cal ? calendarDoc.version : "" } : {}) });
          setBusy(false);
        }}
      >
        이 일정으로 확정합니다
      </button>
      <details className="decline-box">
        <summary>이 날은 어려워요 (다른 날 요청)</summary>
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            const r = await onDecline(msg);
            setBusy(false);
            if (r.ok) setMsg("");
          }}
        >
          <label htmlFor="decline-msg">바라는 날이나 사정 (500자까지)</label>
          <textarea id="decline-msg" rows={3} maxLength={500} value={msg} onChange={(e) => setMsg(e.target.value)} placeholder="예: 12월 10일 오후면 좋겠어요" />
          <button type="submit" disabled={busy || msg.trim() === ""}>
            다른 날 요청 보내기
          </button>
        </form>
      </details>
    </section>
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

/** 봇이 내 [내 신청] 토큰 링크로 온 화면. 토큰만으로는 아무것도 보여 주지 않고, 원래 링크로 로그인한 뒤 연결한다 */
function KakaoEntryLoginCard({
  entryToken,
  remembered = null,
  privacyDoc,
  onLogin,
}: {
  entryToken: string;
  /** 이 기기에 기억한 신청. 있으면 링크를 넣지 않고 1탭으로 연결한다 (누르기 전에는 잇지 않는다) */
  remembered?: { refNo: string } | null;
  privacyDoc: ConsentDocs["privacy"];
  onLogin: (token: string, seenPrivacyVersion?: string) => Promise<{ ok: boolean; message: string; needConsent?: boolean }>;
}) {
  const [token, setToken] = useState("");
  const [msg, setMsg] = useState("");
  const [needConsent, setNeedConsent] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const submit = async (value: string) => {
    if (!value || busy) return;
    setBusy(true);
    try {
      const r = await onLogin(value, needConsent && agreed ? privacyDoc.version : undefined);
      setNeedConsent(Boolean(r.needConsent));
      setMsg(r.message);
    } catch {
      // '연결하는 중…' 에서 멈추지 않게: 실패를 알리고 다시 누를 수 있게 한다
      setMsg("지금은 연결하지 못했습니다. 잠시 뒤 다시 눌러 주세요. 계속 안 되면 채널의 [내 신청] 을 다시 눌러 주세요.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="estimate-card kakao-link" aria-labelledby="kakao-entry-title">
      <h2 id="kakao-entry-title">카카오톡 연결</h2>
      <p>채널의 [내 신청] 을 눌렀습니다. 신청할 때 받은 내 신청 링크(#t=…)를 넣고 로그인하면 자동으로 연결돼요.</p>
      <p>
        아직 신청서를 쓰지 않았다면{" "}
        <a href={`/apply#e=${encodeURIComponent(entryToken)}`}>신청서 작성</a> 으로 이어서 신청할 수 있어요.
      </p>
      {msg && <p className="muted">{msg}</p>}
      {remembered && (
        <button type="button" className="primary big" disabled={busy || (needConsent && !agreed)} onClick={() => void submit(REMEMBERED_TOKEN)}>
          {busy ? "연결하는 중…" : `이 기기의 신청 ${remembered.refNo} 와 연결`}
        </button>
      )}
      {needConsent && (
        <div className="consent-item kakao-consent">
          <p className="banner banner-warn" role="note">개인정보 동의 문구가 바뀌었습니다. 읽고 동의해 주세요.</p>
          <ConsentDocDetails doc={privacyDoc} />
          <label className="check">
            <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
            <span>{privacyDoc.checkboxLabel}</span>
          </label>
        </div>
      )}
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          await submit(token.trim());
        }}
      >
        <label htmlFor="kakao-entry-token">신청할 때 받은 내 신청 링크 (#t= 뒤의 값만 넣어도 됩니다)</label>
        <input
          id="kakao-entry-token"
          className="input"
          type="password"
          autoComplete="off"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          required
        />
        <button type="submit" className="primary" disabled={busy || (needConsent && !agreed)}>
          {busy ? "연결하는 중…" : "로그인하고 연결"}
        </button>
      </form>
    </section>
  );
}

/** 번호·연락처 복구: 쿠키가 없는 브라우저에서도 신청을 반드시 열 수 있게 한다 */
function RecoveryCard({ onOpen }: { onOpen: (refNo: string, contact: string) => Promise<{ ok: boolean; message: string }> }) {
  const [refNo, setRefNo] = useState("");
  const [contact, setContact] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <section className="estimate-card recovery-card" aria-labelledby="recovery-title">
      <h2 id="recovery-title">신청 번호로 열기</h2>
      <p>신청을 받았을 때 본 신청 번호와, 신청서에 넣은 카카오톡 ID 또는 전화번호를 넣어 주세요.</p>
      <form
        className="recovery-form"
        onSubmit={async (e) => {
          e.preventDefault();
          if (busy) return;
          setBusy(true);
          setMsg("");
          try {
            const r = await onOpen(refNo, contact);
            setMsg(r.message);
          } catch {
            setMsg("지금은 열지 못했습니다. 잠시 뒤 다시 시도해 주세요.");
          } finally {
            setBusy(false);
          }
        }}
      >
        <label htmlFor="recovery-ref">신청 번호</label>
        <input id="recovery-ref" className="input" inputMode="text" autoComplete="off" autoCapitalize="characters" spellCheck={false} placeholder="CC…" value={refNo} onChange={(e) => setRefNo(e.target.value)} required />
        <label htmlFor="recovery-contact">신청서의 카카오톡 ID 또는 전화번호</label>
        <input id="recovery-contact" className="input" type="text" autoComplete="off" spellCheck={false} value={contact} onChange={(e) => setContact(e.target.value)} required />
        <button className="primary" type="submit" disabled={busy}>
          {busy ? "여는 중…" : "내 신청 열기"}
        </button>
      </form>
      {msg && (
        <p className="muted" role="status">
          {msg}
        </p>
      )}
      <p className="muted">이 방법으로 열면 보기·견적 동의·배송일 확정만 할 수 있습니다. 내용 변경·취소는 받은 내 신청 링크나 카카오톡으로 해 주세요.</p>
    </section>
  );
}

/** 카카오톡 연결 예비: 6자리 코드를 받아 채널의 [신청 연결] 에 입력한다. 연결하면 채널에서 진행 상황을 볼 수 있다 */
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
