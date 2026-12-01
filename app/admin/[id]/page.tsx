import { notFound } from "next/navigation";
import { ctx, requireAdminOrRedirect } from "@/src/lib/server";
import { labelOf, loadOptions } from "@/src/lib/config";
import type { ApplicationData } from "@/src/lib/validation";
import { candidatesText, preferredSlotText, realEstateText } from "@/src/lib/display";
import type { DeliveryCandidate } from "@/src/lib/validation";
import { CANCEL_FEE_NOTICE } from "@/src/lib/cancel-fee";
import { AdminShell } from "../AdminShell";
import { CalendarBadge, StatusBadge } from "../StatusBadge";
import { ApprovePanel } from "./ApprovePanel";
import { ReissueLink } from "./ReissueLink";
import { customerLinkOrigin } from "@/src/lib/public-entry.mjs";
import { CancelRequestPanel, RejectPanel } from "./ClosePanel";
import { retryCalendar } from "../actions";

export const dynamic = "force-dynamic";

const FIELD_LABELS: Record<keyof ApplicationData, string> = {
  moveInDate: "입주일",
  name: "이름",
  postalCode: "우편번호",
  addressJa: "주소",
  buildingNameJa: "맨션",
  roomNumber: "호실",
  elevator: "엘리베이터",
  contact: "연락처",
  realEstateVia: "부동산 이용",
  realEstateAgency: "이용 부동산",
  residentsCount: "입주 인원",
  entryType: "입국 형태",
  serviceType: "서비스 종류",
  basicAppliances: "기본 가전",
  desiredAppliances: "희망 가전",
  extraAppliances: "추가 가전",
  rentalFurniture: "렌탈 가구",
  floorSheet: "바닥 보호 시트",
  bicycle: "자전거",
  otherExtras: "기타 추가",
  wantsDiscount: "할인 희망",
  wantsUpgrade: "용량 업 희망",
  rangeStart: "희망 시작일",
  rangeEnd: "희망 마지막 날",
  preferredTimeSlot: "희망 시간대",
  deliveryCandidates: "배송 후보일",
};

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
  link_reissued: "대표가 링크 재발급",
  calendar_error: "캘린더 반영 실패",
  note_changed: "대표가 메모를 고침",
  sheet_rejected: "시트에서 고친 것을 넣지 않음",
  time_slot_migrated: "예전 시간대를 옮김",
};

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
  const { svc } = await ctx();
  const app = await svc.getForAdmin(id);
  if (!app) notFound();
  const history = await svc.history(id);
  const wasUnseen = app.adminAttention;
  if (app.adminAttention) await svc.markSeen(id);
  const o = loadOptions();
  const d = app.data;
  const names = (ids: string[], list: { id: string; label: string }[]) => ids.map((x) => labelOf(list, x)).join(", ") || "없음";
  const yn = (b: boolean) => (b ? "있음" : "없음");
  const display = (k: keyof ApplicationData, v: unknown): string => {
    if (typeof v === "boolean") return v ? "예" : "아니요";
    if (k === "deliveryCandidates") return candidatesText((v as DeliveryCandidate[] | undefined) ?? [], o.timeSlots) || "(비움)";
    if (Array.isArray(v)) return names(v as string[], k === "basicAppliances" ? o.basicAppliances.options : o.desiredAppliances.options);
    if (k === "entryType") return labelOf(o.entryTypes, String(v));
    if (k === "serviceType") return labelOf(o.serviceTypes, String(v));
    if (k === "floorSheet") return labelOf(o.floorSheet, String(v));
    if (k === "realEstateVia") return v === "direct" ? "부동산 없이 직접" : v === "agency" ? "부동산을 통해" : "(비움)";
    if (k === "preferredTimeSlot") return v ? preferredSlotText(o.timeSlots, String(v)) : "(비움)";
    return String(v ?? "") || "(비움)";
  };
  const lastChange = [...history].reverse().find((h) => h.action === "changed");

  return (
    <AdminShell current="detail">
      <div className="detail-head">
        <StatusBadge app={app} />
        <CalendarBadge app={app} />
        {wasUnseen && <span className="new-flag">새 소식</span>}
      </div>
      <h1>{d.name}</h1>

      {app.status === "cancelled" && app.cancelledAt && (
        <div className="banner banner-error">
          <p>
            {app.approved
              ? `${fmt(app.cancelledAt)}에 취소를 승인했습니다. 캘린더 일정은 지웠습니다.`
              : `${fmt(app.cancelledAt)}에 고객이 승인 전에 직접 취소했습니다 (취소 수수료 없음).`}
          </p>
          {app.cancelFee && <p className="cancel-fee">{CANCEL_FEE_NOTICE.admin}</p>}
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
            <dt>연락처</dt>
            <dd>{d.contact}</dd>
            <dt>이용 부동산</dt>
            <dd>{realEstateText(d)}</dd>
            <dt>인원·입국 형태</dt>
            <dd>
              {d.residentsCount}명, {labelOf(o.entryTypes, d.entryType)}
            </dd>
            <dt>서비스 종류</dt>
            <dd>{labelOf(o.serviceTypes, d.serviceType)}</dd>
            <dt>기본 가전</dt>
            <dd>{names(d.basicAppliances, o.basicAppliances.options)}</dd>
            <dt>희망 가전</dt>
            <dd>{names(d.desiredAppliances, o.desiredAppliances.options)}</dd>
            <dt>추가 가전</dt>
            <dd>{d.extraAppliances || "-"}</dd>
            <dt>렌탈 가구</dt>
            <dd>{d.rentalFurniture || "-"}</dd>
            <dt>바닥 보호 시트</dt>
            <dd>{labelOf(o.floorSheet, d.floorSheet)}</dd>
            <dt>자전거</dt>
            <dd>{d.bicycle ? "O" : "X"}</dd>
            <dt>기타 추가</dt>
            <dd>{d.otherExtras || "-"}</dd>
            <dt>할인 희망</dt>
            <dd>{d.wantsDiscount ? "희망" : "아니요"}</dd>
            <dt>용량 업 희망</dt>
            <dd>{d.wantsUpgrade ? "희망" : "아니요"}</dd>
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
          </dl>
        </section>

        <aside className="side">
          {app.cancelRequested && app.cancelRequestedAt && (
            <CancelRequestPanel id={app.id} version={app.version} requestedAt={fmt(app.cancelRequestedAt)} hasEvent={!!app.approved} fee={app.cancelFee} />
          )}
          {app.status === "pending" && !app.cancelRequested ? (
            <ApprovePanel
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
                <p className="muted">{app.status === "pending" ? "아직 승인 전입니다." : "승인 전에 끝난 신청입니다."}</p>
              )}
              <p className="muted">
                희망 기간 {d.rangeStart} ~ {d.rangeEnd}
              </p>
            </section>
          )}

          {(app.status === "pending" || app.status === "approved") && (
            <RejectPanel id={app.id} version={app.version} hasEvent={!!app.approved} />
          )}

          {app.status !== "cancelled" && app.status !== "rejected" && <ReissueLink id={app.id} origin={customerLinkOrigin(process.env)} />}

          <section className="sheet">
            <h2>기록</h2>
            <ol className="history">
              {history.map((h, i) => (
                <li key={i}>
                  <time>{fmt(h.at)}</time> {ACTION_LABELS[h.action] ?? h.action}
                  {h.detail.via === "sheet" && <span className="muted"> (스프레드시트에서)</span>}
                  {h.action === "sheet_rejected" && typeof h.detail.column === "string" && <span className="muted"> ({h.detail.column})</span>}
                  {h.action === "approved" && typeof h.detail.deliveryDate === "string" && <span className="muted"> ({h.detail.deliveryDate})</span>}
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
