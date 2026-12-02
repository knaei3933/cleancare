"use client";

import { useActionState } from "react";
import { addAgencyAction, removeAgencyAction, setPartnerAction, type AgencyState } from "./actions";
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
  const [ptSt, setPt, switching] = useActionState(setPartnerAction, init);
  // 가장 최근에 한 동작의 알림 (seq 는 동작마다 따로 센다 → 셋 중 가장 큰 것)
  const last = [addSt, delSt, ptSt].reduce((a, b) => (b.seq > a.seq ? b : a));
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
        <label className="agency-partner-check">
          <input type="checkbox" name="partner" value="yes" /> 제휴 부동산 (고르면 견적 초안의 기본 요금이 제휴)
        </label>
      </form>
      {agencies.length === 0 ? (
        <p className="muted">아직 목록이 비어 있습니다. 고객의 드롭다운에는 &lsquo;기타 (직접 입력)&rsquo;와 &lsquo;부동산 없이 직접 신청&rsquo;만 나옵니다.</p>
      ) : (
        <ul className="agency-list">
          {agencies.map((a) => (
            <li key={a.id} data-partner={a.partner ? "yes" : "no"}>
              <span className="agency-name">{a.name}</span>
              <span className={`agency-badge${a.partner ? " is-partner" : ""}`}>{a.partner ? "제휴" : "비제휴"}</span>
              <form action={setPt} className="agency-partner-form">
                <input type="hidden" name="id" value={a.id} />
                <input type="hidden" name="partner" value={a.partner ? "no" : "yes"} />
                <button type="submit" disabled={switching} aria-label={`${a.name}: ${a.partner ? "비제휴로" : "제휴로"} 바꾸기`}>
                  {a.partner ? "비제휴로" : "제휴로"}
                </button>
              </form>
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
