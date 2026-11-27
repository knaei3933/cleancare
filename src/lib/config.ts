import raw from "../../config/intake-options.json";

export type Option = { id: string; label: string };
export type TimeSlot = Option & { start: string; end: string };
export type MultiSelect = { min: number; max: number; options: Option[] };

export type IntakeOptions = {
  delivery: {
    /** 희망 범위의 최소 길이 (양끝 포함 일수) */
    minRangeDays: number;
    /** 시작일은 오늘 + 이 일수 이후여야 함 (1 = 내일부터) */
    minStartOffsetDays: number;
    /** 희망 범위의 최대 길이 (양끝 포함 일수) */
    maxRangeDays: number;
    timeZone: string;
  };
  residentsMax: number;
  entryTypes: Option[];
  serviceTypes: Option[];
  basicAppliances: MultiSelect;
  desiredAppliances: MultiSelect;
  floorSheet: Option[];
  timeSlots: TimeSlot[];
  discountLabel: string;
  upgradeLabel: string;
};

function assertOptions(o: IntakeOptions): IntakeOptions {
  const d = o.delivery;
  if (!(d.minRangeDays >= 1 && d.maxRangeDays >= d.minRangeDays && d.minStartOffsetDays >= 0)) {
    throw new Error("intake-options.json: delivery 규칙 값이 잘못되었습니다");
  }
  for (const list of [o.entryTypes, o.serviceTypes, o.floorSheet, o.timeSlots, o.basicAppliances.options, o.desiredAppliances.options]) {
    const ids = list.map((x) => x.id);
    if (ids.length === 0 || new Set(ids).size !== ids.length) {
      throw new Error("intake-options.json: 선택지 id 가 비었거나 겹칩니다");
    }
  }
  return o;
}

export function loadOptions(): IntakeOptions {
  return assertOptions(structuredClone(raw) as IntakeOptions);
}

export function labelOf(list: Option[], id: string | null | undefined): string {
  if (!id) return "";
  return list.find((x) => x.id === id)?.label ?? id;
}
