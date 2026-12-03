"use client";

import { addressNeedsMapWarning, parkingText } from "@/src/lib/delivery-routes/display";
import type { RouteCandidate } from "@/src/lib/delivery-routes/service";
import type { TimeSlot } from "@/src/lib/config";

/** 390px 에서는 신청 번호·이름·시간대·넣기만 먼저 보고, 주소·연락처는 접는다. */
export function CandidateRow({ candidate, timeSlots, onAdd }: { candidate: RouteCandidate; timeSlots: TimeSlot[]; onAdd: () => void }) {
  return (
    <div className="candidate-row">
      <div className="candidate-main">
        <span className="candidate-title">
          {candidate.refNo} {candidate.name}
        </span>
        <span className="candidate-slot">{timeSlots.find((s) => s.id === candidate.approvedTimeSlotId)?.short ?? "시간대 없음"}</span>
      </div>
      <details className="candidate-details">
        <summary>자세히</summary>
        <div className="candidate-extra">
          <p lang="ja">
            {[candidate.postalCode, candidate.addressJa, candidate.buildingNameJa, candidate.roomNumber].filter(Boolean).join(" ")}
          </p>
          {addressNeedsMapWarning(candidate.addressJa) && <strong className="slot-flag">지도에서 못 찾을 수 있음</strong>}
          <p>전화 {candidate.phone || "없음"} / 카톡 {candidate.kakaoId || "없음"}</p>
          <p>주차 {parkingText(candidate)}</p>
          <p>
            엘리베이터 {candidate.elevator ? "있음" : "없음"} / 오토록 {candidate.autoLock === "yes" ? "있음" : candidate.autoLock === "no" ? "없음" : "모름"}
          </p>
        </div>
      </details>
      <button type="button" onClick={onAdd}>
        넣기
      </button>
    </div>
  );
}
