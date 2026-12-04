import { notFound } from "next/navigation";
import { addonsText, groupCellText, type AddonPick } from "@/src/lib/addons";
import { ctx, requireAdminOrRedirect } from "@/src/lib/server";
import { labelOf, loadOptions } from "@/src/lib/config";
import type { ApplicationData } from "@/src/lib/validation";
import { autoLockText, candidatesText, preferredSlotText, realEstateText } from "@/src/lib/display";
import { FIELD_LABELS } from "@/src/lib/field-labels";
import type { DeliveryCandidate } from "@/src/lib/validation";
import { CANCEL_FEE_NOTICE, confirmedCancelFeeNotice, feeText, taxIncludedFee } from "@/src/lib/cancel-fee";
import { PARKING_LABEL } from "@/src/lib/validation";
import { PickupPanel } from "./PickupPanel";
import { loadTerms } from "@/src/lib/confirm-terms";
import { AdminShell } from "../AdminShell";
import { CalendarBadge, StatusBadge } from "../StatusBadge";
import { ApprovePanel } from "./ApprovePanel";
import { KakaoLinkPanel, type KakaoLinkCandidateView } from "./KakaoLinkPanel";
import { ReissueLink } from "./ReissueLink";
import { customerLinkOrigin } from "@/src/lib/public-entry.mjs";
import { CancelRequestPanel, RejectPanel } from "./ClosePanel";
import { retryCalendar } from "../actions";
import { EstimatePanel } from "./EstimatePanel";
import { estimateStage } from "@/src/lib/applications";
import { loadPrices, termChoicesFor, termLabelOf } from "@/src/lib/estimate";
import { FlowPanel } from "./FlowPanel";
import { NoticePanel } from "./NoticePanel";
import { noticesFor } from "@/src/lib/kakao-notice";
import { loadBank } from "@/src/lib/bank";
import { linkKeyFromEnv, signViewToken } from "@/src/lib/kakao-link";
import { customerOrigin } from "@/src/lib/server";
import { FLOW_LABEL } from "@/src/lib/flow";
import { todayIn } from "@/src/lib/dates";
import { kakaoMatchHint, nextActionFor } from "@/src/lib/admin-actions";
import { recentKakaoCandidates } from "@/src/lib/kakao-candidates";

export const dynamic = "force-dynamic";

const ACTION_LABELS: Record<string, string> = {
  created: "고객이 신청",
  changed: "고객이 변경",
  cancelled: "고객이 취소",
  cancelled_by_customer: "고객이 승인 전에 직접 취소 (수수료 없음)",
  cancel_requested: "고객이 취소 요청",
  cancel_withdrawn: "고객이 취소 요청을 거둠",
  cancel_approved: "대표가 취소 승인",
  rejected: "대표가 거절",
  approved: "대표가 승인",
  date_proposed: "대표가 배송일을 골라 고객에게 확정 요청",
  customer_confirmed: "고객이 배송일을 확정 (취소·변경 조건 동의)",
  proposal_declined: "고객이 다른 날을 요청",
  pickup_date_set: "대표가 회수일을 고침",
  link_reissued: "대표가 링크 재발급",
  calendar_error: "캘린더 반영 실패",
  note_changed: "대표가 메모를 고침",
  sheet_rejected: "시트에서 고친 것을 넣지 않음",
  time_slot_migrated: "예전 시간대를 옮김",
  estimate_issued: "대표가 견적을 보냄",
  estimate_agreed: "고객이 견적에 동의",
  estimate_stale: "고객 변경으로 견적을 다시 봐야 함",
  estimate_inquiry: "고객이 견적에 문의",
  payment_confirmed: "대표가 입금 확인",
  delivered: "대표가 납품 완료",
  completed: "대표가 거래 완료",
  refunded: "대표가 환불 완료",
  kakao_linked: "카카오톡과 연결",
  kakao_unlinked: "카카오톡 연결 해제",
  kakao_agree_reply: "카카오톡에서 동의 답을 보냄",
  kakao_human_requested: "손님이 사람을 찾고 있습니다",
  consent_renewed: "고객이 개인정보 동의를 새 판으로 다시 함",
  rental_end_chosen: "고객이 렌탈 종료 방법을 고름",
  rental_end_approved: "대표가 렌탈 종료 선택을 확정",
  rental_end_declined: "대표가 종료 선택을 되돌림 (고객이 다시 선택)",
  rental_end_contacted: "대표가 종료 알림 문구를 보냄",
  rental_end_contact_cleared: "대표가 종료 알림 기록을 지움",
};

const LINK_VIA_LABELS: Record<string, string> = {
  apply_link: "신청 링크",
  link_code: "6자리 코드",
  signed_entry: "서명 자동연결",
  admin: "대표 연결",
};

/** 안내 문구의 보기 링크의 기한: 오늘(UTC)의 시작 + 8일 → 같은 날에 다시 열어도 같은 링크 (복사한 뒤 새로고침해도 그대로) */
function noticeExpiry(now: Date): Date {
  const day = 24 * 3600_000;
  return new Date(Math.floor(now.getTime() / day) * day + 8 * day);
}

/** 일본 시간 YYYY-MM-DD HH:mm (서버의 ICU 언어 데이터에 기대지 않음) */
const fmt = (d: Date) => {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(d)
      .map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
};

export default async function AdminDetail({ params }: { params: Promise<{ id: string }> }) {
  await requireAdminOrRedirect();
  const { id } = await params;
  const { svc, db } = await ctx();
  const app = await svc.getForAdmin(id);
  if (!app) notFound();
  const [draft, prices, inquiries, bank, terms, linkRows, sightingRows] = await Promise.all([
    svc.draftEstimateFor(id),
    loadPrices(db),
    svc.estimateInquiries(id),
    loadBank(db),
    loadTerms(db),
    db.query<{ linked_at: Date; linked_via: string }>("select linked_at, linked_via from kakao_links where application_id = $1", [id]),
    recentKakaoCandidates(db, id, new Date()),
  ]);
  const stage = estimateStage(app);
  const history = await svc.history(id);
  const wasUnseen = app.adminAttention;
  if (app.adminAttention) await svc.markSeen(id);
  const o = loadOptions();
  const d = app.data;
  // 견적의 렌탈 기간: 신청의 기간 하나 (예전 신청은 모든 기간에서 고른다)
  const termChoice = termChoicesFor(d.rentalTerm, o, prices);
  const now = new Date();
  const today = todayIn(o.delivery.timeZone, now);
  const linkKey = linkKeyFromEnv(process.env).key;
  const origin = customerOrigin();
  const noticeUrl = linkKey && origin && app.refNo ? `${origin}/my#v=${signViewToken(linkKey, app.refNo, app.accessEpoch, noticeExpiry(now))}` : null;
  const notices = noticesFor(app, { bank, viewUrl: noticeUrl, options: o, today, cancelFeeYen: terms.cancelFeeYen, feeTaxExcluded: terms.feeTaxExcluded });
  // 확정할 때 동의한 수수료 (예전에 대표가 승인만 한 신청은 null → 금액은 대표가 정한다)
  const ct = app.confirmTerms;
  // 실제로 받는 수수료 (세금 별도로 동의했으면 세금을 더한 금액). 취소 승인 칸의 처음 값
  const agreedFee = ct ? taxIncludedFee(ct.cancelFeeYen, ct.feeTaxExcluded, prices.taxRatePercent) : null;
  const feeNotice = ct ? confirmedCancelFeeNotice(ct.cancelFeeYen, ct.feeTaxExcluded, agreedFee!).admin : CANCEL_FEE_NOTICE.admin;
  const proposal = app.proposal;
  const fitText = (f: string) => (f === "outside" ? "고객의 후보일이 아닌 날" : f === "date_only" ? "후보일이지만 다른 시간대" : f === "in" ? "고객의 후보 그대로" : "후보일이 없는 예전 신청");
  const canReschedule = app.status === "approved" && !app.cancelRequested && !app.deliveredAt;
  const overdue = app.stage === "payment_awaiting" && !!app.payment.dueDate && app.payment.dueDate < today;
  const inFlow = app.payment.status !== "none" || app.deliveredAt !== null || app.status === "completed";
  const names = (ids: string[], list: { id: string; label: string }[]) => ids.map((x) => labelOf(list, x)).join(", ") || "없음";
  const yn = (b: boolean) => (b ? "있음" : "없음");
  const display = (k: keyof ApplicationData, v: unknown): string => {
    if (typeof v === "boolean") return v ? "예" : "아니요";
    if (k === "addons") return addonsText((v as AddonPick[] | undefined) ?? [], o) || "(없음)";
    if (k === "deliveryCandidates") return candidatesText((v as DeliveryCandidate[] | undefined) ?? [], o.timeSlots) || "(비움)";
    if (Array.isArray(v)) return names(v as string[], k === "basicAppliances" ? o.basicAppliances.options : o.desiredAppliances.options);
    if (k === "entryType") return labelOf(o.entryTypes, String(v));
    if (k === "serviceType") return labelOf(o.serviceTypes, String(v));
    if (k === "rentalTerm") return v ? termLabelOf(o, String(v)) : "(비움)";
    if (k === "floorSheet") return labelOf(o.floorSheet, String(v));
    if (k === "autoLock") return autoLockText(String(v ?? "")) || "(비움)";
    if (k === "realEstateVia") return v === "direct" ? "부동산 없이 직접" : v === "agency" ? "부동산을 통해" : "(비움)";
    if (k === "preferredTimeSlot") return v ? preferredSlotText(o.timeSlots, String(v)) : "(비움)";
    return String(v ?? "") || "(비움)";
  };
  const lastChange = [...history].reverse().find((h) => h.action === "changed");
  const linked = linkRows[0] ?? null;
  const kakaoCandidates: KakaoLinkCandidateView[] = sightingRows.map((v) => ({
    displayToken: v.displayToken,
    summary: v.summary,
    lastSeenLabel: fmt(v.lastSeenAt),
  }));
  const nextAction = nextActionFor({ ...app, overdue });

  return (
    <AdminShell current="detail">
      <section className="sheet summary-head" aria-labelledby="summary-title">
        <div className="detail-head">
          <StatusBadge app={app} />
          <CalendarBadge app={app} />
          {wasUnseen && <span className="new-flag">새 소식</span>}
          <span className="ref-chip">{app.refNo}</span>
          <span className="muted">{FLOW_LABEL[app.stage]}</span>
        </div>
        <h1 id="summary-title">{d.name}</h1>
        <dl className="summary-grid">
          <dt>다음 행동</dt>
          <dd>
            <b>{nextAction}</b>
          </dd>
          <dt>전화번호</dt>
          <dd>{d.phone || "-"}</dd>
          <dt>카카오톡 ID (고객 입력)</dt>
          <dd>{d.kakaoId || "-"}</dd>
          <dt>카카오 연결</dt>
          <dd>
            {app.kakaoLinked ? (
              <span className="cal cal-ok">
                연결됨{linked ? ` · ${LINK_VIA_LABELS[linked.linked_via] ?? linked.linked_via} ${fmt(linked.linked_at)}` : ""}
              </span>
            ) : (
              <span className="cal cal-warn">연결되어 있지 않음</span>
            )}
          </dd>
          <dt>카카오 확인</dt>
          <dd>{kakaoMatchHint(app)}</dd>
        </dl>
      </section>
      {overdue && (
        <div className="banner banner-error overdue-banner" role="alert">
          <p>
            입금 기한({app.payment.dueDate})이 지났습니다. 고객에게 연락해 주세요 (자동으로 취소하지 않습니다).
          </p>
        </div>
      )}

      {app.status === "cancelled" && app.cancelledAt && (
        <div className="banner banner-error">
          <p>
            {app.approved
              ? `${fmt(app.cancelledAt)}에 취소를 승인했습니다. 캘린더 일정은 지웠습니다.`
              : `${fmt(app.cancelledAt)}에 고객이 승인 전에 직접 취소했습니다 (취소 수수료 없음).`}
          </p>
          {app.cancelFee && <p className="cancel-fee">{ct ? `확정 후의 취소 (동의한 수수료 ${feeText(ct.cancelFeeYen, ct.feeTaxExcluded)}, 받은 수수료 ${(app.cancelFeeAmount ?? 0).toLocaleString("ja-JP")}엔 (세금 포함))` : CANCEL_FEE_NOTICE.admin}</p>}
        </div>
      )}
      {app.status === "rejected" && (
        <div className="banner banner-error">
          <p>{app.rejectedAt ? `${fmt(app.rejectedAt)}에 ` : ""}거절했습니다.{app.approved ? " 캘린더 일정은 지웠습니다." : ""} 고객 링크 화면에 보이는 이유:</p>
          <blockquote>{app.rejectComment}</blockquote>
        </div>
      )}
      {app.changeRequested && lastChange && (
        <div className="banner banner-warn">
          <p>
            고객이 승인 후 내용을 바꿨습니다 ({fmt(lastChange.at)}). 캘린더 일정에는 &lsquo;변경 요청&rsquo; 표시를 붙였습니다. 바뀐 곳을 보고 다시 승인해
            주세요.
          </p>
          <ul className="changes">
            {Object.entries(lastChange.detail.changes ?? {}).map(([k, c]) => (
              <li key={k}>
                <b>{FIELD_LABELS[k as keyof ApplicationData] ?? k}</b> {display(k as keyof ApplicationData, c.from)} → {display(k as keyof ApplicationData, c.to)}
              </li>
            ))}
          </ul>
        </div>
      )}
      {proposal && (
        <div className={`banner ${proposal.declined ? "banner-error" : "banner-warn"} proposal-state`} role="status">
          {proposal.declined ? (
            <>
              <p>
                고객이 고른 날({proposal.deliveryDate} {labelOf(o.timeSlots, proposal.timeSlotId)})을 받지 않고 다른 날을 요청했습니다 ({fmt(proposal.declined.at)}). 아래에서 다시 골라 주세요.
              </p>
              <blockquote className="pre">{proposal.declined.message}</blockquote>
            </>
          ) : (
            <p>
              고객 확정 대기: {proposal.deliveryDate} {labelOf(o.timeSlots, proposal.timeSlotId)} ({fitText(proposal.fit)}). 고객이 내 신청 화면에서 확정하기 전에는
              {app.approved ? " 지금 확정된 일정이 그대로이고 새 날은 캘린더에 들어가지 않습니다." : " 캘린더에 들어가지 않고 입금 안내도 나가지 않습니다."}
            </p>
          )}
        </div>
      )}
      {app.calendarStatus === "error" && (
        <form action={retryCalendar} className="banner banner-error">
          <input type="hidden" name="id" value={app.id} />
          <p>캘린더에 반영하지 못했습니다 (코드 {app.calendarError}). 연결을 확인한 뒤 다시 시도해 주세요.</p>
          <button type="submit">캘린더 다시 반영</button>
        </form>
      )}

      <div className="detail-grid">
        <section className="sheet">
          <h2>신청 내용</h2>
          <dl>
            <dt>입주일</dt>
            <dd>{d.moveInDate}</dd>
            <dt>주소</dt>
            <dd lang="ja">
              {d.postalCode && (
                <>
                  〒{d.postalCode}
                  <br />
                </>
              )}
              {d.addressJa}
              <br />
              {d.buildingNameJa} {d.roomNumber}
            </dd>
            <dt>엘리베이터</dt>
            <dd>{yn(d.elevator)}</dd>
            <dt>층</dt>
            <dd>{d.floor || <span className="muted">(비움)</span>}</dd>
            <dt>현관 비밀번호</dt>
            <dd className="door-code">{d.doorCode || <span className="muted">(비움)</span>}</dd>
            <dt>주차</dt>
            <dd>{[d.parking ? PARKING_LABEL[d.parking] : "", d.parkingNote].filter(Boolean).join(" · ") || <span className="muted">(비움)</span>}</dd>
            <dt>오토록</dt>
            <dd>{autoLockText(d.autoLock) || <span className="muted">(예전 신청: 묻지 않음)</span>}</dd>
            <dt>카카오톡 ID</dt>
            <dd>{d.kakaoId || <span className="muted">(예전 신청: 없음)</span>}</dd>
            <dt>전화번호</dt>
            <dd>{d.phone || "-"}</dd>
            {d.contact && (
              <>
                <dt>연락처 (예전)</dt>
                <dd>{d.contact}</dd>
              </>
            )}
            <dt>이용 부동산</dt>
            <dd>{realEstateText(d)}</dd>
            <dt>인원·입국 형태</dt>
            <dd>
              {d.residentsCount}명, {labelOf(o.entryTypes, d.entryType)}
            </dd>
            <dt>서비스 종류</dt>
            <dd>{labelOf(o.serviceTypes, d.serviceType)}</dd>
            <dt>렌탈 기간</dt>
            <dd>{d.rentalTerm ? termLabelOf(o, d.rentalTerm) : <span className="muted">기록 없음 (예전 신청)</span>}</dd>
            <dt>기본 가전</dt>
            <dd>{names(d.basicAppliances, o.basicAppliances.options)}</dd>
            <dt>희망 가전</dt>
            <dd>{names(d.desiredAppliances, o.desiredAppliances.options)}</dd>
            <dt>추가 가전</dt>
            <dd>{groupCellText(d, o, "extraAppliances") || "-"}</dd>
            <dt>렌탈 가구</dt>
            <dd>{groupCellText(d, o, "rentalFurniture") || "-"}</dd>
            <dt>바닥 보호 시트</dt>
            <dd>{labelOf(o.floorSheet, d.floorSheet)}</dd>
            <dt>자전거</dt>
            <dd>{d.bicycle ? "O" : "X"}</dd>
            <dt>기타 추가</dt>
            <dd>{d.otherExtras || "-"}</dd>
            <dt>할인 희망</dt>
            <dd>{d.wantsDiscount ? "희망" : "아니요"}</dd>
            <dt>용량 업 희망</dt>
            <dd>{d.wantsUpgrade ? "희망 (유료)" : "아니요"}</dd>
            <dt>배송 희망 기간</dt>
            <dd>
              {d.rangeStart} ~ {d.rangeEnd}
              {d.preferredTimeSlot && `, ${preferredSlotText(o.timeSlots, d.preferredTimeSlot)}`}
            </dd>
            <dt>배송 후보일</dt>
            <dd>
              {d.deliveryCandidates.length > 0 ? (
                <ul className="cand-text">
                  {d.deliveryCandidates.map((c) => (
                    <li key={c.date}>{candidatesText([c], o.timeSlots)}</li>
                  ))}
                </ul>
              ) : (
                "(없음 — 후보일을 받기 전의 신청)"
              )}
            </dd>
            <dt>동의 ① 개인정보</dt>
            <dd>{app.consent.privacy ? `${fmt(app.consent.privacy.at)} · ${app.consent.privacy.version}` : "기록 없음 (동의를 나누기 전 신청)"}</dd>
            <dt>동의 ② Google 캘린더</dt>
            <dd>{app.consent.calendar ? `${fmt(app.consent.calendar.at)} · ${app.consent.calendar.version}` : "기록 없음 (동의를 나누기 전 신청)"}</dd>
            <dt>③ 취소·변경 조건 (확정)</dt>
            <dd>
              {app.confirmTerms ? (
                <>
                  {fmt(app.confirmTerms.at)} · {app.confirmTerms.version}
                  <ul className="terms-agreed">
                    {app.confirmTerms.items.map((t) => (
                      <li key={t}>{t}</li>
                    ))}
                  </ul>
                </>
              ) : app.status === "approved" || app.approved ? (
                "기록 없음 (고객 확정 전의 흐름에서 대표가 승인한 신청: 확정으로 봅니다)"
              ) : (
                "아직 확정 전"
              )}
            </dd>
          </dl>
        </section>
        <aside className="side">
          <KakaoLinkPanel id={app.id} linked={app.kakaoLinked} available={linkKey !== null} candidates={kakaoCandidates} />
          {app.cancelRequested && app.cancelRequestedAt && (
            <CancelRequestPanel
              id={app.id}
              version={app.version}
              requestedAt={fmt(app.cancelRequestedAt)}
              hasEvent={!!app.approved}
              fee={app.cancelFee}
              feeNotice={feeNotice}
              agreedFee={agreedFee}
              paid={app.payment.status === "confirmed" ? (app.payment.paid?.amount ?? 0) : null}
            />
          )}
          <NoticePanel notices={notices} />
          {inFlow && (
            <FlowPanel
              id={app.id}
              version={app.version}
              stage={app.stage}
              stageLabel={FLOW_LABEL[app.stage]}
              refNo={app.refNo}
              amount={app.payment.amount}
              dueDate={app.payment.dueDate}
              overdue={overdue}
              today={today}
              paid={app.payment.paid ? { amount: app.payment.paid.amount, on: app.payment.paid.on, note: app.payment.paid.note } : null}
              refundAmount={app.payment.refundAmount}
              refundPending={app.payment.status === "refund_pending"}
              cancelRequested={app.cancelRequested}
            />
          )}
          {(app.estimate || (app.status === "pending" && !app.cancelRequested)) && draft && (
            <EstimatePanel
              id={app.id}
              current={
                app.estimate && stage !== "none"
                  ? {
                      version: app.estimate.version,
                      tier: app.estimate.tier,
                      lines: app.estimate.lines,
                      taxRate: app.estimate.taxRate,
                      subtotal: app.estimate.subtotal,
                      tax: app.estimate.tax,
                      total: app.estimate.total,
                      stage,
                      issuedAt: fmt(app.estimate.issuedAt),
                      agreedAt: app.estimate.agreedAt ? fmt(app.estimate.agreedAt) : null,
                    }
                  : null
              }
              draft={draft}
              terms={termChoice.choices}
              appTermId={termChoice.appTermId}
              term={d.rentalTerm ? termLabelOf(o, d.rentalTerm) : ""}
              canEdit={app.status === "pending" && !app.cancelRequested}
              optional={stage === "none"}
              inquiries={inquiries.map((q) => ({ at: fmt(q.at), estimateVersion: q.estimateVersion, message: q.message }))}
            />
          )}
          {app.status === "pending" && !app.cancelRequested ? (
            <ApprovePanel
              proposal={proposal}
              blocked={
                stage === "draft"
                  ? "견적을 먼저 보내 주세요. 고객이 견적에 동의해야 승인할 수 있습니다."
                  : stage === "awaiting"
                    ? "고객이 아직 견적에 동의하지 않았습니다. 동의하면 승인할 수 있습니다."
                    : undefined
              }
              estimateDefaults={
                app.estimate && stage === "agreed"
                  ? { discount: app.estimate.tier === "affiliate_review", upgrade: app.estimate.lines.some((l) => l.label.startsWith("용량 업") && l.amount > 0) }
                  : undefined
              }
              id={app.id}
              version={app.version}
              rangeStart={d.rangeStart}
              rangeEnd={d.rangeEnd}
              moveInDate={d.moveInDate}
              timeSlots={o.timeSlots}
              wantsDiscount={d.wantsDiscount}
              wantsUpgrade={d.wantsUpgrade}
              discountLabel={o.discountLabel}
              upgradeLabel={o.upgradeLabel}
              minDays={o.delivery.minRangeDays}
              maxDays={o.delivery.maxRangeDays}
              previous={app.approved ? { ...app.approved } : null}
              preferredTimeSlot={d.preferredTimeSlot}
              candidates={d.deliveryCandidates}
              adminNote={app.adminNote}
            />
          ) : (
            <section className="sheet">
              <h2>배송</h2>
              {app.approved ? (
                <dl>
                  <dt>배송일</dt>
                  <dd>
                    {app.approved.deliveryDate} {labelOf(o.timeSlots, app.approved.timeSlotId)}
                  </dd>
                  <dt>할인</dt>
                  <dd>{app.approved.discountApplied ? "적용" : "미적용"}</dd>
                  <dt>용량 업</dt>
                  <dd>{app.approved.upgradeApplied ? "적용" : "미적용"}</dd>
                  {app.adminNote && (
                    <>
                      <dt>메모</dt>
                      <dd className="pre">{app.adminNote}</dd>
                    </>
                  )}
                </dl>
              ) : (
                <p className="muted">{app.status === "pending" ? "아직 확정 전입니다." : "확정 전에 끝난 신청입니다."}</p>
              )}
              <p className="muted">
                희망 기간 {d.rangeStart} ~ {d.rangeEnd}
                {app.customerConfirmedAt ? ` · 고객 확정 ${fmt(app.customerConfirmedAt)}` : ""}
              </p>
            </section>
          )}
          {canReschedule && (
            <details className="sheet reschedule-box" open={!!proposal}>
              <summary>배송일 바꾸기 (고객 확정 필요)</summary>
              <ApprovePanel
                mode="reschedule"
                proposal={proposal}
                id={app.id}
                version={app.version}
                rangeStart={d.rangeStart}
                rangeEnd={d.rangeEnd}
                moveInDate={d.moveInDate}
                timeSlots={o.timeSlots}
                wantsDiscount={d.wantsDiscount}
                wantsUpgrade={d.wantsUpgrade}
                discountLabel={o.discountLabel}
                upgradeLabel={o.upgradeLabel}
                minDays={o.delivery.minRangeDays}
                maxDays={o.delivery.maxRangeDays}
                previous={app.approved ? { ...app.approved } : null}
                preferredTimeSlot={d.preferredTimeSlot}
                candidates={d.deliveryCandidates}
                adminNote={app.adminNote}
              />
            </details>
          )}

          {app.status !== "cancelled" && app.status !== "rejected" && (
            <PickupPanel
              id={app.id}
              version={app.version}
              manual={app.pickup?.manual ? app.pickup.date : ""}
              estimate={app.pickup && !app.pickup.manual ? app.pickup.date : null}
              deliveryDate={app.approved?.deliveryDate ?? null}
            />
          )}

          {(app.status === "pending" || app.status === "approved") && !app.deliveredAt && (
            <RejectPanel id={app.id} version={app.version} hasEvent={!!app.approved} />
          )}

          {app.status !== "cancelled" && app.status !== "rejected" && app.status !== "completed" && <ReissueLink id={app.id} origin={customerLinkOrigin(process.env)} />}

          <section className="sheet">
            <h2>기록</h2>
            <ol className="history">
              {history.map((h, i) => (
                <li key={i}>
                  <time>{fmt(h.at)}</time> {ACTION_LABELS[h.action] ?? h.action}
                  {h.detail.via === "sheet" && <span className="muted"> (스프레드시트에서)</span>}
                  {h.action === "sheet_rejected" && typeof h.detail.column === "string" && <span className="muted"> ({h.detail.column})</span>}
                  {(h.action === "approved" || h.action === "date_proposed" || h.action === "customer_confirmed") && typeof h.detail.deliveryDate === "string" && (
                    <span className="muted"> ({h.detail.deliveryDate})</span>
                  )}
                  {h.detail.changes && (
                    <span className="muted"> ({Object.keys(h.detail.changes).map((k) => FIELD_LABELS[k as keyof ApplicationData] ?? k).join(", ")})</span>
                  )}
                </li>
              ))}
            </ol>
          </section>
        </aside>
      </div>
    </AdminShell>
  );
}
