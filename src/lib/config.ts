import raw from "../../config/intake-options.json";
import { assertAddonGroups, type AddonGroup } from "./addons";

export type Option = { id: string; label: string };
/** short: 캘린더 제목에 쓰는 짧은 이름 (예: 오전) */
export type TimeSlot = Option & { short: string; start: string; end: string };
/**
 * oneOf: 이 안에서는 하나만 (예: 희망 가전의 "청소기·선풍기·히터 중 1택"). 신청서는 이 칸을 하나 고르기로 보여 준다.
 * notes: 칸 아래의 안내 (대표의 문구)
 */
export type MultiSelect = { min: number; max: number; options: Option[]; oneOf?: { label: string; ids: string[] }; notes?: string[]; /** 새 신청서에서 처음부터 골라 둔 것 */ defaults?: string[] };

export type IntakeOptions = {
  delivery: {
    /** 희망 범위의 최소 길이 (양끝 포함 일수) */
    minRangeDays: number;
    /** 시작일은 오늘 + 이 일수 이후여야 함 (1 = 내일부터) */
    minStartOffsetDays: number;
    /** 희망 범위의 최대 길이 (양끝 포함 일수) */
    maxRangeDays: number;
    /** 시작일은 오늘 + 이 일수 이내 */
    maxFutureDays: number;
    /** 고객이 고를 수 있는 배송 후보일의 최대 수 (최소는 1) */
    maxCandidates: number;
    timeZone: string;
  };
  /** 입주일이 들어갈 수 있는 범위 (오늘 기준) */
  moveIn: { maxPastDays: number; maxFutureDays: number };
  /** 같은 곳(IP)에서 windowMinutes 분 동안 보낼 수 있는 신청 수 */
  submitLimit: { max: number; windowMinutes: number };
  residentsMax: number;
  entryTypes: Option[];
  serviceTypes: Option[];
  /**
   * 렌탈 기간 (고객이 고른다. 필수). 가격표(서비스·가격 CS 가이드 1장)의 계약 기간에 맞춘다.
   * 기간마다의 요금은 DB 설정(/admin/prices)에 이 id 로 둔다. 한번 쓴 id 는 바꾸지 않는다.
   */
  rentalTerms: Option[];
  basicAppliances: MultiSelect;
  desiredAppliances: MultiSelect;
  floorSheet: Option[];
  timeSlots: TimeSlot[];
  discountLabel: string;
  upgradeLabel: string;
  /** 추가 렌탈·렌탈 가구의 품목 (체크박스). 금액은 DB 설정(/admin/prices). 한번 쓴 품목 id 는 바꾸지 않는다 */
  addonGroups: AddonGroup[];
  /** 추가 렌탈·렌탈 가구 칸 위의 안내 */
  addonsNote: string;
};

function assertOptions(o: IntakeOptions): IntakeOptions {
  const d = o.delivery;
  if (!(d.minRangeDays >= 1 && d.maxRangeDays >= d.minRangeDays && d.minStartOffsetDays >= 0 && d.maxFutureDays > d.minStartOffsetDays && Number.isInteger(d.maxCandidates) && d.maxCandidates >= 1 && d.maxCandidates <= 31)) {
    throw new Error("intake-options.json: delivery 규칙 값이 잘못되었습니다");
  }
  if (!(o.moveIn.maxPastDays >= 0 && o.moveIn.maxFutureDays > 0 && o.submitLimit.max >= 1 && o.submitLimit.windowMinutes >= 1)) {
    throw new Error("intake-options.json: moveIn / submitLimit 값이 잘못되었습니다");
  }
  for (const list of [o.entryTypes, o.serviceTypes, o.rentalTerms, o.floorSheet, o.timeSlots, o.basicAppliances.options, o.desiredAppliances.options]) {
    const ids = list.map((x) => x.id);
    if (ids.length === 0 || new Set(ids).size !== ids.length) {
      throw new Error("intake-options.json: 선택지 id 가 비었거나 겹칩니다");
    }
  }
  if (o.rentalTerms.some((t) => !/^[a-z0-9_]{1,20}$/.test(t.id))) {
    throw new Error("intake-options.json: rentalTerms 의 id 는 영문 소문자·숫자·_ 20자 이내입니다");
  }
  for (const m of [o.basicAppliances, o.desiredAppliances]) {
    if (m.oneOf && (m.oneOf.ids.length < 2 || m.oneOf.ids.some((id) => !m.options.some((x) => x.id === id)))) {
      throw new Error("intake-options.json: oneOf 의 id 는 그 선택지 안에 2개 이상 있어야 합니다");
    }
    if (m.defaults && m.defaults.some((id) => !m.options.some((x) => x.id === id))) {
      throw new Error("intake-options.json: defaults 의 id 가 선택지에 없습니다");
    }
  }
  assertAddonGroups(o.addonGroups);
  return o;
}

export function loadOptions(): IntakeOptions {
  return assertOptions(structuredClone(raw) as IntakeOptions);
}

export function labelOf(list: Option[], id: string | null | undefined): string {
  if (!id) return "";
  return list.find((x) => x.id === id)?.label ?? id;
}
