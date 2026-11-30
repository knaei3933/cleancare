import { normalizeText } from "../src/lib/ai/normalize";

/**
 * 대표님 승인 가격 가이드(cs-source/서비스_가격_CS가이드.md)에서 FAQ 와 견줄 금액만 뽑는다.
 * 저장소(공개)에는 가이드의 글을 넣지 않고, 이 함수가 뽑는 모양 그대로의 표(tests/fixtures/price-guide-amounts.json)만 넣는다.
 * 원본이 옆 폴더에 있으면 테스트가 이 함수로 다시 뽑아 표와 같은지 본다.
 */
export type GuideAmounts = {
  /** 1장의 기본 렌탈: "비제휴 1년" 등 → [세금 별도, 세금 포함] */
  base: Record<string, [number, number]>;
  /** 3장의 표: 첫 칸의 품목 → 둘째 칸의 엔 금액들 (세금 별도) */
  rows: Record<string, number[]>;
  /** 3장의 표에서 엔이 없는(통화가 적히지 않은) 품목 */
  noAmount: string[];
  /** 3장 바닥보호카펫: "6조" → 금액 */
  floorCarpet: Record<string, number>;
  /** 책상의 방석 추가 금액 */
  cushion: number;
  /** 7장 「가격 문의」 의 금액 (세금 포함, 비제휴·제휴·제휴+후기) */
  priceInquiry: number[];
  /** 가이드가 말하는 % (세금 10%·연장 80%) */
  percent: number[];
};

const num = (s: string) => Number(s.replace(/,/g, ""));
const BASE_KEYS = new Set(["비제휴", "제휴", "제휴+후기"]);
const HEADERS = new Set(["고객 조건", "항목", "품목", "서비스"]);
/** 5장(다른 서비스)의 줄: 과거 금액이라 FAQ 에 금액을 넣지 않는다 → 뽑지 않는다 */
const OTHER_SERVICE = /^(중고|에어컨|세탁기청소|귀국짐)/;

function cellYen(cell: string): number[] {
  const m = /([\d,]+(?:\/[\d,]+)*)\s*엔/.exec(cell);
  return m ? m[1].split("/").map(num) : [];
}

export function extractGuideAmounts(guide: string): GuideAmounts {
  const out: GuideAmounts = { base: {}, rows: {}, noAmount: [], floorCarpet: {}, cushion: NaN, priceInquiry: [], percent: [] };
  for (const raw of guide.split("\n")) {
    if (!raw.startsWith("|") || /^\|\s*-/.test(raw)) continue;
    const cells = raw.split("|").slice(1, -1).map((c) => normalizeText(c.replace(/\*\*/g, "")));
    if (HEADERS.has(cells[0]) || OTHER_SERVICE.test(cells[0])) continue;
    if (BASE_KEYS.has(cells[0])) {
      out.base[`${cells[0]} ${cells[1]}`] = [cellYen(cells[2])[0], cellYen(cells[3])[0]];
      continue;
    }
    const yen = cellYen(cells[1]);
    if (yen.length) out.rows[cells[0]] = yen;
    else out.noAmount.push(cells[0]);
    const cushion = /방석 추가([\d,]+)엔/.exec(cells[2] ?? "");
    if (cushion && Number.isNaN(out.cushion)) out.cushion = num(cushion[1]);
  }
  for (const m of guide.matchAll(/(\d+)조([\d,]+)엔/g)) out.floorCarpet[`${m[1]}조`] = num(m[2]);
  const inquiry = /\*\*가격 문의:\*\*[^\n]*/.exec(guide)?.[0] ?? "";
  out.priceInquiry = [...inquiry.matchAll(/([\d,]+)엔/g)].map((m) => num(m[1]));
  if (/세금10%/.test(guide)) out.percent.push(10);
  if (/기존80% 안내/.test(guide)) out.percent.push(80);
  return out;
}
