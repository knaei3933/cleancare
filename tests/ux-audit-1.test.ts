import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { loadOptions } from "../src/lib/config";
import { addressNeedsMapWarning, parkingText } from "../src/lib/delivery-routes/display";
import { DriverLinkReveal } from "../src/lib/delivery-routes/link-reveal";
import { DeliveryRouteService } from "../src/lib/delivery-routes/service";
import { hasStreetNumber, validateApplication } from "../src/lib/validation";
import { CandidateRow } from "../app/admin/delivery-routes/CandidateRow";
import { RouteDateTabs } from "../app/admin/delivery-routes/RouteDateTabs";
import { PriceIntro } from "../app/admin/prices/PriceIntro";
import { bindMyHashChanges, parseMyKey } from "../app/my/my-link";
import { approveInput, FIXED_NOW, sampleForm, setup } from "./helpers";

const opts = loadOptions();

describe("M1: route 화면의 주차 표시", () => {
  it("raw id 대신 이미 있는 한국어 label 을 쓴다", () => {
    expect(parkingText({ parking: "yes", parkingNote: "10분" })).toBe("건물에 세울 수 있음 / 10분");
    expect(parkingText({ parking: "unknown" })).toBe("잘 모름");
    expect(parkingText({ parking: "" })).toBe("잘 모름");
    expect(parkingText({ parking: "yes", parkingNote: "" })).not.toContain("unknown");
  });
});

describe("M2: driver link 발행", () => {
  async function routeEnv() {
    const { db, svc } = await setup();
    const routes = new DeliveryRouteService(db, opts.timeSlots, { now: () => FIXED_NOW });
    return { db, svc, routes };
  }

  it("새 링크를 만들 때 기존 활성 링크를 같은 트랜잭션에서 취소한다", async () => {
    const env = await routeEnv();
    const submitted = await env.svc.submit(sampleForm({ addressJa: "東京都架空区サンプル町1-2-3" }));
    if (!submitted.ok) throw new Error(JSON.stringify(submitted.errors));
    expect((await env.svc.approve(submitted.id, approveInput({ deliveryDate: "2026-12-07" }))).ok).toBe(true);
    const team = await env.routes.createTeam("가상 A팀");
    if (!team.ok) throw new Error();
    const saved = await env.routes.saveRoute({
      date: "2026-12-07",
      teamId: team.teamId,
      routeVersion: null,
      applicationIds: [submitted.id],
      serviceMinutes: {},
      travelMinutes: 30,
      actor: "admin",
    });
    if (!saved.ok) throw new Error(saved.message);
    const first = await env.routes.issueDriverLink(saved.routeId);
    if (!first.ok) throw new Error(first.message);
    const second = await env.routes.issueDriverLink(saved.routeId, "admin", { revokeExisting: true });
    if (!second.ok) throw new Error(second.message);

    const rows = await env.db.query<{ token_hash: string; revoked_at: Date | null }>(
      "select token_hash, revoked_at from driver_route_links order by created_at",
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]?.revoked_at).not.toBeNull();
    expect(rows[1]?.revoked_at).toBeNull();
    expect(rows[1]?.token_hash).toHaveLength(64);
    expect(rows[1]?.token_hash).not.toBe(second.token);
    expect(JSON.stringify(rows)).not.toContain(second.token);
    expect(await env.routes.getDriverRoute(first.token)).toBeNull();
    expect((await env.routes.getDriverRoute(second.token))?.stops).toHaveLength(1);
  });
});

describe("M3: 번지 없는 일본 주소", () => {
  it("반각·전각·한자 숫자가 있으면 통과", () => {
    for (const addressJa of ["東京都架空区サンプル町1-2-3", "東京都架空区サンプル町１丁目２－３", "東京都架空区サンプル町二丁目三番", "東京都架空区六本木三丁目"]) {
      expect(hasStreetNumber(addressJa)).toBe(true);
      expect(validateApplication(sampleForm({ addressJa }), opts, FIXED_NOW).ok).toBe(true);
    }
  });

  it("番地が抜けても申込が通らないようにする", () => {
    for (const addressJa of ["東京都千代田区千代田", "東京都千代田区千代田 ", "東京都架空区サンプル町B棟"]) {
      expect(hasStreetNumber(addressJa), encodeURIComponent(addressJa)).toBe(false);
      const r = validateApplication(sampleForm({ addressJa }), opts, FIXED_NOW);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.errors.addressJa).toBe("번지·건물 번호까지 입력해 주세요.");
    }
    expect(addressNeedsMapWarning("東京都千代田区千代田")).toBe(true);
    expect(addressNeedsMapWarning("東京都千代田区千代田1-1")).toBe(false);
  });

  it("발행 화면은 URL 을 크게 한 번만 보여 주고 복사 칸을 둔다", () => {
    const html = renderToStaticMarkup(createElement(DriverLinkReveal, { url: "https://apply.example.jp/driver/r/test-token" }));
    expect(html).toContain("이 URL 은 지금만 표시됩니다");
    expect(html).toContain("URL 복사");
    expect(html).toContain("페이지를 다시 읽으면 복사할 수 없습니다");
    expect(html).toContain('value="https://apply.example.jp/driver/r/test-token"');
  });
});

describe("M1·S2·S4: route 화면 부품", () => {
  const candidate = {
    id: "01800000-0000-7000-8000-000000000001",
    refNo: "A-001",
    status: "approved",
    approvedDeliveryDate: "2026-12-07",
    approvedTimeSlotId: "am",
    name: "가상 홍길동",
    postalCode: "100-0001",
    addressJa: "東京都千代田区千代田",
    buildingNameJa: "가상맨션",
    roomNumber: "101",
    floor: "1",
    doorCode: "",
    phone: "",
    kakaoId: "sample_kakao",
    parking: "unknown",
    parkingNote: "",
    elevator: true,
    autoLock: "unknown",
    accessEpoch: 1,
    assignedElsewhere: false,
  };

  it("390px 후보 행은 번호·이름·시간대·넣기를 먼저 두고 주소는 접는다", () => {
    const html = renderToStaticMarkup(createElement(CandidateRow, { candidate, timeSlots: opts.timeSlots, onAdd: () => {} }));
    const [beforeDetails, afterDetails] = html.split("<details");
    expect(beforeDetails).toContain("A-001 가상 홍길동");
    expect(beforeDetails).toContain("오전");
    expect(afterDetails).toContain("넣기");
    expect(html).toContain("<details");
    expect(html).toContain("candidate-details");
    expect(html).toContain(">자세히</summary>");
    expect(html).toContain('lang="ja"');
    expect(html).toContain("지도에서 못 찾을 수 있음");
    expect(html).toContain("잘 모름");
  });

  it("390px 날짜 tab 에 가로 이동 표시를 둔다", () => {
    const html = renderToStaticMarkup(createElement(RouteDateTabs, { quick: ["2026-12-02", "2026-12-03"], today: "2026-12-03", date: "2026-12-03" }));
    expect(html).toContain("date-tabs-hint");
    expect(html).toContain("오늘 2026-12-03");
    expect(html).toContain("날짜로 이동");
  });
});

describe("S3: 가격 화면 첫 설명", () => {
  it("긴 문단 대신 제목과 목록으로 나눈다", () => {
    const html = renderToStaticMarkup(createElement(PriceIntro));
    expect(html).toContain('<section class="price-intro"');
    expect(html).toContain("<h2 id=\"price-intro-title\">");
    expect(html).toContain("<ul>");
    expect(html).toContain("기간 칸이 비면");
    expect(html).toContain("추가 렌탈·렌탈 가구");
    expect(html).toContain("1년 값 × 1.5");
  });
});

describe("S1: /my hash 변경", () => {
  it("t 와 v 를 구별해서 읽는다", () => {
    expect(parseMyKey("#t=abc_-")).toEqual({ kind: "t", value: "abc_-" });
    expect(parseMyKey("https://example.test/my#v=x.y_z")).toEqual({ kind: "v", value: "x.y_z" });
    expect(parseMyKey("#nothing")).toEqual({ kind: "t", value: "" });
  });

  it("hash 만 바뀌어도 listener 가 다시 읽고, 정리도 된다", () => {
    let hash = "#t=A";
    const events: [string, () => void][] = [];
    const win = {
      location: { get hash() { return hash; } },
      addEventListener: (type: string, fn: () => void) => events.push([type, fn]),
      removeEventListener: (type: string, fn: () => void) => {
        const i = events.findIndex((x) => x[0] === type && x[1] === fn);
        if (i >= 0) events.splice(i, 1);
      },
    };
    const seen: ReturnType<typeof parseMyKey>[] = [];
    const stop = bindMyHashChanges(win, (key) => seen.push(key));
    hash = "#t=B";
    events[0]?.[1]();
    stop();
    expect(seen).toEqual([{ kind: "t", value: "A" }, { kind: "t", value: "B" }]);
    expect(events).toHaveLength(0);
  });
});
