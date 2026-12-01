"use client";

import type { IntakeOptions } from "@/src/lib/config";
import type { ConsentDocs } from "@/src/lib/consent";
import { ApplicationForm } from "../components/ApplicationForm";
import { SecretLink } from "../components/SecretLink";
import { submitApplication } from "./actions";

export function ApplyClient({ options, consent, earliest, agencies }: { options: IntakeOptions; consent: ConsentDocs; earliest: string; agencies: string[] }) {
  return (
    <ApplicationForm
      options={options}
      consent={consent}
      earliest={earliest}
      agencies={agencies}
      action={submitApplication}
      submitLabel="신청 보내기"
      onDone={(st) =>
        st.token ? (
          <section className="done" aria-live="polite">
            <h2>신청을 받았습니다</h2>
            <p>아직 배송일이 정해진 것은 아닙니다. 대표가 확인하고 배송일을 정하면 카카오톡으로 알려 드립니다.</p>
            <SecretLink token={st.token} />
          </section>
        ) : null
      }
    />
  );
}
