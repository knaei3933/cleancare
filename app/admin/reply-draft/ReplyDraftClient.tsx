"use client";

import { useActionState, useEffect, useState } from "react";
import { makeDraft, type DraftView } from "./actions";

export function ReplyDraftClient() {
  const [state, action, pending] = useActionState(makeDraft, { seq: 0, ok: null } as DraftView);
  // 직접 관리하는 값: 보낸 뒤에도 손님 글이 지워지지 않게, 초안은 고칠 수 있게
  const [message, setMessage] = useState("");
  const [draft, setDraft] = useState("");
  const [copied, setCopied] = useState<"idle" | "ok" | "fail">("idle");
  // 直し 3: 경고가 있는 초안은 "확인했습니다" 를 누른 뒤에만 복사할 수 있다
  const [confirmed, setConfirmed] = useState(false);
  const warnings = state.ok === true ? (state.warnings ?? []) : [];
  const needsConfirm = warnings.length > 0;

  useEffect(() => {
    if (state.ok === true) setDraft(state.draft);
    setCopied("idle");
    setConfirmed(false);
  }, [state]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(draft);
      setCopied("ok");
    } catch {
      setCopied("fail");
    }
  }

  return (
    <div className="reply-draft">
      <form action={action} className="form">
        <div className="field">
          <label htmlFor="message">손님 메시지</label>
          <textarea
            id="message"
            name="message"
            rows={6}
            maxLength={2000}
            autoComplete="off"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            placeholder="예: 원룸 입주 청소 요금이 얼마인가요?"
            required
          />
          <p className="hint">2000자까지. 손님의 이름·연락처는 넣지 않아도 됩니다.</p>
        </div>
        <button type="submit" className="primary" disabled={pending}>
          {pending ? "AI 가 쓰는 중… (조금 걸릴 수 있어요)" : "초안 만들기"}
        </button>
      </form>

      <div aria-live="polite">
        {state.ok === false && (
          <p className="banner banner-error" role="alert">
            {state.message}
          </p>
        )}
        {state.ok === true && state.note && <p className="banner banner-warn">{state.note}</p>}
        {needsConfirm && (
          <div className="banner banner-warn" role="alert">
            <p>
              <strong>보내기 전에 확인할 것</strong> (초안은 AI 가 쓴 그대로입니다)
            </p>
            <ul className="warn-list">
              {warnings.map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
          </div>
        )}
      </div>

      {state.ok === true && (
        <div className="field">
          <label htmlFor="draft">답변 초안 (고쳐서 쓸 수 있어요)</label>
          <textarea id="draft" rows={6} value={draft} onChange={(e) => setDraft(e.target.value)} />
          {needsConfirm && (
            <label className="confirm-check">
              <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} /> 위의 경고를 읽고 초안을 확인했습니다
            </label>
          )}
          <div>
            <button type="button" onClick={copy} disabled={!draft || (needsConfirm && !confirmed)}>
              복사하기
            </button>{" "}
            <span className="muted" aria-live="polite">
              {copied === "ok" ? "복사했습니다. 카카오톡에 붙여 넣어 주세요." : copied === "fail" ? "복사하지 못했습니다. 글을 길게 눌러 직접 복사해 주세요." : ""}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
