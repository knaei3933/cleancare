import { createTestDb } from "./db-helper";
import { FakeCalendar } from "../src/lib/calendar/fake";
import { ApplicationService } from "../src/lib/applications";
import { loadOptions } from "../src/lib/config";
import type { RawForm } from "../src/lib/validation";
import type { ApproveInput } from "../src/lib/applications";
import { buildConsentDocs, type ConsentDocs } from "../src/lib/consent";
import type { RetentionPolicy } from "../src/lib/retention";

/** 설정이 비었을 때(사업자 이름·문의처·보관 기간 모두 미정)의 동의 문구 */
export const DEFAULT_CONSENT: ConsentDocs = buildConsentDocs({ businessName: null, contact: null, retention: { doneDays: null, closedDays: null } });

/** 2026-12-01 10:00 JST 로 고정한 시계 */
export const FIXED_NOW = new Date("2026-12-01T01:00:00Z");

export async function setup(now: Date = FIXED_NOW, policy: { consent?: ConsentDocs; retention?: RetentionPolicy } = {}) {
  const db = await createTestDb();
  const calendar = new FakeCalendar();
  let current = now;
  const clock = { now: () => current };
  const svc = new ApplicationService(db, calendar, loadOptions(), clock, { consent: DEFAULT_CONSENT, ...policy });
  return {
    db,
    calendar,
    svc,
    setNow: (d: Date) => {
      current = d;
    },
  };
}

/** 가상의 값만 사용 (실제 고객 정보 아님) */
export function sampleForm(over: Partial<RawForm> = {}): RawForm {
  return {
    moveInDate: "2026-12-05",
    name: "테스트 홍길동",
    postalCode: "100-0000",
    addressJa: "東京都架空区サンプル町1-2-3",
    buildingNameJa: "テストハイツ",
    roomNumber: "101",
    elevator: "yes",
    contact: "kakao: test_user_000",
    realEstateVia: "agency",
    realEstateAgency: "가상부동산",
    residentsCount: "1",
    entryType: "working_holiday",
    serviceType: "fighting_rental",
    basicAppliances: ["washer", "fridge"],
    desiredAppliances: ["kettle"],
    extraAppliances: "",
    rentalFurniture: "",
    floorSheet: "none",
    bicycle: "no",
    otherExtras: "냉장고 시트",
    wantsDiscount: "yes",
    wantsUpgrade: "no",
    rangeStart: "2026-12-05",
    rangeEnd: "2026-12-11",
    preferredTimeSlot: "am",
    privacyConsent: "yes",
    calendarConsent: "yes",
    consentPrivacyVersion: DEFAULT_CONSENT.privacy.version,
    consentCalendarVersion: DEFAULT_CONSENT.calendar.version,
    ...over,
  };
}

/** 승인 입력 (시간대는 오전 am / 오후 pm 두 가지) */
export function approveInput(over: Partial<ApproveInput> = {}): ApproveInput {
  return {
    expectedVersion: 1,
    deliveryDate: "2026-12-07",
    timeSlotId: "am",
    discountApplied: false,
    upgradeApplied: false,
    adminNote: "",
    ...over,
  };
}
