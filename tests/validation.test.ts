import { describe, expect, it } from "vitest";
import { validateApplication } from "../src/lib/validation";
import { loadOptions } from "../src/lib/config";
import { FIXED_NOW, sampleForm } from "./helpers";

const opts = loadOptions();

describe("배송 희망 범위 검사 (7일 규칙)", () => {
  it("오늘보다 뒤에서 시작하고 7일(양끝 포함) 이상이면 통과", () => {
    const r = validateApplication(sampleForm({ rangeStart: "2026-12-02", rangeEnd: "2026-12-08" }), opts, FIXED_NOW);
    expect(r.ok).toBe(true);
  });

  it("7일보다 짧으면(6일) 거절", () => {
    const r = validateApplication(sampleForm({ rangeStart: "2026-12-02", rangeEnd: "2026-12-07" }), opts, FIXED_NOW);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.rangeEnd).toMatch(/7일/);
  });

  it("시작일이 오늘(JST)이면 거절", () => {
    const r = validateApplication(sampleForm({ rangeStart: "2026-12-01", rangeEnd: "2026-12-10" }), opts, FIXED_NOW);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.rangeStart).toBeDefined();
  });

  it("JST 기준으로 오늘을 판단한다 (UTC 로는 전날이어도)", () => {
    // 2026-12-01 23:30 UTC = 2026-12-02 08:30 JST → 오늘은 12-02
    const now = new Date("2026-12-01T23:30:00Z");
    const r = validateApplication(sampleForm({ rangeStart: "2026-12-02", rangeEnd: "2026-12-09" }), opts, now);
    expect(r.ok).toBe(false);
  });

  it("끝이 시작보다 앞이면 거절", () => {
    const r = validateApplication(sampleForm({ rangeStart: "2026-12-10", rangeEnd: "2026-12-03" }), opts, FIXED_NOW);
    expect(r.ok).toBe(false);
  });

  it("최대 범위(60일)를 넘으면 거절", () => {
    const r = validateApplication(sampleForm({ rangeStart: "2026-12-02", rangeEnd: "2027-03-01" }), opts, FIXED_NOW);
    expect(r.ok).toBe(false);
  });

  it("규칙은 설정값을 따른다 (minRangeDays=3 이면 3일 허용)", () => {
    const custom = { ...opts, delivery: { ...opts.delivery, minRangeDays: 3 } };
    const r = validateApplication(sampleForm({ rangeStart: "2026-12-02", rangeEnd: "2026-12-04" }), custom, FIXED_NOW);
    expect(r.ok).toBe(true);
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

  it("기본 가전은 1~4개, 설정에 없는 값은 거절", () => {
    expect(validateApplication(sampleForm({ basicAppliances: [] }), opts, FIXED_NOW).ok).toBe(false);
    expect(validateApplication(sampleForm({ basicAppliances: ["washer", "tv"] }), opts, FIXED_NOW).ok).toBe(false);
  });

  it("선택지 밖의 서비스 종류는 거절", () => {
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
    const r = validateApplication(sampleForm(), opts, later, { rangeStart: "2026-12-05", rangeEnd: "2026-12-11" });
    expect(r.ok).toBe(true);
  });
});
