import type { IntakeOptions, MultiSelect, Option } from "./config";
import { addDays, inclusiveDays, isIsoDate, todayIn } from "./dates";
import { stripControl } from "./text";

/** 폼에서 온 그대로의 값 (FormData → 객체) */
export type RawForm = Record<string, string | string[] | undefined>;

export type ApplicationData = {
  moveInDate: string;
  name: string;
  /** 일본 우편번호 7자리, "123-4567" 꼴로 저장. 예전 신청(이 칸이 생기기 전)은 "" */
  postalCode: string;
  addressJa: string;
  buildingNameJa: string;
  roomNumber: string;
  elevator: boolean;
  contact: string;
  /** 어떻게 왔는지: 부동산을 통해(agency) / 부동산 없이 직접(direct). 예전 신청(이 칸이 생기기 전)은 "" */
  realEstateVia: RealEstateVia | "";
  /** 이용 부동산의 이름. direct 이면 "" */
  realEstateAgency: string;
  residentsCount: number;
  entryType: string;
  serviceType: string;
  basicAppliances: string[];
  desiredAppliances: string[];
  extraAppliances: string;
  rentalFurniture: string;
  floorSheet: string;
  bicycle: boolean;
  otherExtras: string;
  wantsDiscount: boolean;
  wantsUpgrade: boolean;
  rangeStart: string;
  rangeEnd: string;
  /**
   * 희망 시간대: 설정 timeSlots 의 id 또는 "any"(어느 쪽이든). 예전 신청(이 칸이 생기기 전)은 "".
   * feat/schedule-sheet 부터 폼에서는 묻지 않는다 (후보일마다 시간대를 고른다). 저장된 값은 그대로 둔다.
   */
  preferredTimeSlot: string;
  /**
   * 배송 후보일과 그 날의 시간대 (희망 기간 안, 날짜 순, 시간대는 설정 순).
   * 이 칸이 생기기 전의 신청은 [] (jsonb 에 키가 없다).
   */
  deliveryCandidates: DeliveryCandidate[];
};

export type DeliveryCandidate = { date: string; slots: string[] };

/** 폼에서 후보 하나를 보내는 모양: "YYYY-MM-DD|am" (날짜와 시간대 id). 여러 개를 같은 이름으로 보낸다. */
export const CANDIDATE_FIELD = "deliveryCandidates";
export function encodeCandidates(list: DeliveryCandidate[]): string[] {
  return list.flatMap((c) => c.slots.map((s) => `${c.date}|${s}`));
}

/** 희망 시간대에서 "어느 쪽이든 괜찮아요" */
export const ANY_TIME_SLOT = "any";

export const REAL_ESTATE_VIA = ["agency", "direct"] as const;
export type RealEstateVia = (typeof REAL_ESTATE_VIA)[number];

/**
 * 우편번호를 "123-4567" 꼴로. 받는 모양은 "123-4567" 과 "1234567" 둘뿐 (앞뒤 빈칸은 뗀다).
 * 전각 숫자(０-９)와 전각 하이픈(－)은 반각으로 바꾼 뒤 본다. 〒·가운데 빈칸·다른 줄표(ー 등)는 받지 않는다. 아니면 null.
 */
export function normalizePostalCode(input: string): string | null {
  const half = input
    .trim()
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/－/g, "-");
  const m = /^(\d{3})-?(\d{4})$/.exec(half);
  return m ? `${m[1]}-${m[2]}` : null;
}

/**
 * DB 에서 읽은 data 에 새 칸의 기본값을 채운다 (이 칸이 생기기 전의 신청은 jsonb 에 키가 없다. 저장된 값은 바꾸지 않는다).
 * 예전 신청의 이용 부동산: 이름이 있으면 agency, 없으면 "" (기록 없음).
 */
export function withDataDefaults(d: ApplicationData): ApplicationData {
  const old = d as Partial<ApplicationData>;
  return {
    ...d,
    postalCode: old.postalCode ?? "",
    realEstateAgency: old.realEstateAgency ?? "",
    realEstateVia: old.realEstateVia ?? (old.realEstateAgency ? "agency" : ""),
    preferredTimeSlot: old.preferredTimeSlot ?? "",
    deliveryCandidates: Array.isArray(old.deliveryCandidates) ? old.deliveryCandidates : [],
  };
}

/**
 * 예전 신청(이 칸이 생기기 전)을 고칠 때 비어 있어도 되는 칸. 고객이 처음 보는 칸 때문에 저장을 못 하는 일이 없게 한다.
 * 비워 두면 예전처럼 빈 값으로 남고, 채우면 새 신청과 같이 검사한다.
 */
export type LegacyOptional = { postalCode: boolean; realEstate: boolean; candidates: boolean };
export function legacyOptional(previous: ApplicationData | undefined): LegacyOptional {
  return {
    postalCode: !!previous && !previous.postalCode,
    realEstate: !!previous && !previous.realEstateVia,
    candidates: !!previous && previous.deliveryCandidates.length === 0,
  };
}

export type FieldErrors = Partial<Record<keyof ApplicationData | "privacyConsent" | "calendarConsent", string>>;
export type ValidationResult = { ok: true; value: ApplicationData } | { ok: false; errors: FieldErrors };

const MAX_SHORT = 200;
const MAX_LONG = 1000;

/** 글자 칸: 제어 문자를 빼고 앞뒤 빈칸을 뗀다. multiline 이면 줄바꿈은 남긴다. */
function str(v: RawForm[string], multiline = false): string {
  return stripControl(Array.isArray(v) ? (v[0] ?? "") : (v ?? ""), { multiline }).trim();
}
function list(v: RawForm[string]): string[] {
  if (v === undefined) return [];
  return (Array.isArray(v) ? v : [v]).map((x) => stripControl(x).trim()).filter(Boolean);
}
function yesNo(v: RawForm[string]): boolean | null {
  const s = str(v);
  if (s === "yes") return true;
  if (s === "no") return false;
  return null;
}

/**
 * 신청 폼 검사.
 * @param previous 수정일 때 지금 저장된 값 (withDataDefaults 를 거친 것).
 *   범위·후보를 바꾸지 않았으면 '오늘 이후' 검사를 하지 않는다. 예전 신청의 새 칸은 비워 둬도 된다 (legacyOptional).
 */
export function validateApplication(raw: RawForm, opts: IntakeOptions, now: Date, previous?: ApplicationData): ValidationResult {
  const e: FieldErrors = {};
  const legacy = legacyOptional(previous);

  const required = (key: keyof ApplicationData, max = MAX_SHORT): string => {
    const s = str(raw[key]);
    if (!s) e[key] = "필수 항목입니다.";
    else if (s.length > max) e[key] = `${max}자 이내로 적어 주세요.`;
    return s;
  };
  /** 여러 줄 칸 (줄바꿈은 남긴다) */
  const optional = (key: keyof ApplicationData, max = MAX_LONG): string => {
    const s = str(raw[key], true);
    if (s.length > max) e[key] = `${max}자 이내로 적어 주세요.`;
    return s;
  };
  const choice = (key: keyof ApplicationData, options: Option[]): string => {
    const s = str(raw[key]);
    if (!options.some((o) => o.id === s)) e[key] = "목록에서 골라 주세요.";
    return s;
  };
  const multi = (key: keyof ApplicationData, m: MultiSelect): string[] => {
    const vals = [...new Set(list(raw[key]))];
    if (vals.some((v) => !m.options.some((o) => o.id === v))) e[key] = "목록에 없는 항목이 있습니다.";
    else if (vals.length < m.min || vals.length > m.max) e[key] = `${m.min}~${m.max}개 골라 주세요.`;
    return vals;
  };
  const bool = (key: keyof ApplicationData): boolean => {
    const b = yesNo(raw[key]);
    if (b === null) e[key] = "골라 주세요.";
    return b ?? false;
  };

  const today = todayIn(opts.delivery.timeZone, now);
  const moveInDate = str(raw.moveInDate);
  if (!isIsoDate(moveInDate)) e.moveInDate = "입주일을 골라 주세요.";
  else if (moveInDate < addDays(today, -opts.moveIn.maxPastDays) || moveInDate > addDays(today, opts.moveIn.maxFutureDays)) {
    e.moveInDate = `입주일은 ${addDays(today, -opts.moveIn.maxPastDays)} ~ ${addDays(today, opts.moveIn.maxFutureDays)} 사이로 골라 주세요.`;
  }

  const residentsRaw = str(raw.residentsCount);
  const residentsCount = Number(residentsRaw);
  if (!/^\d+$/.test(residentsRaw) || residentsCount < 1 || residentsCount > opts.residentsMax) {
    e.residentsCount = `1~${opts.residentsMax}명으로 적어 주세요.`;
  }

  const postalRaw = str(raw.postalCode);
  const postalCode = normalizePostalCode(postalRaw);
  if (!postalRaw) {
    if (!legacy.postalCode) e.postalCode = "필수 항목입니다.";
  } else if (!postalCode) e.postalCode = "우편번호 7자리를 123-4567 또는 1234567 로 적어 주세요.";

  // 이용 부동산은 필수: 부동산 이름을 적거나, 부동산 없이 직접 신청을 고른다
  const viaRaw = str(raw.realEstateVia);
  const realEstateVia = (REAL_ESTATE_VIA as readonly string[]).includes(viaRaw) ? (viaRaw as RealEstateVia) : "";
  if (!realEstateVia && !legacy.realEstate) e.realEstateVia = "골라 주세요.";
  let realEstateAgency = "";
  if (realEstateVia === "agency") {
    realEstateAgency = str(raw.realEstateAgency);
    if (!realEstateAgency) e.realEstateAgency = "이용하신 부동산의 이름을 적어 주세요.";
    else if (realEstateAgency.length > MAX_SHORT) e.realEstateAgency = `${MAX_SHORT}자 이내로 적어 주세요.`;
  }

  const value: ApplicationData = {
    moveInDate,
    name: required("name"),
    postalCode: postalCode ?? postalRaw,
    addressJa: required("addressJa", 300),
    buildingNameJa: required("buildingNameJa"),
    roomNumber: required("roomNumber", 50),
    elevator: bool("elevator"),
    contact: required("contact"),
    realEstateVia,
    realEstateAgency,
    residentsCount,
    entryType: choice("entryType", opts.entryTypes),
    serviceType: choice("serviceType", opts.serviceTypes),
    basicAppliances: multi("basicAppliances", opts.basicAppliances),
    desiredAppliances: multi("desiredAppliances", opts.desiredAppliances),
    extraAppliances: optional("extraAppliances"),
    rentalFurniture: optional("rentalFurniture"),
    floorSheet: choice("floorSheet", opts.floorSheet),
    bicycle: bool("bicycle"),
    otherExtras: optional("otherExtras"),
    wantsDiscount: bool("wantsDiscount"),
    wantsUpgrade: bool("wantsUpgrade"),
    rangeStart: str(raw.rangeStart),
    rangeEnd: str(raw.rangeEnd),
    // 폼에서 더는 묻지 않는다. 보내지 않으면 저장된 값을 그대로 (예전 신청의 값이 "바뀐 것"으로 잡히지 않게)
    preferredTimeSlot: raw.preferredTimeSlot === undefined ? (previous?.preferredTimeSlot ?? "") : str(raw.preferredTimeSlot),
    deliveryCandidates: [],
  };
  if (value.preferredTimeSlot && value.preferredTimeSlot !== ANY_TIME_SLOT && !opts.timeSlots.some((t) => t.id === value.preferredTimeSlot)) {
    e.preferredTimeSlot = "희망 시간대를 골라 주세요.";
  }

  // 배송 희망 범위
  const { minRangeDays, maxRangeDays, minStartOffsetDays, maxFutureDays } = opts.delivery;
  const { rangeStart, rangeEnd } = value;
  const earliest = addDays(today, minStartOffsetDays);
  if (!isIsoDate(rangeStart)) e.rangeStart = "시작일을 골라 주세요.";
  if (!isIsoDate(rangeEnd)) e.rangeEnd = "마지막 날을 골라 주세요.";
  if (!e.rangeStart && !e.rangeEnd) {
    const unchanged = previous && previous.rangeStart === rangeStart && previous.rangeEnd === rangeEnd;
    const latest = addDays(today, maxFutureDays);
    const days = inclusiveDays(rangeStart, rangeEnd);
    if (!unchanged && rangeStart < earliest) {
      e.rangeStart = `시작일은 ${earliest} 이후로 골라 주세요.`;
    } else if (!unchanged && rangeStart > latest) {
      e.rangeStart = `시작일은 ${latest} 이전으로 골라 주세요.`;
    } else if (!e.moveInDate && rangeStart < moveInDate) {
      e.rangeStart = `배송은 입주일(${moveInDate}) 이후에만 할 수 있습니다. 시작일을 입주일과 같거나 뒤로 골라 주세요.`;
    } else if (days < 1) {
      e.rangeEnd = "마지막 날은 시작일보다 뒤여야 합니다.";
    } else if (days < minRangeDays) {
      e.rangeEnd = `희망 기간은 최소 ${minRangeDays}일 이상으로 넉넉히 잡아 주세요. (지금 ${days}일)`;
    } else if (days > maxRangeDays) {
      e.rangeEnd = `희망 기간은 ${maxRangeDays}일 이내로 골라 주세요.`;
    }
  }

  // 배송 후보일과 시간대 (희망 기간 안에서 1개 이상, 최대 maxCandidates 일)
  const cand = parseCandidates(raw[CANDIDATE_FIELD], opts);
  value.deliveryCandidates = cand.list;
  if (cand.error) e.deliveryCandidates = cand.error;
  else if (cand.list.length === 0) {
    if (!legacy.candidates) e.deliveryCandidates = "배송 받을 수 있는 날을 1개 이상 골라 주세요.";
  } else if (cand.list.length > opts.delivery.maxCandidates) {
    e.deliveryCandidates = `후보일은 ${opts.delivery.maxCandidates}개까지 고를 수 있습니다. (지금 ${cand.list.length}개)`;
  } else if (!e.rangeStart && !e.rangeEnd) {
    const same = previous && JSON.stringify(previous.deliveryCandidates) === JSON.stringify(cand.list);
    const outside = cand.list.find((c) => c.date < rangeStart || c.date > rangeEnd);
    const beforeMoveIn = !e.moveInDate ? cand.list.find((c) => c.date < moveInDate) : undefined;
    const tooSoon = !same ? cand.list.find((c) => c.date < earliest) : undefined;
    if (outside) e.deliveryCandidates = `후보일 ${outside.date} 이 희망 기간(${rangeStart} ~ ${rangeEnd}) 밖입니다. 기간 안의 날로 골라 주세요.`;
    else if (beforeMoveIn) e.deliveryCandidates = `후보일 ${beforeMoveIn.date} 이 입주일(${moveInDate})보다 앞입니다.`;
    else if (tooSoon) e.deliveryCandidates = `후보일은 ${earliest} 이후로 골라 주세요.`;
  }

  // 동의는 둘 다 필수 (① 개인정보 수집·이용 ② Google 캘린더 기록). 문구의 판은 서비스가 확인한다.
  if (str(raw.privacyConsent) !== "yes") e.privacyConsent = "개인정보 수집·이용에 동의해 주세요.";
  if (str(raw.calendarConsent) !== "yes") e.calendarConsent = "Google 캘린더에 배송 일정을 기록하는 것에 동의해 주세요.";

  return Object.keys(e).length > 0 ? { ok: false, errors: e } : { ok: true, value };
}

/** "YYYY-MM-DD|am" 목록 → 날짜 순 후보 (같은 날은 하나로, 시간대는 설정 순). 모양이 틀린 것이 하나라도 있으면 error. */
export function parseCandidates(v: RawForm[string], opts: IntakeOptions): { list: DeliveryCandidate[]; error?: string } {
  const items = list(v);
  // 아주 많이 보내도 일을 많이 하지 않게 (날짜 × 시간대의 최대보다 넉넉히)
  if (items.length > opts.delivery.maxCandidates * opts.timeSlots.length + 20) return { list: [], error: "후보가 너무 많습니다." };
  const byDate = new Map<string, Set<string>>();
  for (const it of items) {
    const m = /^(\d{4}-\d{2}-\d{2})\|([A-Za-z0-9_-]{1,20})$/.exec(it);
    if (!m || !isIsoDate(m[1]) || !opts.timeSlots.some((t) => t.id === m[2])) {
      return { list: [], error: "후보 날짜·시간대를 목록에서 다시 골라 주세요." };
    }
    const set = byDate.get(m[1]) ?? new Set<string>();
    set.add(m[2]);
    byDate.set(m[1], set);
  }
  const order = opts.timeSlots.map((t) => t.id);
  const out = [...byDate.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([date, set]) => ({ date, slots: order.filter((id) => set.has(id)) }));
  return { list: out };
}
