"use client";

import { useEffect, useState } from "react";
import type { IntakeOptions } from "@/src/lib/config";
import type { ConsentDocs } from "@/src/lib/consent";
import type { FormPricing } from "@/src/lib/form-pricing";
import { ApplicationForm } from "../components/ApplicationForm";
import { SecretLink } from "../components/SecretLink";
import { submitApplication } from "./actions";

export function ApplyClient({ options, consent, earliest, agencies, pricing }: { options: IntakeOptions; consent: ConsentDocs; earliest: string; agencies: string[]; pricing: FormPricing }) {
  // 봇이 내는 서명 자동연결 토큰 (/apply#e=…). 예비로 옛 한 번용 코드(/apply#k=…)도 받는다.
  // # 뒤라 서버 로그·Referer 에 가지 않는다
  const [kakaoEntry, setKakaoEntry] = useState("");
  const [kakao, setKakao] = useState("");
  useEffect(() => {
    const e = /(?:^|[#&])e=(e\.[A-Za-z0-9_-]+\.[0-9a-z]+\.[A-Za-z0-9_-]+)(?:&|$)/.exec(window.location.hash);
    const k = /(?:^|[#&])k=([A-Za-z0-9_-]{43})(?:&|$)/.exec(window.location.hash);
    if (e) setKakaoEntry(e[1]);
    if (k) setKakao(k[1]);
  }, []);
  return (
    <ApplicationForm
      hidden={{
        ...(kakao ? { $kakao: kakao } : {}),
        ...(kakaoEntry ? { $kakaoEntry: kakaoEntry } : {}),
      }}
      options={options}
      consent={consent}
      earliest={earliest}
      agencies={agencies}
      pricing={pricing}
      action={submitApplication}
      submitLabel="신청 보내기"
      onDone={(st) =>
        st.token ? (
          <section className="done" aria-live="polite">
            <h2>신청을 받았습니다</h2>
            {st.refNo && (
              <p className="my-ref">
                신청 번호 <b>{st.refNo}</b>
              </p>
            )}
            {st.refNo && (
              <p className="ref-large" aria-label={`신청 번호 ${st.refNo}`}>
                {st.refNo}
              </p>
            )}
            {st.kakaoLinked ? (
              <p className="banner banner-ok">이 신청을 카카오톡과 이었습니다. 채널의 [내 신청] 에서 진행 상황을 볼 수 있습니다.</p>
            ) : kakaoEntry ? (
              <p className="banner banner-warn" role="status">
                신청은 정상적으로 받았습니다. 연결 토큰을 지금 쓸 수 없어 자동 연결하지 못했습니다. 대표가 확인하거나 채널의 [내 신청] 에서 다시 연결할 수 있습니다.
              </p>
            ) : null}
            <p>아직 배송일이 정해진 것은 아닙니다. 대표가 확인하고 견적을 보내 드립니다. 진행은 카카오톡으로 알려 드립니다.</p>
            <p>이 번호를 저장해 주세요. 카카오톡 채널의 [내 신청] 에서 신청 번호와 신청서 연락처를 넣으면 이 신청을 다시 열 수 있습니다.</p>
            <SecretLink token={st.token} />
          </section>
        ) : null
      }
    />
  );
}
