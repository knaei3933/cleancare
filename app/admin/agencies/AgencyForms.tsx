"use client";

import { useActionState } from "react";
import { addAgencyAction, removeAgencyAction, type AgencyState } from "./actions";
import type { Agency } from "@/src/lib/agencies";

const init: AgencyState = { seq: 0, ok: false };

function Message({ st }: { st: AgencyState }) {
  if (!st.message) return null;
  return (
    <p className={`banner ${st.ok ? "banner-ok" : "banner-error"}`} role={st.ok ? "status" : "alert"}>
      {st.message}
    </p>
  );
}

export function AgencyForms({ agencies, max }: { agencies: Agency[]; max: number }) {
  const [addSt, add, adding] = useActionState(addAgencyAction, init);
  const [delSt, del, deleting] = useActionState(removeAgencyAction, init);
  const last = addSt.seq >= delSt.seq ? addSt : delSt;
  return (
    <>
      <Message st={last} />
      <form action={add} className="agency-add" key={addSt.ok ? addSt.seq : "keep"}>
        <label htmlFor="agency-name">부동산 이름</label>
        <div className="agency-add-row">
          <input id="agency-name" name="name" maxLength={max} required autoComplete="off" placeholder="예: 가상부동산 우메다점" />
          <button type="submit" className="primary" disabled={adding}>
            목록에 넣기
          </button>
        </div>
      </form>
      {agencies.length === 0 ? (
        <p className="muted">아직 목록이 비어 있습니다. 고객의 드롭다운에는 &lsquo;기타 (목록에 없는 부동산)&rsquo;와 &lsquo;부동산 없이 직접 신청&rsquo;만 나옵니다.</p>
      ) : (
        <ul className="agency-list">
          {agencies.map((a) => (
            <li key={a.id}>
              <span>{a.name}</span>
              <form action={del}>
                <input type="hidden" name="id" value={a.id} />
                <button type="submit" className="danger-quiet" disabled={deleting} aria-label={`${a.name} 지우기`}>
                  지우기
                </button>
              </form>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
