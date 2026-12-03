import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { validateApplication } from "../src/lib/validation";
import { stopOrderLabel } from "../src/lib/delivery-routes/display";
import { loadOptions } from "../src/lib/config";
import { PostalAndAddress } from "../app/components/ApplicationForm";
import { FIXED_NOW, sampleForm, savedData } from "./helpers";

const root = path.resolve(import.meta.dirname, "..");
const opts = loadOptions();
const missingNumber = "東京都架空区サンプル町";

describe("L1: 번지 없는 예전 신청을 /my 에서 고치기", () => {
  it("저장된 주소를 그대로 두면 다른 칸을 고쳐 저장할 수 있다", () => {
    const previous = savedData();
    previous.addressJa = missingNumber;
    const raw = sampleForm({
      addressJa: missingNumber,
      moveInDate: "2026-12-06",
      rangeStart: "2026-12-06",
      rangeEnd: "2026-12-12",
    });
    raw.deliveryCandidates = ["2026-12-12|am"];
    const r = validateApplication(raw, opts, FIXED_NOW, previous);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.addressJa).toBe(missingNumber);
  });

  it("고객이 번지 없는 다른 주소로 바꾸면 거절한다", () => {
    const previous = savedData();
    previous.addressJa = missingNumber;
    const raw = sampleForm({ addressJa: "東京都架空区サンプル町の別の建物" });
    const r = validateApplication(raw, opts, FIXED_NOW, previous);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.addressJa).toBe("번지·건물 번호까지 입력해 주세요.");
  });

  it("고쳐야 하는 주소 칸 위에서 어디에 무엇을 넣는지 알려 준다", () => {
    const html = renderToStaticMarkup(
      createElement(PostalAndAddress, {
        postal: "100-0001",
        address: missingNumber,
        postalOptional: true,
        needsNumberHint: true,
      }),
    );
    expect(html).toContain("address-number-hint");
    expect(html).toContain("지금 저장된 주소에는 번지·건물 번호가 없습니다");
    expect(html).toContain("이 주소 칸 끝에 이어서 적어 주세요");
    expect(html).toContain('id="addressJa"');
  });

  it("새 신청의 빈 주소에는 '저장된 주소' 라는 안내를 보이지 않는다", () => {
    const html = renderToStaticMarkup(
      createElement(PostalAndAddress, { postal: "100-0001", address: "", postalOptional: false, needsNumberHint: false }),
    );
    expect(html).not.toContain("지금 저장된 주소에는");
  });
});

describe("L2: 루트·드라이버 화면의 한국어", () => {
  it("첫 집은 첫 번째, 다음은 번째로 부른다", () => {
    expect(stopOrderLabel(1)).toBe("첫 번째");
    expect(stopOrderLabel(2)).toBe("2번째");
  });

  it("어색했던 문장을 루트와 드라이버 화면에서 없앤다", () => {
    const sources = [
      readFileSync(path.join(root, "app/admin/delivery-routes/RouteEditor.tsx"), "utf8"),
      readFileSync(path.join(root, "app/driver/r/[token]/DriverClient.tsx"), "utf8"),
    ];
    const joined = sources.join("\n");
    for (const old of ["다른 곳에 배정된 신청은 없습니다", "곳째", "기사에게 뺄 곳", 'return "끝"', "끝 {", "연 {"]) {
      expect(joined, old).not.toContain(old);
    }
    expect(joined).toContain("추가할 신청이 없습니다");
    expect(joined).toContain("기사 링크에서 빠질 곳");
    expect(joined).toContain('return "완료"');
  });
});

describe("L3: 드라이버 링크 목록의 줄", () => {
  it("만료·마지막 열람·보안 안내를 각각의 줄로 마크업한다", () => {
    const source = readFileSync(path.join(root, "app/admin/delivery-routes/RouteEditor.tsx"), "utf8");
    expect(source).toContain('className="driver-link-meta"');
    expect(source).toContain("만료 ");
    expect(source).toContain("마지막 열람 ");
    expect(source).not.toContain("끝 ");
    expect(source).not.toContain("연 ");
  });
});

describe("L4: 날짜 칸의 낱말 잘림", () => {
  it("날짜 두 칸은 줄을 유지하고 입력 칸은 줄어들 수 있다", () => {
    const css = readFileSync(path.join(root, "app/globals.css"), "utf8");
    expect(css).toContain("input[type=\"date\"] { min-width: 0; }");
    expect(css).toContain(".date-row .field > label { white-space: nowrap; }");
    const form = readFileSync(path.join(root, "app/components/ApplicationForm.tsx"), "utf8");
    expect(form).toContain('<div className="row date-row">');
  });
});
