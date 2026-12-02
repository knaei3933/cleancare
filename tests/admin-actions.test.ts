import { describe, expect, it } from "vitest";
import { adminBucketFor, kakaoMatchHint, nextActionFor } from "@/src/lib/admin-actions";
import type { ApplicationView } from "@/src/lib/applications";
import { flowStage, type PaymentStatus } from "@/src/lib/flow";

type Minimal = Pick<ApplicationView, "status" | "cancelRequested" | "changeRequested" | "payment" | "deliveredAt" | "completedAt" | "estimate" | "estimateRequired">;

function app(v: Partial<Minimal> & { paymentStatus?: PaymentStatus; paymentDue?: string | null; estimateState?: "none" | "draft" | "awaiting" | "agreed" }): Minimal {
  const estimate =
    v.estimateState === undefined || v.estimateState === "none"
      ? null
      : {
          version: 1,
          tier: "affiliate" as const,
          lines: [],
          taxRate: 10,
          subtotal: 1000,
          tax: 100,
          total: 1100,
          stale: v.estimateState === "draft",
          issuedAt: new Date("2026-01-01T09:00:00Z"),
          agreedVersion: v.estimateState === "agreed" ? 1 : null,
          agreedAt: v.estimateState === "agreed" ? new Date("2026-01-01T10:00:00Z") : null,
        };
  return {
    status: v.status ?? "pending",
    cancelRequested: v.cancelRequested ?? false,
    changeRequested: false,
    payment: { status: v.paymentStatus ?? "none", amount: null, dueDate: v.paymentDue ?? null, paid: null, refundAmount: null, refundedAt: null },
    deliveredAt: v.deliveredAt ?? null,
    completedAt: v.completedAt ?? null,
    estimate,
    estimateRequired: v.estimateRequired ?? true,
  };
}

function withStage(v: Minimal) {
  return {
    ...v,
    stage: flowStage({
      status: v.status,
      cancelRequested: v.cancelRequested,
      estimateStage: v.estimate && v.estimate.stale ? "draft" : v.estimate && v.estimate.agreedVersion === v.estimate.version ? "agreed" : v.estimate ? "awaiting" : "none",
      paymentStatus: v.payment.status,
      deliveredAt: v.deliveredAt,
      proposal: "none",
    }),
  };
}

describe("admin next action", () => {
  it("asks for a new estimate when the customer changed the application", () => {
    const v = withStage(app({ estimateState: "draft" }));
    expect(nextActionFor(v)).toBe("견적을 만들어 보내기");
    expect(adminBucketFor(v)).toBe("owner");
  });

  it("separates waiting on the customer from waiting on the owner", () => {
    const customer = withStage(app({ estimateState: "awaiting" }));
    const owner = withStage(app({ estimateState: "agreed" }));
    expect(nextActionFor(customer)).toBe("고객의 견적 동의 기다리기");
    expect(adminBucketFor(customer)).toBe("customer");
    expect(nextActionFor(owner)).toBe("배송일을 골라 확정 요청");
    expect(adminBucketFor(owner)).toBe("owner");
  });

  it("shows payment follow-up before delivery completion", () => {
    const awaiting = withStage(app({ status: "approved", paymentStatus: "awaiting", paymentDue: "2026-01-01" }));
    const paid = withStage(app({ status: "approved", paymentStatus: "confirmed", deliveredAt: null }));
    expect(nextActionFor({ ...awaiting, overdue: true })).toBe("입금 기한 확인·고객 연락");
    expect(adminBucketFor(awaiting)).toBe("payment");
    expect(nextActionFor(paid)).toBe("납품 완료 입력");
  });

  it("puts cancel review in the issue bucket", () => {
    const v = withStage(app({ cancelRequested: true }));
    expect(nextActionFor(v)).toBe("취소 요청 확인");
    expect(adminBucketFor(v)).toBe("issue");
  });

  it("keeps closed work without refund out of the action buckets", () => {
    const v = withStage(app({ status: "cancelled" }));
    expect(adminBucketFor(v)).toBe("closed");
    expect(nextActionFor(v)).toBe("종결된 신청 확인");
  });
});

describe("kakao manual match hint", () => {
  it("uses the reference number and customer-entered identifiers without creating a link", () => {
    const v = {
      refNo: "CC234567",
      kakaoLinked: false,
      data: { name: "고객", kakaoId: "clean-care", phone: "090-0000-0000" },
    } as Parameters<typeof kakaoMatchHint>[0];
    expect(kakaoMatchHint(v)).toContain("CC234567");
    expect(kakaoMatchHint(v)).toContain("clean-care");
    expect(kakaoMatchHint(v)).toContain("6자리 코드");
  });

  it("tells the operator to confirm the reference number when already linked", () => {
    const v = {
      refNo: "CC234567",
      kakaoLinked: true,
      data: { name: "고객", kakaoId: "clean-care", phone: "" },
    } as Parameters<typeof kakaoMatchHint>[0];
    expect(kakaoMatchHint(v)).toContain("다시 확인");
  });
});
