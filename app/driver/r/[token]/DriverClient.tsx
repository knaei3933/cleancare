"use client";

import { useMemo, useState } from "react";
import type { TimeSlot } from "@/src/lib/config";
import { plannedWindows } from "@/src/lib/delivery-routes/eta";
import { displayAddress, routeOverviewUrl, stopNavigationUrl } from "@/src/lib/delivery-routes/maps";
import type { DriverRoute } from "@/src/lib/delivery-routes/service";
import { updateDriverStop } from "./actions";

export function DriverClient({ initial, token, timeSlots }: { initial: DriverRoute; token: string; timeSlots: TimeSlot[] }) {
  const [route, setRoute] = useState(initial);
  const [message, setMessage] = useState("");
  const [error, setError] = useState(false);
  const current = route.stops.find((s) => s.status === "pending" || s.status === "en_route");
  const planned = useMemo(
    () =>
      plannedWindows(
        route.stops.map((s) => ({ stopId: s.stopId, approvedTimeSlotId: s.approvedTimeSlotId, serviceMinutes: s.serviceMinutes })),
        timeSlots,
        { travelMinutes: route.travelMinutes },
      ),
    [route.stops, route.travelMinutes, timeSlots],
  );
  const groups = useMemo(() => {
    const am = route.stops.filter((s) => s.approvedTimeSlotId === "am");
    const pm = route.stops.filter((s) => s.approvedTimeSlotId === "pm");
    return [
      { id: "am", label: "午前", stops: am },
      { id: "pm", label: "午後", stops: pm },
    ].filter((g) => g.stops.length > 0);
  }, [route.stops]);

  const act = async (stopId: string, action: "arrived" | "advance" | "unavailable") => {
    setError(false);
    setMessage("");
    const r = await updateDriverStop({ token, stopId, action, routeVersion: route.version });
    setError(!r.ok);
    setMessage(r.message);
    if (!r.ok || !r.route) return;
    setRoute(r.route);
  };

  return (
    <main className="driver-page">
      <header className="driver-head">
        <p>{route.routeDate}</p>
        <h1>{route.teamName}</h1>
        <p className="muted">version {route.version}</p>
      </header>
      <p className={error ? "driver-status bad" : "driver-status"} role="status">
        {message || (current ? `つぎは ${current.position} 軒目 ${current.name}` : "すべて処理しました。")}
      </p>
      <ol className="driver-cards">
        {route.stops.map((stop) => {
          const p = planned.get(stop.stopId);
          const isCurrent = stop.stopId === current?.stopId;
          return (
            <li key={stop.stopId} className={`driver-card ${isCurrent ? "current" : ""} ${stop.status}`}>
              <div className="driver-card-head">
                <b>{stop.position} 軒目</b>
                <span className="driver-slot">{timeSlots.find((s) => s.id === stop.approvedTimeSlotId)?.short ?? "-"}</span>
                <span className="driver-state">{statusText(stop.status)}</span>
                {p?.slotMismatch && <strong className="driver-warn">約束の時間帯からずれる</strong>}
              </div>
              <h2>{stop.name}</h2>
              <p className="driver-address">{displayAddress(stop)}</p>
              <dl className="driver-facts">
                <div>
                  <dt>電話</dt>
                  <dd>{stop.phone || "なし"}</dd>
                </div>
                <div>
                  <dt>玄関番号</dt>
                  <dd>{stop.doorCode || "なし"}</dd>
                </div>
                <div>
                  <dt>部屋・階</dt>
                  <dd>{[stop.roomNumber, stop.floor].filter(Boolean).join(" / ") || "-"}</dd>
                </div>
                <div>
                  <dt>エレベーター</dt>
                  <dd>{stop.elevator ? "あり" : "なし"}</dd>
                </div>
                <div>
                  <dt>オートロック</dt>
                  <dd>{stop.autoLock === "yes" ? "あり" : stop.autoLock === "no" ? "なし" : "不明"}</dd>
                </div>
                <div>
                  <dt>駐車</dt>
                  <dd>{[stop.parking, stop.parkingNote].filter(Boolean).join(" / ") || "不明"}</dd>
                </div>
                <div>
                  <dt>めやす</dt>
                  <dd>
                    {p?.start}〜{p?.end}
                  </dd>
                </div>
              </dl>
              {isCurrent && (
                <div className="driver-actions">
                  <a className="big driver-nav" href={stopNavigationUrl(stop)} target="_blank" rel="noreferrer">
                    Google ナビ
                  </a>
                  <button className="big" type="button" onClick={() => act(stop.stopId, "arrived")}>
                    着いた
                  </button>
                  <button className="big primary" type="button" onClick={() => act(stop.stopId, "advance")}>
                    つぎへ
                  </button>
                  <button className="big bad" type="button" onClick={() => act(stop.stopId, "unavailable")}>
                    不在・入れない
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ol>
      <section className="driver-overview">
        <h2>午前・午後の全ルート</h2>
        {groups.map((group) => {
          const url = routeOverviewUrl(group.stops);
          return (
            <div key={group.id}>
              <p>
                {group.label} {group.stops.length} 軒
              </p>
              {url ? (
                <a className="big driver-overview-link" href={url} target="_blank" rel="noreferrer">
                  {group.label}のルートを開く
                </a>
              ) : (
                <p className="muted">中間地が 3 を超えるので、1 軒ずつ Google ナビを使ってください。</p>
              )}
            </div>
          );
        })}
      </section>
    </main>
  );
}

function statusText(status: DriverRoute["stops"][number]["status"]): string {
  switch (status) {
    case "pending":
      return "まち";
    case "en_route":
      return "いる";
    case "visited":
      return "終わり";
    case "skipped":
      return "入れない";
  }
}
