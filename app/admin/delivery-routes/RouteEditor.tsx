"use client";

import { useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { TimeSlot } from "@/src/lib/config";
import { plannedWindows } from "@/src/lib/delivery-routes/eta";
import { stopNavigationUrl } from "@/src/lib/delivery-routes/maps";
import type { RouteCandidate, RouteDay, RouteNotice } from "@/src/lib/delivery-routes/service";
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

  const issueLink = async () => {
    if (!routeId) return;
    const r = await issueRouteDriverLink(routeId);
    setError(!r.ok);
    setMessage(r.message);
    if (r.ok && r.token) {
      setDriverUrl(`${publicOrigin}/driver/r/${r.token}`);
      router.refresh();
    }
  };

  const stopById = new Map(day.stops.map((s) => [s.id, s]));

  return (
    <>
      <section className="sheet route-toolbar" aria-labelledby="route-toolbar-title">
        <h2 id="route-toolbar-title">ルート作成</h2>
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
            <label htmlFor="route-team">チーム</label>
            <select id="route-team" value={teamId} onChange={(e) => setTeamId(e.target.value)}>
              {day.teams.length === 0 && <option value="">チームなし</option>}
              {day.teams.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.displayName}
                </option>
              ))}
            </select>
            <details className="team-add">
              <summary>チームを足す</summary>
              <div className="team-add-row">
                <input
                  value={teamName}
                  onChange={(e) => setTeamName(e.target.value)}
                  placeholder="例: チームA"
                  maxLength={80}
                  aria-label="新しいチームの名前"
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
                  足す
                </button>
              </div>
            </details>
          </div>
        )}
        <label className="route-travel" htmlFor="travel-minutes">
          移動のめやす（分）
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
          保存（version {routeVersion ?? "新規"} → {routeVersion === null ? 1 : routeVersion + 1}）
        </button>
        <p className={error ? "hint warn" : "hint"} role="status">
          {message || "上下ボタンで順番を変え、保存すると version が上がります。確定日・時間帯は自動で変えません。"}
        </p>
      </section>

      <section className="sheet route-board" aria-labelledby="route-board-title">
        <h2 id="route-board-title">ルートの中 {order.length} 軒</h2>
        {order.length === 0 && <p className="muted">下の「この日の申込」から足してください。</p>}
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
                  <span>{timeSlots.find((s) => s.id === app.approvedTimeSlotId)?.short ?? "時間帯なし"}</span>
                  {!saved?.eligibleForDriver && <strong className="slot-flag">外すべき軒</strong>}
                  {mismatch && <strong className="slot-flag">時間帯からずれる</strong>}
                </div>
                <div className="route-stop-grid">
                  <div>
                    <b>{app.name}</b>
                    <p>{[app.postalCode, app.addressJa, app.buildingNameJa, app.roomNumber].filter(Boolean).join(" ")}</p>
                    <p>電話 {app.phone || "なし"} / 카톡 {app.kakaoId || "なし"}</p>
                    <p>玄関番号 {app.doorCode || "なし"} / 部屋 {app.floor || "-"}</p>
                    <p>エレベーター {app.elevator ? "あり" : "なし"} / オートロック {app.autoLock === "yes" ? "あり" : app.autoLock === "no" ? "なし" : "不明"}</p>
                    <p>駐車 {app.parking || "不明"} {app.parkingNote}</p>
                  </div>
                  <div className="route-stop-tools">
                    <label htmlFor={`service-${id}`}>作業時間</label>
                    <input
                      id={`service-${id}`}
                      type="number"
                      min={1}
                      max={240}
                      value={service[id] ?? 60}
                      onChange={(e) => setService((prev) => ({ ...prev, [id]: Number(e.target.value) }))}
                    />
                    <p>
                      めやす {p?.start}〜{p?.end}
                    </p>
                    {saved && <span className="muted">保存時 {saved.plannedWindowStart}〜{saved.plannedWindowEnd}</span>}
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
                        外す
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
        <h2 id="candidate-title">この日の申込</h2>
        <p className="muted">確定した申込だけ。取り消し・ことわり・変更まちの行は出ません。</p>
        {day.candidates
          .filter((a) => !order.includes(a.id) && !a.assignedElsewhere)
          .map((a) => (
            <div key={a.id} className="candidate-row">
              <span>
                {a.refNo} {a.name} / {timeSlots.find((s) => s.id === a.approvedTimeSlotId)?.short ?? "時間帯なし"}
              </span>
              <button
                type="button"
                onClick={() => {
                  setOrder((prev) => [...prev, a.id]);
                  setService((prev) => ({ ...prev, [a.id]: prev[a.id] ?? 60 }));
                }}
              >
                入れる
              </button>
            </div>
          ))}
        {day.candidates.filter((a) => !order.includes(a.id) && !a.assignedElsewhere).length === 0 && (
          <p className="muted">外にある申込はありません。</p>
        )}
      </section>

      <section className="sheet driver-links" aria-labelledby="driver-link-title">
        <h2 id="driver-link-title">ドライバー用リンク</h2>
        {routeId ? (
          <>
            <button type="button" onClick={issueLink} disabled={!publicOrigin}>
              リンクを出す
            </button>
            {!publicOrigin && <p className="hint warn">PUBLIC_BASE_URL がないので、外で開くリンクは出しません。</p>}
            {driverUrl && (
              <p>
                <a href={driverUrl}>{driverUrl}</a>
              </p>
            )}
            <ul className="driver-link-list">
              {day.links.map((link) => (
                <li key={link.id}>
                  <span>
                    {link.revokedAt ? "取り消し" : "有効"} / 終わり {link.expiresAt.toLocaleString("ja-JP")}
                    {link.lastSeenAt ? ` / 開いた ${link.lastSeenAt.toLocaleString("ja-JP")}` : ""}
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
                      取り消す
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p className="muted">ルートを保存してから出せます。</p>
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
      <h2 id="route-notice-title">Kakao 文</h2>
      <p className="muted">順番・めやすが変わったお客だけ出ます。コピーして送ったら「보냄」を押してください。</p>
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
        {notice.slotMismatch && <strong className="slot-flag">時間帯からずれる</strong>}
        <button type="button" className="primary" onClick={copy}>
          {copied ? "コピーしました ✓" : "コピー"}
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
