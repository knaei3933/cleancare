"use client";

import { useMemo, useState } from "react";
import type { TimeSlot } from "@/src/lib/config";
import { addressNeedsMapWarning, parkingText, stopOrderLabel } from "@/src/lib/delivery-routes/display";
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
      { id: "am", label: "오전", stops: am },
      { id: "pm", label: "오후", stops: pm },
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
        {message || (current ? `다음은 ${stopOrderLabel(current.position)} ${current.name}` : "모두 처리했습니다.")}
      </p>
      <ol className="driver-cards">
        {route.stops.map((stop) => {
          const p = planned.get(stop.stopId);
          const isCurrent = stop.stopId === current?.stopId;
          return (
            <li key={stop.stopId} className={`driver-card ${isCurrent ? "current" : ""} ${stop.status}`}>
              <div className="driver-card-head">
                <b>{stopOrderLabel(stop.position)}</b>
                <span className="driver-slot">{timeSlots.find((s) => s.id === stop.approvedTimeSlotId)?.short ?? "-"}</span>
                <span className="driver-state">{statusText(stop.status)}</span>
                {p?.slotMismatch && <strong className="driver-warn">약속한 시간대에서 어긋남</strong>}
              </div>
              <h2>{stop.name}</h2>
              <p className="driver-address" lang="ja">{displayAddress(stop)}</p>
              {addressNeedsMapWarning(stop.addressJa) && <strong className="driver-warn">지도에서 못 찾을 수 있음</strong>}
              <dl className="driver-facts">
                <div>
                  <dt>전화</dt>
                  <dd>{stop.phone || "없음"}</dd>
                </div>
                <div>
                  <dt>현관 비밀번호</dt>
                  <dd>{stop.doorCode || "없음"}</dd>
                </div>
                <div>
                  <dt>호실·층</dt>
                  <dd>{[stop.roomNumber, stop.floor].filter(Boolean).join(" / ") || "-"}</dd>
                </div>
                <div>
                  <dt>엘리베이터</dt>
                  <dd>{stop.elevator ? "있음" : "없음"}</dd>
                </div>
                <div>
                  <dt>오토록</dt>
                  <dd>{stop.autoLock === "yes" ? "있음" : stop.autoLock === "no" ? "없음" : "모름"}</dd>
                </div>
                <div>
                  <dt>주차</dt>
                  <dd>{parkingText(stop)}</dd>
                </div>
                <div>
                  <dt>도착 예정</dt>
                  <dd>
                    {p?.start}〜{p?.end}
                  </dd>
                </div>
              </dl>
              {isCurrent && (
                <div className="driver-actions">
                  <a className="big driver-nav" href={stopNavigationUrl(stop)} target="_blank" rel="noreferrer">
                    Google 내비
                  </a>
                  <button className="big" type="button" onClick={() => act(stop.stopId, "arrived")}>
                    도착
                  </button>
                  <button className="big primary" type="button" onClick={() => act(stop.stopId, "advance")}>
                    다음
                  </button>
                  <button className="big bad" type="button" onClick={() => act(stop.stopId, "unavailable")}>
                    부재·들어갈 수 없음
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ol>
      <section className="driver-overview">
        <h2>오전·오후 전체 루트</h2>
        {groups.map((group) => {
          const url = routeOverviewUrl(group.stops);
          return (
            <div key={group.id}>
              <p>
                {group.label} {group.stops.length}곳
              </p>
              {url ? (
                <a className="big driver-overview-link" href={url} target="_blank" rel="noreferrer">
                  {group.label} 루트 열기
                </a>
              ) : (
                <p className="muted">중간 지점이 3곳을 넘어서, 한 곳씩 Google 내비를 사용해 주세요.</p>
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
      return "대기";
    case "en_route":
      return "이동 중";
    case "visited":
      return "완료";
    case "skipped":
      return "들어갈 수 없음";
  }
}
