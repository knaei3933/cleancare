"use client";

import { useActionState, useState } from "react";
import { createInviteAction, type InviteState } from "./actions";

const jst = (iso: string) => new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Tokyo", dateStyle: "medium", timeStyle: "short" }).format(new Date(iso));

/** 초대 링크 만들기. 만든 링크는 이 화면에서 한 번만 보인다 */
export function InviteForm() {
  const [state, action, pending] = useActionState<InviteState, FormData>(createInviteAction, { seq: 0 });
  const [copied, setCopied] = useState(0);
  return (
    <form action={action} className="form">
      <div className="field">
        <label htmlFor="invite-label">부르는 이름 (예: 지인)</label>
        <input id="invite-label" name="label" maxLength={20} required autoComplete="off" />
      </div>
      <button type="submit" disabled={pending}>
        {pending ? "만드는 중…" : "초대 링크 만들기"}
      </button>
      {state.error && (
        <p className="banner banner-error" role="alert">
          {state.error}
        </p>
      )}
      {state.url && (
        <div className="banner banner-ok" role="status">
          <p>
            이 링크를 받을 분에게 보내 주세요. <b>한 번만</b> 쓸 수 있고 {state.expiresAt ? jst(state.expiresAt) : "24시간 뒤"}에 끝납니다. 이 화면을 떠나면
            다시 볼 수 없습니다.
          </p>
          <p>
            <input readOnly value={state.url} aria-label="초대 링크" onFocus={(e) => e.currentTarget.select()} />
          </p>
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard?.writeText(state.url!).then(() => setCopied(state.seq));
            }}
          >
            {copied === state.seq ? "복사했습니다" : "링크 복사"}
          </button>
        </div>
      )}
    </form>
  );
}
