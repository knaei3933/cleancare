"use client";

import { useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { TimeSlot } from "@/src/lib/config";
import { addressNeedsMapWarning, parkingText, stopOrderLabel } from "@/src/lib/delivery-routes/display";
import { plannedWindows } from "@/src/lib/delivery-routes/eta";
import { stopNavigationUrl } from "@/src/lib/delivery-routes/maps";
import { DriverLinkReveal } from "@/src/lib/delivery-routes/link-reveal";
import type { RouteCandidate, RouteDay, RouteNotice } from "@/src/lib/delivery-routes/service";
import { CandidateRow } from "./CandidateRow";
import {
  createDeliveryTeam,
  issueRouteDriverLink,
  markRouteNoticeSent,
  revokeRouteDriverLink,
  saveDeliveryRoute,
} from "./actions";

type NoticeItem = RouteNotice & { text: string; slotMismatch: boolean };

export function RouteEditor({ day, timeSlots, noticeItems, publicOrigin }: { day: RouteDay; timeSlots: TimeSlot[]; noticeItems: NoticeItem[]; publicOrigin: string | null }) {
  const router = useRouter();
  const [routeVersion, setRouteVersion] = useState<number | null>(day.route?.version ?? null);
  const [routeId, setRouteId] = useState<string | null>(day.route?.id ?? null);
  const [teamId, setTeamId] = useState(day.route?.teamId ?? day.teams[0]?.id ?? "");
  const [order, setOrder] = useState<string[]>(day.stops.map((s) => s.id));
  const [service, setService] = useState<Record<string, number>>(Object.fromEntries(day.stops.map((s) => [s.id, s.serviceMinutes])));
  const [travel, setTravel] = useState(day.route?.travelMinutes ?? 30);
  const [teamName, setTeamName] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState(false);
  const [driverUrl, setDriverUrl] = useState<string | null>(null);
  const [confirmReissue, setConfirmReissue] = useState(false);
  const [issuing, setIssuing] = useState(false);

  const apps = useMemo(() => {
    const map = new Map<string, RouteCandidate>();
    for (const x of [...day.candidates, ...day.stops]) map.set(x.id, x);
    return map;
  }, [day.candidates, day.stops]);
  const planned = useMemo(
    () =>
      plannedWindows(
        order.map((id) => {
          const stop = day.stops.find((s) => s.id === id);
          return { stopId: id, approvedTimeSlotId: apps.get(id)?.approvedTimeSlotId ?? null, serviceMinutes: service[id] ?? 60 };
        }),
        timeSlots,
        { travelMinutes: travel },
      ),
    [apps, day.stops, order, service, timeSlots, travel],
  );

  const move = (index: number, delta: -1 | 1) => {
    const next = [...order];
    const to = index + delta;
    if (to < 0 || to >= next.length) return;
    [next[index], next[to]] = [next[to], next[index]];
    setOrder(next);
  };

  const save = async () => {
    setBusy(true);
    setError(false);
    setMessage("");
    const r = await saveDeliveryRoute({
      date: day.date,
      teamId,
      routeVersion,
      applicationIds: order,
      serviceMinutes: Object.fromEntries(order.map((id) => [id, service[id] ?? 60])),
      travelMinutes: travel,
    });
    setBusy(false);
    if (r.ok) {
      setMessage(r.message);
      setRouteVersion(r.version ?? null);
      router.refresh();
    } else {
      setError(true);
      setMessage(r.message);
      if (r.code === "VERSION_CONFLICT" || r.code === "NOT_FOUND" || r.code === "DUPLICATE") router.refresh();
    }
  };
  void busy;

  const issueLink = async (revokeExisting = false) => {
    if (!routeId) return;
    setConfirmReissue(false);
    setIssuing(true);
    try {
      const r = await issueRouteDriverLink(routeId, revokeExisting);
      setError(!r.ok);
      setMessage(r.message);
      if (r.ok && r.token) {
        setDriverUrl(`${publicOrigin}/driver/r/${r.token}`);
        router.refresh();
      }
    } finally {
      setIssuing(false);
    }
  };

  const requestIssueLink = () => {
    if (day.links.some((link) => !link.revokedAt)) setConfirmReissue(true);
    else void issueLink(false);
  };

  const stopById = new Map(day.stops.map((s) => [s.id, s]));

  return (
    <>
      <section className="sheet route-toolbar" aria-labelledby="route-toolbar-title">
        <h2 id="route-toolbar-title">루트 만들기</h2>
        {day.teams.length > 0 && (
          <div className="team-tabs">
            {day.teams.map((team) => (
              <button
                key={team.id}
                type="button"
                className={team.id === day.selectedTeamId ? "active" : undefined}
                onClick={() => router.push(`/admin/delivery-routes?date=${day.date}&team=${team.id}`)}
              >
                {team.displayName}
              </button>
            ))}
          </div>
        )}
        {!routeId && (
          <div className="route-team-row">
            <label htmlFor="route-team">팀</label>
            <select id="route-team" value={teamId} onChange={(e) => setTeamId(e.target.value)}>
              {day.teams.length === 0 && <option value="">팀 없음</option>}
              {day.teams.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.displayName}
                </option>
              ))}
            </select>
            <details className="team-add">
              <summary>팀 추가</summary>
              <div className="team-add-row">
                <input
                  value={teamName}
                  onChange={(e) => setTeamName(e.target.value)}
                  placeholder="예: A팀"
                  maxLength={80}
                  aria-label="새 팀 이름"
                />
                <button
                  type="button"
                  onClick={async () => {
                    const r = await createDeliveryTeam(teamName);
                    setError(!r.ok);
                    setMessage(r.message);
                    if (r.ok) {
                      setTeamName("");
                      router.refresh();
                    }
                  }}
                >
                  추가
                </button>
              </div>
            </details>
          </div>
        )}
        <label className="route-travel" htmlFor="travel-minutes">
          이동 예상 시간 (분)
          <input
            id="travel-minutes"
            type="number"
            min={0}
            max={240}
            value={travel}
            onChange={(e) => setTravel(Number(e.target.value))}
          />
        </label>
        <button className="primary route-save" type="button" onClick={save} disabled={!teamId || busy}>
          저장 (버전 {routeVersion ?? "새 루트"} → {routeVersion === null ? 1 : routeVersion + 1})
        </button>
        <p className={error ? "hint warn" : "hint"} role="status">
          {message || "위·아래 버튼으로 순서를 바꾸고 저장하면 버전이 올라갑니다. 확정일과 시간대는 자동으로 바꾸지 않습니다."}
        </p>
      </section>

      <section className="sheet route-board" aria-labelledby="route-board-title">
        <h2 id="route-board-title">루트 안 {order.length}곳</h2>
        {order.length === 0 && <p className="muted">아래 [이날 신청] 에서 추가해 주세요.</p>}
        <ol className="route-stops">
          {order.map((id, index) => {
            const app = apps.get(id);
            if (!app) return null;
            const saved = stopById.get(id);
            const p = planned.get(id);
            const mismatch = p?.slotMismatch ?? false;
            return (
              <li key={id} className="route-stop">
                <div className="route-stop-head">
                  <b>{index + 1}</b>
                  <span>{app.refNo}</span>
                  <span>{timeSlots.find((s) => s.id === app.approvedTimeSlotId)?.short ?? "시간대 없음"}</span>
                  {!saved?.eligibleForDriver && <strong className="slot-flag">기사 링크에서 빠질 곳</strong>}
                  {mismatch && <strong className="slot-flag">시간대에서 어긋남</strong>}
                </div>
                <div className="route-stop-grid">
                  <div>
                    <b>{app.name}</b>
                    <p lang="ja">{[app.postalCode, app.addressJa, app.buildingNameJa, app.roomNumber].filter(Boolean).join(" ")}</p>
                    {addressNeedsMapWarning(app.addressJa) && <strong className="slot-flag">지도에서 못 찾을 수 있음</strong>}
                    <p>전화 {app.phone || "없음"} / 카톡 {app.kakaoId || "없음"}</p>
                    <p>현관 비밀번호 {app.doorCode || "없음"} / 호실·층 {[app.roomNumber, app.floor].filter(Boolean).join(" / ") || "-"}</p>
                    <p>엘리베이터 {app.elevator ? "있음" : "없음"} / 오토록 {app.autoLock === "yes" ? "있음" : app.autoLock === "no" ? "없음" : "모름"}</p>
                    <p>주차 {parkingText(app)}</p>
                  </div>
                  <div className="route-stop-tools">
                    <label htmlFor={`service-${id}`}>작업 시간</label>
                    <input
                      id={`service-${id}`}
                      type="number"
                      min={1}
                      max={240}
                      value={service[id] ?? 60}
                      onChange={(e) => setService((prev) => ({ ...prev, [id]: Number(e.target.value) }))}
                    />
                    <p>
                      도착 예정 {p?.start}~{p?.end}
                    </p>
                    {saved && <span className="muted">저장할 때 {saved.plannedWindowStart}~{saved.plannedWindowEnd}</span>}
                    <div className="move-row">
                      <button type="button" onClick={() => move(index, -1)} disabled={index === 0}>
                        ↑
                      </button>
                      <button type="button" onClick={() => move(index, 1)} disabled={index === order.length - 1}>
                        ↓
                      </button>
                      <button
                        type="button"
                        className="danger"
                        onClick={() => setOrder((prev) => prev.filter((x) => x !== id))}
                      >
                        빼기
                      </button>
                    </div>
                  </div>
                </div>
              </li>
            );
          })}
        </ol>
      </section>

      <section className="sheet route-candidates" aria-labelledby="candidate-title">
        <h2 id="candidate-title">이날 신청</h2>
        <p className="muted">확정된 신청만 나옵니다. 취소·거절·변경 대기 중인 신청은 나오지 않습니다.</p>
        {day.candidates
          .filter((a) => !order.includes(a.id) && !a.assignedElsewhere)
          .map((a) => (
            <CandidateRow
              key={a.id}
              candidate={a}
              timeSlots={timeSlots}
              onAdd={() => {
                setOrder((prev) => [...prev, a.id]);
                setService((prev) => ({ ...prev, [a.id]: prev[a.id] ?? 60 }));
              }}
            />
          ))}
        {day.candidates.filter((a) => !order.includes(a.id) && !a.assignedElsewhere).length === 0 && (
          <p className="muted">추가할 신청이 없습니다.</p>
        )}
      </section>

      <section className="sheet driver-links" aria-labelledby="driver-link-title">
        <h2 id="driver-link-title">드라이버 링크</h2>
        {routeId ? (
          <>
            <button type="button" onClick={requestIssueLink} disabled={!publicOrigin || issuing}>
              링크 만들기
            </button>
            {!publicOrigin && <p className="hint warn">PUBLIC_BASE_URL 이 없어서 밖에서 열 링크를 만들지 않습니다.</p>}
            {confirmReissue && (
              <div className="driver-link-confirm" role="alertdialog" aria-modal="true" aria-labelledby="driver-link-confirm-title">
                <div className="driver-link-confirm-card">
                  <p id="driver-link-confirm-title" className="driver-link-confirm-title">
                    활성 링크를 취소하고 새 링크를 만들까요?
                  </p>
                  <p>지금 열려 있는 링크는 취소되고, 새 링크로 바뀝니다.</p>
                  <div className="driver-link-confirm-actions">
                    <button className="danger" type="button" onClick={() => void issueLink(true)}>
                      취소하고 새 링크 만들기
                    </button>
                    <button type="button" onClick={() => setConfirmReissue(false)}>
                      그만두기
                    </button>
                  </div>
                </div>
              </div>
            )}
            {driverUrl && <DriverLinkReveal url={driverUrl} />}
            <ul className="driver-link-list">
              {day.links.map((link) => (
                <li key={link.id}>
                  <span className="driver-link-meta">
                    <span>
                      {link.revokedAt ? "취소" : "활성"} / 만료 {link.expiresAt.toLocaleString("ja-JP")}
                    </span>
                    {link.lastSeenAt && <span>마지막 열람 {link.lastSeenAt.toLocaleString("ja-JP")}</span>}
                    {!link.revokedAt && <strong className="muted">URL 은 보안을 위해 다시 표시하지 않습니다</strong>}
                  </span>
                  {!link.revokedAt && (
                    <button
                      type="button"
                      onClick={async () => {
                        const r = await revokeRouteDriverLink(link.id);
                        setError(!r.ok);
                        setMessage(r.message);
                        if (r.ok) {
                          setDriverUrl(null);
                          router.refresh();
                        }
                      }}
                    >
                      취소
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p className="muted">루트를 저장한 뒤에 만들 수 있습니다.</p>
        )}
      </section>

      <KakaoNotices routeId={routeId} notices={noticeItems} />
    </>
  );
}

function KakaoNotices({ routeId, notices }: { routeId: string | null; notices: NoticeItem[] }) {
  const router = useRouter();
  if (!routeId || notices.length === 0) return null;
  return (
    <section className="sheet route-notices" aria-labelledby="route-notice-title">
      <h2 id="route-notice-title">카카오 문구</h2>
      <p className="muted">순서나 도착 예정이 바뀐 고객만 나옵니다. 복사해서 보낸 뒤 [보냄] 을 눌러 주세요.</p>
      {notices.map((n) => (
        <NoticeRow key={n.id} routeId={routeId} notice={n} onDone={() => router.refresh()} />
      ))}
    </section>
  );
}

function NoticeRow({ routeId, notice, onDone }: { routeId: string; notice: NoticeItem; onDone: () => void }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [copied, setCopied] = useState(false);
  const [sent, setSent] = useState(notice.status === "sent_manually");
  const copy = async () => {
    const ta = ref.current;
    if (!ta) return;
    ta.focus();
    ta.setSelectionRange(0, ta.value.length);
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    }
    if (!ok && navigator.clipboard && window.isSecureContext) {
      try {
        await navigator.clipboard.writeText(notice.text);
        ok = true;
      } catch {
        ok = false;
      }
    }
    setCopied(ok);
  };
  return (
    <div className="route-notice">
      <div className="route-notice-head">
        <b>
          {notice.refNo} {notice.name}
        </b>
        {notice.slotMismatch && <strong className="slot-flag">시간대에서 어긋남</strong>}
        <button type="button" className="primary" onClick={copy}>
          {copied ? "복사했습니다 ✓" : "복사"}
        </button>
        <button
          type="button"
          disabled={sent}
          onClick={async () => {
            const r = await markRouteNoticeSent(routeId, notice.id);
            if (r.ok) {
              setSent(true);
              onDone();
            }
          }}
        >
          {sent ? "보냄 ✓" : "보냄"}
        </button>
      </div>
      <textarea ref={ref} readOnly value={notice.text} rows={6} onFocus={(e) => e.currentTarget.select()} />
    </div>
  );
}
