import { describe, expect, it } from "vitest";
import { validateApplication } from "../src/lib/validation";
import { loadOptions } from "../src/lib/config";
import { FIXED_NOW, sampleForm, savedData } from "./helpers";

const opts = loadOptions();
// 범위 규칙만 보는 테스트: 입주일은 범위 시작과 같은 날로, 후보는 범위 끝날 오전 하나로 둔다
const range = (rangeStart: string, rangeEnd: string, moveInDate = rangeStart) =>
  sampleForm({ rangeStart, rangeEnd, moveInDate, deliveryCandidates: [`${rangeEnd}|am`] });

describe("배송 희망 범위 검사 (7일 규칙)", () => {
  it("오늘보다 뒤에서 시작하고 7일(양끝 포함) 이상이면 통과", () => {
    expect(validateApplication(range("2026-12-02", "2026-12-08"), opts, FIXED_NOW).ok).toBe(true);
  });

  it("7일보다 짧으면(6일) 거절", () => {
    const r = validateApplication(range("2026-12-02", "2026-12-07"), opts, FIXED_NOW);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.rangeEnd).toMatch(/7일/);
  });

  it("시작일이 오늘(JST)이면 거절", () => {
    const r = validateApplication(range("2026-12-01", "2026-12-10"), opts, FIXED_NOW);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.rangeStart).toBeDefined();
  });

  it("JST 기준으로 오늘을 판단한다 (UTC 로는 전날이어도)", () => {
    // 2026-12-01 23:30 UTC = 2026-12-02 08:30 JST → 오늘은 12-02
    const now = new Date("2026-12-01T23:30:00Z");
    expect(validateApplication(range("2026-12-02", "2026-12-09"), opts, now).ok).toBe(false);
  });

  it("끝이 시작보다 앞이면 거절", () => {
    expect(validateApplication(range("2026-12-10", "2026-12-03"), opts, FIXED_NOW).ok).toBe(false);
  });

  it("최대 범위(60일)를 넘으면 거절", () => {
    expect(validateApplication(range("2026-12-02", "2027-03-01"), opts, FIXED_NOW).ok).toBe(false);
  });

  it("규칙은 설정값을 따른다 (minRangeDays=3 이면 3일 허용)", () => {
    const custom = { ...opts, delivery: { ...opts.delivery, minRangeDays: 3 } };
    expect(validateApplication(range("2026-12-02", "2026-12-04"), custom, FIXED_NOW).ok).toBe(true);
  });

  it("시작일이 너무 먼 미래(설정 maxFutureDays 밖)면 거절", () => {
    const r = validateApplication(range("2029-01-01", "2029-01-10"), opts, FIXED_NOW);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.rangeStart).toBeDefined();
  });
});

describe("입주일과 배송 범위 (오너 답변 5)", () => {
  it("배송 희망 시작일이 입주일보다 앞이면 거절", () => {
    const r = validateApplication(range("2026-12-05", "2026-12-11", "2026-12-06"), opts, FIXED_NOW);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.rangeStart).toMatch(/입주일/);
  });

  it("시작일이 입주일과 같거나 뒤면 통과 (입주일이 과거여도)", () => {
    expect(validateApplication(range("2026-12-05", "2026-12-11", "2026-12-05"), opts, FIXED_NOW).ok).toBe(true);
    expect(validateApplication(range("2026-12-05", "2026-12-11", "2026-11-20"), opts, FIXED_NOW).ok).toBe(true);
  });

  it("범위를 안 바꾼 수정이라도 입주일을 시작일 뒤로 옮기면 거절", () => {
    const later = new Date("2026-12-20T01:00:00Z");
    const r = validateApplication(range("2026-12-05", "2026-12-11", "2026-12-08"), opts, later, savedData());
    expect(r.ok).toBe(false);
  });
});

describe("입주일의 연도 범위 (L2)", () => {
  it("0001년·9999년 같은 값은 거절", () => {
    for (const d of ["0001-01-01", "9999-12-31"]) {
      const r = validateApplication(sampleForm({ moveInDate: d }), opts, FIXED_NOW);
      expect(r.ok, d).toBe(false);
      if (!r.ok) expect(r.errors.moveInDate).toBeDefined();
    }
  });

  it("1년 전 ~ 2년 뒤 안은 통과 (범위 규칙은 따로)", () => {
    expect(validateApplication(range("2026-12-05", "2026-12-11", "2025-12-05"), opts, FIXED_NOW).ok).toBe(true);
    expect(validateApplication(range("2026-12-05", "2026-12-11", "2025-11-30"), opts, FIXED_NOW).ok).toBe(false);
  });
});

describe("항목 검사", () => {
  it("필수 항목이 비면 거절", () => {
    const r = validateApplication(sampleForm({ name: "  ", addressJa: "" }), opts, FIXED_NOW);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors.name).toBeDefined();
      expect(r.errors.addressJa).toBeDefined();
    }
  });

  it("기본 가전은 1~4개 고른다 (fix/faq-prices, 대표의 답). 1개·4개는 그대로, 0개·목록에 없는 값은 오류", () => {
    for (const sent of [["washer"], ["washer", "fridge", "microwave", "rice_cooker"], ["fridge_onedoor_40", "rice_cooker"]]) {
      const r = validateApplication(sampleForm({ basicAppliances: sent }), opts, FIXED_NOW);
      expect(r.ok, String(sent)).toBe(true);
      if (r.ok) expect(r.value.basicAppliances).toEqual(sent);
    }
    for (const [sent, msg] of [[[], "1~4개"], [["washer", "tv"], "목록에 없는"], [["", ""], "1~4개"]] as const) {
      const r = validateApplication(sampleForm({ basicAppliances: [...sent] }), opts, FIXED_NOW);
      expect(r.ok, String(sent)).toBe(false);
      if (!r.ok) expect(r.errors.basicAppliances).toContain(msg);
    }
  });

  it("냉장고와 원도어 소형 냉장고(40L)는 둘 중 하나 (둘 다는 오류)", () => {
    const r = validateApplication(sampleForm({ basicAppliances: ["washer", "fridge", "fridge_onedoor_40"] }), opts, FIXED_NOW);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.basicAppliances).toContain("하나만");
  });

  it("서비스 이용 종류는 파이팅렌탈·기타 두 가지 (오너 답변 4)", () => {
    expect(opts.serviceTypes.map((s) => s.label)).toEqual(["파이팅렌탈", "기타"]);
    expect(validateApplication(sampleForm({ serviceType: "unknown" }), opts, FIXED_NOW).ok).toBe(false);
  });

  it("개인정보 동의가 없으면 거절", () => {
    expect(validateApplication(sampleForm({ privacyConsent: "" }), opts, FIXED_NOW).ok).toBe(false);
  });

  it("값을 정리해서 돌려준다 (공백 제거·숫자·불리언)", () => {
    const r = validateApplication(sampleForm({ name: "  테스트 홍길동 ", residentsCount: "2" }), opts, FIXED_NOW);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.name).toBe("테스트 홍길동");
      expect(r.value.residentsCount).toBe(2);
      expect(r.value.wantsDiscount).toBe(true);
      expect(r.value.elevator).toBe(true);
    }
  });

  it("범위를 바꾸지 않은 수정은 오늘 기준 검사를 건너뛴다", () => {
    const later = new Date("2026-12-20T01:00:00Z");
    const r = validateApplication(sampleForm(), opts, later, savedData());
    expect(r.ok).toBe(true);
  });
});

describe("배송 시간대 (오너 답변 1)", () => {
  it("오전 8~13시, 오후 13~19시 두 가지뿐", () => {
    expect(opts.timeSlots.map((s) => [s.id, s.start, s.end])).toEqual([
      ["am", "08:00", "13:00"],
      ["pm", "13:00", "19:00"],
    ]);
  });
});
