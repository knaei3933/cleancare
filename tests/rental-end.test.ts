import { describe, expect, it } from "vitest";
import { oneYearExtensionPrice, parseRentalEndChoice, rentalEndNotice, rentalEndNeedsAttention, rentalEndWindow, validateRentalEndInput } from "@/src/lib/rental-end";

const basePick = { status: "approved" as const, endContactedAt: null, endChoice: null };

describe("rental end window", () => {
  it("includes the 30th and 45th day and excludes outside dates", () => {
    expect(rentalEndWindow("2026-12-10", "2026-11-10")).toMatchObject({ dueDays: 30, start: "2026-10-26", end: "2026-11-10" });
    expect(rentalEndWindow("2026-12-10", "2026-10-26")).toMatchObject({ dueDays: 45 });
    expect(rentalEndWindow("2026-12-10", "2026-10-25")).toBeNull();
    expect(rentalEndWindow("2026-12-10", "2026-11-11")).toBeNull();
  });

  it("keeps an open customer choice visible even after the normal window", () => {
    const v = {
      ...basePick,
      pickup: { date: "2027-02-10", manual: false },
      endChoice: { status: "requested" as const, seq: 1, choice: "extend" as const, note: "", move: null, requestedAt: new Date("2026-12-01T00:00:00Z"), decidedAt: null, decisionNote: "" },
    };
    expect(rentalEndNeedsAttention(v, "2026-12-01")?.dueDays).toBe(71);
    expect(rentalEndNeedsAttention({ ...v, endChoice: { ...v.endChoice!, status: "declined" } }, "2026-12-01")).toBeNull();
  });
});

describe("customer rental-end input", () => {
  it("requires move addresses only for moving", () => {
    const r = validateRentalEndInput({ choice: "move", note: "", fromAddress: "Old 1", toAddress: "", toBuilding: "", toRoom: "" });
    expect(r).toMatchObject({ ok: false });
    const ok = validateRentalEndInput({ choice: "move", note: "가전만", fromAddress: "Old 1", fromBuilding: "Old", fromRoom: "101", toAddress: "New 2", toBuilding: "New", toRoom: "202" });
    expect(ok).toMatchObject({ ok: true });
    expect(ok.ok && ok.value.move).toMatchObject({ fromBuilding: "Old", toRoom: "202" });
    expect(validateRentalEndInput({ choice: "pickup", note: "12월말이 좋습니다", move: null })).toEqual({ ok: true, value: { choice: "pickup", note: "12월말이 좋습니다", move: null } });
    expect(validateRentalEndInput({ choice: "unknown" })).toMatchObject({ ok: false });
  });

  it("round-trips the saved choice and rejects malformed values", () => {
    const saved = {
      seq: 3,
      status: "requested",
      choice: "move",
      note: "fragile",
      requestedAt: "2026-12-01T01:00:00.000Z",
      move: { fromAddress: "Old", fromBuilding: "Old", fromRoom: "101", toAddress: "New", toBuilding: "New", toRoom: "202" },
    };
    const parsed = parseRentalEndChoice(saved);
    expect(parsed).toMatchObject({ seq: 3, status: "requested", choice: "move", move: { toRoom: "202" } });
    expect(parseRentalEndChoice({ ...saved, status: "unknown" })).toBeNull();
    expect(parseRentalEndChoice({ ...saved, requestedAt: "" })).toBeNull();
  });
});

describe("extension price and operator notice", () => {
  it("uses 80 percent of the first-year price and floors fractions", () => {
    expect(oneYearExtensionPrice(45000)).toBe(36000);
    expect(oneYearExtensionPrice(40000)).toBe(32000);
    expect(oneYearExtensionPrice(12345)).toBe(9876);
    expect(oneYearExtensionPrice(null)).toBeNull();
  });

  it("makes one copyable message with four choices and the /my link", () => {
    const text = rentalEndNotice({ refNo: "CC234567", pickup: { date: "2026-12-10", manual: true }, data: { name: "가상" } as never, endChoice: null }, "https://example.test/my#v=demo", 36000);
    expect(text).toContain("CC234567");
    expect(text).toContain("회수 예정일은 2026-12-10");
    for (const word of ["회수", "연장", "구매", "운반", "80%", "https://example.test/my#v=demo"]) expect(text).toContain(word);
    expect(text).not.toContain("10.10.");
    expect(text).not.toContain("계좌");
  });
});
