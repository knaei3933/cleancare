"use client";

import { useState } from "react";
import { SecretLink } from "../../components/SecretLink";
import { reissueLink } from "../actions";

/** 고객이 링크를 잃어버렸을 때. 새 링크를 만들면 예전 링크는 바로 못 쓰게 된다. */
export function ReissueLink({ id, origin }: { id: string; origin: string | null }) {
  const [token, setToken] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [asking, setAsking] = useState(false);
  return (
    <section className="sheet">
      <h2>고객 링크</h2>
      {error && <p className="error">{error}</p>}
      {token ? (
        <>
          <p className="muted">이 링크를 카카오톡으로 고객에게 보내 주세요. 이 화면을 벗어나면 다시 볼 수 없습니다.</p>
          <SecretLink token={token} intro={false} origin={origin} />
        </>
      ) : asking ? (
        <div className="confirm">
          <p>새 링크를 만들면 고객이 가진 예전 링크는 더 이상 열리지 않습니다.</p>
          <div className="actions">
            <button type="button" className="primary" onClick={async () => {
                const r = await reissueLink(id);
                if (r.token) setToken(r.token);
                else setError("신청을 찾을 수 없어 링크를 만들지 못했습니다.");
              }}>
              새 링크 만들기
            </button>
            <button type="button" onClick={() => setAsking(false)}>
              그만두기
            </button>
          </div>
        </div>
      ) : (
        <>
          <p className="muted">링크는 고객만 갖고 있습니다. 잃어버렸다고 하면 새로 만들어 보내 주세요.</p>
          <button type="button" onClick={() => setAsking(true)}>
            링크 다시 만들기
          </button>
        </>
      )}
    </section>
  );
}
