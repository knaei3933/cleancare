"use client";

import { useState } from "react";
import { linkKakaoFromSighting, unlinkKakaoAsAdmin } from "../actions";

export type KakaoLinkCandidateView = {
  displayToken: string;
  summary: string;
  lastSeenLabel: string;
};

/** 대표가 상담 원문 대신 최소 모양만 보고 한 번에 연결/해제하는 칸 */
export function KakaoLinkPanel({
  id,
  linked,
  available,
  candidates,
}: {
  id: string;
  linked: boolean;
  available: boolean;
  candidates: KakaoLinkCandidateView[];
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [askingUnlink, setAskingUnlink] = useState(false);

  const run = async (fn: () => Promise<{ ok: boolean; message: string }>) => {
    if (busy) return;
    setBusy(true);
    setMessage("");
    try {
      const r = await fn();
      setMessage(r.message);
      if (r.ok && linked) setAskingUnlink(false);
    } catch {
      setMessage("지금은 처리할 수 없습니다. 새로고침해 주세요.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="sheet kakao-admin-link" aria-labelledby="kakao-admin-link-title">
      <h2 id="kakao-admin-link-title">카카오 연결</h2>
      {!available ? (
        <p className="muted">카카오 연결 설정이 꺼져 있어 지금은 연결할 수 없습니다.</p>
      ) : linked ? (
        askingUnlink ? (
          <div className="confirm">
            <p>이 신청의 카카오톡 연결을 해제할까요? 고객은 채널에서 진행 상황을 다시 볼 수 없습니다.</p>
            <div className="actions">
              <button type="button" className="danger" disabled={busy} onClick={() => run(() => unlinkKakaoAsAdmin(id))}>
                해제합니다
              </button>
              <button type="button" disabled={busy} onClick={() => setAskingUnlink(false)}>
                그만두기
              </button>
            </div>
          </div>
        ) : (
          <>
            <p className="muted">이 신청은 카카오톡과 연결되어 있습니다.</p>
            <button type="button" disabled={busy} onClick={() => setAskingUnlink(true)}>
              연결 해제
            </button>
          </>
        )
      ) : (
        <>
          <p className="muted">최근 14일의 미연결 상담만 보입니다. 문의 내용은 원문 대신 최소 모형으로 표시합니다.</p>
          {candidates.length === 0 ? (
            <p className="muted">아직 고를 수 있는 최근 상담이 없습니다.</p>
          ) : (
            <ul className="kakao-candidates">
              {candidates.map((c) => (
                <li key={c.displayToken}>
                  <div>
                    <b>{c.lastSeenLabel}</b>
                    <span>{c.summary}</span>
                  </div>
                  <button
                    type="button"
                    className="primary"
                    disabled={busy}
                    onClick={() => run(() => linkKakaoFromSighting(id, c.displayToken))}
                  >
                    연결
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      <p aria-live="polite" className={message ? "muted" : "visually-hidden"}>
        {message}
      </p>
    </section>
  );
}
