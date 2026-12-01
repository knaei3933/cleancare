import { createHash } from "node:crypto";
import { retentionFromEnv, type RetentionPolicy } from "./retention";

/**
 * 신청서의 동의 두 가지 (둘 다 필수).
 *  ① 개인정보 수집·이용
 *  ② Google 캘린더(Google LLC, 미국)에 배송 일정으로 기록
 * 문구는 drafts/privacy-consent-ko.md 의 안. 사업자 이름·문의처·보관 기간은 설정에서 끼워 넣고, 없으면 "(미정)".
 * ⚠ 전문가 검토 전의 초안 문구다.
 *
 * 판(version) = "<종류>-v<문구 틀 번호>-<끼워 넣은 뒤의 전체 문구 SHA-256 앞 12자>".
 * 문구가 한 글자라도 바뀌면 판이 바뀌고, 신청에는 고객이 본 판과 동의 시각이 남는다.
 * 틀(아래 문장)을 고치면 그 종류의 TEMPLATE 번호도 올린다 (안 바꾼 쪽의 판은 그대로 → 다시 동의를 받지 않는다).
 *
 * 틀의 역사
 *  - privacy v2 (feat/consent-sheet, 오너 결정 2026-12-01): "4. 보관·처리하는 곳" 에 Google 스프레드시트를 더함.
 *    수집하는 항목에 배송 후보일·시간대를 더함 (feat/schedule-sheet 에서 받기 시작한 항목). 뒤의 번호를 하나씩 밀었다.
 *  - privacy v3 (feat/kakao-flow, 오너 결정 2026-12-01): "카카오 채널 식별값(상담 연결용)" 을 항목·목적·보관에 더함.
 *    v3 전의 판으로 동의한 신청은 카카오톡과 이을 때(잇기 전에) 새 판에 다시 동의해야 한다 (src/lib/kakao-link.ts).
 *  - calendar v2 (feat/confirm-flow, 오너 결정 2026-12-01): 배송 담당자(드라이버)가 캘린더를 보고 현장에 가므로
 *    이름·전화·카카오톡 ID·렌탈 기간·회수 예정일·입금 상태를 캘린더에 넣는다. 기록하는 때는 "고객이 배송일을 확정하면".
 *    v2 전의 판으로 동의한 신청은 배송일을 확정할 때 새 판에 다시 동의한다. 그 전의(다시 동의하지 않은) 신청의 일정에는 연락처를 넣지 않는다.
 *  - privacy v4 · calendar v3 (feat/confirm-flow 2차, 대표의 답): 배송 현장 정보(층·현관 비밀번호·주차, 모두 선택)와 회수일을 더함.
 *    현관 비밀번호는 캘린더(배송 담당자)·관리 화면에만. 카카오 안내·자동 응답(AI)·처리 기록에는 넣지 않는다고 적었다.
 *    제목에 이름·지역이 들어간다고 적었다. 현관 비밀번호는 ② v3 이상으로 동의한 신청의 일정에만 넣는다.
 */
export const UNSET = "(미정)";
const TEMPLATE: Record<ConsentKind, number> = { privacy: 4, calendar: 3 };
/** 캘린더에 연락처(이름·전화·카카오톡 ID)를 넣어도 되는 ② 의 첫 틀 번호 */
export const CALENDAR_CONTACT_TEMPLATE = 2;
/** 카카오 채널 식별값을 담은 첫 ① 의 틀 번호. 이보다 앞의 판으로 동의한 신청은 카카오톡과 잇지 않는다 */
export const PRIVACY_KAKAO_TEMPLATE = 3;

export type ConsentSettings = {
  businessName: string | null;
  contact: string | null;
  retention: RetentionPolicy;
};

export type ConsentKind = "privacy" | "calendar";
export type ConsentDoc = {
  kind: ConsentKind;
  version: string;
  required: true;
  title: string;
  checkboxLabel: string;
  sections: { heading: string; lines: string[] }[];
};
export type ConsentDocs = Record<ConsentKind, ConsentDoc>;

const clean = (v: string | undefined) => v?.trim() || null;

/** BUSINESS_NAME · PRIVACY_CONTACT · RETENTION_DAYS_DONE · RETENTION_DAYS_CLOSED */
export function consentSettingsFromEnv(env: Record<string, string | undefined>): ConsentSettings {
  return { businessName: clean(env.BUSINESS_NAME), contact: clean(env.PRIVACY_CONTACT), retention: retentionFromEnv(env) };
}

function versioned(kind: ConsentKind, d: Omit<ConsentDoc, "version" | "kind" | "required">): ConsentDoc {
  const h = createHash("sha256").update(JSON.stringify(d)).digest("hex").slice(0, 12);
  return { kind, required: true, version: `${kind}-v${TEMPLATE[kind]}-${h}`, ...d };
}

export function buildConsentDocs(s: ConsentSettings): ConsentDocs {
  const biz = s.businessName ?? UNSET;
  const contact = s.contact ?? UNSET;
  const days = (n: number | null) => (n === null ? UNSET : `${n}일 뒤`);

  const privacy = versioned("privacy", {
    title: "① 개인정보 수집·이용 안내",
    checkboxLabel: "위 개인정보 수집·이용 안내를 읽었고, 동의합니다. (필수)",
    sections: [
      {
        heading: "수집하는 곳",
        lines: [`${biz}(이하 "클린케어")는 입주 물품 렌탈·배송 신청을 받기 위해 아래와 같이 개인정보를 수집·이용합니다.`],
      },
      {
        heading: "1. 수집하는 항목",
        lines: [
          "신청자: 이름, 연락처(카카오톡 ID 등)",
          "입주 정보: 입주일, 주소, 맨션 이름, 호실, 엘리베이터 유무, 입주 인원",
          "배송 현장 정보 (적은 경우만): 층, 현관(오토록) 비밀번호, 주차 — 현관 비밀번호는 배송 담당자가 들어갈 때만 쓰고, 카카오톡 안내·자동 응답·처리 기록에는 넣지 않습니다",
          "입국 정보: 입국 형태(워킹홀리데이·유학·취업·기타)",
          "거래 정보: 이용 부동산, 서비스 이용 종류, 신청 품목(가전·가구·시트·자전거 등), 할인·용량 업 희망 여부, 배송 희망 기간, 배송 후보일과 시간대",
          "처리 기록: 신청·변경·취소 요청·승인·거절의 날짜와 내용",
          "자동으로 남는 정보: 접속한 곳(IP 주소)을 변환한 값 — 신청 횟수 제한·부정 접속 방지용, 1일 후 삭제",
          "카카오 채널 식별값(상담 연결용): 카카오톡 채널에서 신청을 이을 때만. 카카오가 주는 이용자 식별값을 되돌릴 수 없는 값으로 바꿔 저장합니다 (원래 값은 저장하지 않습니다)",
        ],
      },
      {
        heading: "2. 이용 목적",
        lines: [
          "신청 내용 확인, 배송일·시간대 결정",
          "물품 배송·설치·회수",
          "카카오톡으로 확정·변경·취소 등 연락",
          "카카오톡 채널에서 내 신청의 진행 확인·견적 동의 (상담 연결)",
          "할인·이벤트 적용 여부 확인",
          "부정한 신청·접속 방지",
          "위 목적 밖으로는 쓰지 않습니다.",
        ],
      },
      {
        heading: "3. 보관 기간",
        lines: [
          `배송이 끝난 신청: 배송일로부터 ${days(s.retention.doneDays)} 지웁니다.`,
          `거절·취소된 신청: 거절·취소한 날로부터 ${days(s.retention.closedDays)} 지웁니다.`,
          "카카오 채널 식별값: 신청을 지울 때 함께 지웁니다. 「내 신청 링크」의 '연결 해제' 로 언제든 지울 수 있습니다.",
        ],
      },
      {
        heading: "4. 보관·처리하는 곳",
        lines: [
          "신청 내용은 클린케어의 신청 관리 시스템에 보관합니다.",
          "신청을 관리하기 위해 신청 내용과 처리 상태(1의 항목 가운데 접속한 곳을 변환한 값은 빼고)를 Google LLC(미국)의 Google 스프레드시트에도 기록합니다.",
          "이 스프레드시트는 공개하지 않으며, 대표와 신청 관리 프로그램(서비스 계정)에만 공유합니다.",
          "보관 기간이 지나 신청을 지우면 스프레드시트의 그 신청 내용도 지웁니다.",
        ],
      },
      {
        heading: "5. 제3자 제공",
        lines: ["법령에 따른 경우를 빼고, 본인의 동의 없이 다른 사람에게 주지 않습니다. (배송 일정 관리 도구에 들어가는 항목은 ② 에서 따로 동의를 받습니다.)"],
      },
      {
        heading: "6. 안전 관리",
        lines: [
          "관리 화면은 대표만 로그인해서 볼 수 있습니다. 신청 관리용 스프레드시트도 대표만 볼 수 있습니다.",
          "고객의 「내 신청 링크」는 본인만 아는 주소입니다. 다른 사람에게 보내지 마세요.",
        ],
      },
      {
        heading: "7. 본인의 권리",
        lines: [
          "내 개인정보의 확인(開示)·정정·이용 정지·삭제를 요청할 수 있습니다. 아래 문의처로 연락 주세요.",
          "신청 내용 고치기와 취소 요청은 「내 신청 링크」에서도 할 수 있습니다.",
        ],
      },
      { heading: "8. 문의처", lines: [`사업자 이름: ${biz}`, `연락 방법: ${contact}`] },
      { heading: "동의", lines: ["동의하지 않으시면 신청을 받을 수 없습니다."] },
    ],
  });

  const calendar = versioned("calendar", {
    title: "② 일정 관리 도구(Google 캘린더)에 기록",
    checkboxLabel: "배송 일정을 관리하기 위해 아래 항목이 Google LLC(미국)의 Google 캘린더에 기록되는 것에 동의합니다. (필수)",
    sections: [
      {
        heading: "기록하는 곳",
        lines: [`${biz}(이)가 운영하는 배송 일정 관리를 위해, 고객이 배송일을 확정하면 Google LLC(미국)의 Google 캘린더에 배송 일정을 기록합니다.`],
      },
      {
        heading: "캘린더에 들어가는 항목",
        lines: [
          "들어가는 것: 신청번호, 이름(제목에도), 지역(제목에), 전화번호, 카카오톡 ID, 배송일·시간대, 입주일, 주소·맨션 이름·호실·층, 엘리베이터·오토록 유무, 현관(오토록) 비밀번호, 주차, 입주 인원, 서비스 종류, 렌탈 기간·회수일, 신청 품목과 수량, 할인·용량 업 적용 여부, 입금 상태(금액·기한), 견적 합계, 배송 메모",
          "들어가지 않는 것: 이용 부동산, 입국 형태, 계좌 정보, 내 신청 링크",
        ],
      },
      { heading: "보는 사람", lines: ["캘린더는 공개하지 않고, 대표와 배송 담당자(기사)만 봅니다. 배송 담당자는 현장에서 연락·확인하는 데에만 씁니다."] },
      { heading: "문의처", lines: [`사업자 이름: ${biz}`, `연락 방법: ${contact}`] },
      { heading: "동의", lines: ["동의하지 않으시면 신청을 받을 수 없습니다. (배송일을 확정하기 전에는 캘린더에 아무것도 기록하지 않습니다.)"] },
    ],
  });

  return { privacy, calendar };
}

export const CONSENT_FIELDS = {
  privacy: { check: "privacyConsent", version: "consentPrivacyVersion" },
  calendar: { check: "calendarConsent", version: "consentCalendarVersion" },
} as const;

/** ① 의 판에서 틀 번호 (privacy-v3-… → 3). 모양이 아니면 0 */
export function privacyTemplateOf(version: string | null | undefined): number {
  const m = /^privacy-v(\d+)-[0-9a-f]{12}$/.exec(version ?? "");
  return m ? Number(m[1]) : 0;
}

/** ② 의 판에서 틀 번호 (calendar-v2-… → 2). 모양이 아니면 0 */
export function calendarTemplateOf(version: string | null | undefined): number {
  const m = /^calendar-v(\d+)-[0-9a-f]{12}$/.exec(version ?? "");
  return m ? Number(m[1]) : 0;
}
