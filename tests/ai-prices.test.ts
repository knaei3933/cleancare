import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readCombo, TAX_NOTE } from "../src/lib/ai/combo";
import { faqEntries, SELECT_MARKER } from "../src/lib/ai/faq-select";
import { isItemListEntry } from "../src/lib/ai/item-prices";
import { readItemsAsk } from "../src/lib/ai/items";
import { checkFaqGenAnswer, FAQ_GEN_MARKER, kakaoReply } from "../src/lib/ai/kakao-reply";
import { fillFaq } from "../src/lib/ai/knowledge";
import { AI_PRICES_FALLBACK_LOG, AI_PRICES_TTL_MS, aiPrices, forgetAiPrices } from "../src/lib/ai/prices";
import { HANDOFF_TEXT } from "../src/lib/ai/policy";
import { aiRuntime } from "../src/lib/ai/runtime";
import type { Db } from "../src/lib/db";
import { DEFAULT_PRICES, loadPrices, savePrices, type PriceSettings } from "../src/lib/estimate";
import { createTestDb } from "./db-helper";
import { isJudge, startFakeLlm, type FakeRequest } from "./fake-llm";

/**
 * REVIEW-ai-items M1: 카카오 AI 의 값 = 신청서·견적과 같은 가격 설정 (loadPrices(db) = /admin/prices).
 * DB 는 시험용 (메모리 PGlite), 값은 시험용으로 바꾼 가짜 값. 본번 DB·손님의 값은 쓰지 않는다. AI 는 127.0.0.1 의 가짜 서버.
 */
const ROOT = path.resolve(import.meta.dirname, "..");
const RAW = readFileSync(path.join(ROOT, "content/ai/faq-ko.md"), "utf8");
const APPLY = "https://example.test/apply";

/** 대표가 /admin/prices 에서 바꾼 것처럼 (가짜 값) */
function changed(): PriceSettings {
  const p = structuredClone(DEFAULT_PRICES);
  p.addons.vacuum = 4500;
  p.addons.tv32 = 18000;
  p.addons.oven = 7500;
  p.addons.bed_single = 17000;
  p.addons.curtain = 5500;
  p.addons.underbed_storage = 2500;
  p.terms["1y"].base.non_affiliate = 46000;
  p.terms["1y"].upgradeWasher = 8000;
  p.floorSheet = 12500;
  return p;
}

let db: Db;
beforeEach(async () => {
  forgetAiPrices();
  db = await createTestDb();
});
const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
  vi.restoreAllMocks();
  forgetAiPrices();
});

describe("aiPrices: DB 의 값 (loadPrices) · 짧은 기억 · 못 읽으면 처음 값", () => {
  it("DB 에 저장한 값을 돌려준다 (견적과 같은 loadPrices)", async () => {
    await savePrices(db, changed());
    const p = await aiPrices(async () => db);
    expect(p).toEqual(await loadPrices(db));
    expect(p.addons.vacuum).toBe(4500);
  });

  it("저장한 것이 없으면 처음 값", async () => {
    expect(await aiPrices(async () => db)).toEqual(DEFAULT_PRICES);
  });

  it("짧게 기억하고 (TTL 안은 DB 를 다시 읽지 않는다), TTL 이 지나거나 관리 화면이 저장하면 (forgetAiPrices) 새 값", async () => {
    let t = 1_000_000;
    const now = () => t;
    expect((await aiPrices(async () => db, now)).addons.vacuum).toBe(4000);
    await savePrices(db, changed());
    t += AI_PRICES_TTL_MS - 1;
    expect((await aiPrices(async () => db, now)).addons.vacuum).toBe(4000); // 아직 기억
    t += 2;
    expect((await aiPrices(async () => db, now)).addons.vacuum).toBe(4500); // TTL 지남
    await savePrices(db, DEFAULT_PRICES);
    forgetAiPrices(); // app/admin/prices/actions.ts 가 저장 뒤에 부른다
    expect((await aiPrices(async () => db, now)).addons.vacuum).toBe(4000);
  });

  it("TTL 은 수십 초 (관리 화면에서 바꾼 뒤 오래 남지 않게)", () => {
    expect(AI_PRICES_TTL_MS).toBeGreaterThan(0);
    expect(AI_PRICES_TTL_MS).toBeLessThanOrEqual(60_000);
  });

  it("DB 를 못 읽으면 처음 값 + 로그 한 줄 (값·오류의 글 없음, 1분에 한 줄까지). 실패는 기억하지 않는다", async () => {
    const warns: string[] = [];
    vi.spyOn(console, "warn").mockImplementation((...a) => void warns.push(a.map(String).join(" ")));
    let t = 5_000_000;
    const now = () => t;
    const broken = async (): Promise<Db> => {
      throw new Error("connect ECONNREFUSED secret-host:5432 password=xyz");
    };
    expect(await aiPrices(broken, now)).toEqual(DEFAULT_PRICES);
    expect(await aiPrices(async () => ({ query: async () => { throw new Error("relation does not exist"); } }) as unknown as Db, now)).toEqual(DEFAULT_PRICES);
    expect(warns).toEqual([AI_PRICES_FALLBACK_LOG]);
    expect(warns.join(" ")).not.toMatch(/secret|password|5432|relation|4,?000/);
    // 다음에 DB 가 돌아오면 바로 그 값 (실패를 기억하지 않았다)
    await savePrices(db, changed());
    expect((await aiPrices(async () => db, now)).addons.vacuum).toBe(4500);
    // 1분이 지나 또 실패하면 또 한 줄
    forgetAiPrices();
    t += 60_000;
    await aiPrices(broken, now);
    expect(warns).toHaveLength(2);
  });

  it("못 읽었을 때 돌려준 처음 값을 고쳐도 DEFAULT_PRICES 는 그대로 (복사)", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const p = await aiPrices(async () => {
      throw new Error("x");
    });
    p.addons.vacuum = 1;
    expect(DEFAULT_PRICES.addons.vacuum).toBe(4000);
  });
});

describe("DB 의 값을 바꾸면 FAQ·목록·품목 하나·계산·검산이 모두 그 값", () => {
  const p = changed();
  const faq = fillFaq(RAW, APPLY, p);
  const entries = faqEntries(faq);
  const line = (head: string) => entries.find((e) => e.startsWith(head))!;

  it("FAQ 의 목록 두 줄 ({{ITEM_PRICES}})", () => {
    const lists = entries.filter(isItemListEntry);
    expect(lists[0]).toContain("청소기 4,500엔");
    expect(lists[0]).toContain("TV (32인치) 18,000엔");
    expect(lists[1]).toContain("(싱글) 17,000엔");
    expect(lists[1]).toContain("커텐 5,500엔");
  });

  it("FAQ 의 손으로 적은 문장의 금액 ({{PRICE:…}}): 새 값, 예전 값은 남지 않는다", () => {
    expect(line("추가가전의")).toContain("청소기(유선 스틱형) 4,500엔");
    expect(line("TV 렌탈의")).toContain("각 18,000엔");
    expect(line("주방·생활")).toContain("오븐 7,500엔");
    expect(line("침대 렌탈(1년)")).toContain("싱글침대(프레임 또는 스노코) 17,000엔");
    expect(line("수납·커튼")).toContain("커튼 5,500엔");
    expect(line("침대 밑 수납함")).toContain("1개 2,500엔이며, 여러 개는 1개 2,500엔 × 개수");
    expect(line("용량 업의")).toContain("세탁기 6~7kg 8,000엔");
    expect(line("바닥보호카펫")).toContain("6조 12,500엔");
    // 기본 요금과 세금 포함 (견적과 같은 계산: 1엔 미만 버림)
    expect(line("가전렌탈 1년의")).toContain("비제휴부동산 이용 고객 46,000엔(세금 포함 50,600엔)");
    expect(line("가격 안내:")).toContain("비제휴부동산 이용 고객 50,600엔");
    expect(line("가격 안내:")).toContain("세금 별도 금액은 비제휴 46,000엔");
    // 가구의 폭 (함께 고를 품목인 방석·전기담요는 빼고): 가장 작은 것 = 수납함 2,500엔 (손으로 고른 품목의 값에서 계산), 가장 큰 것 = 세미더블 26,000엔
    const furnitureMin = Math.min(...["bed_single", "bed_semidouble", "desk_100", "desk_120", "underbed_storage", "floor_desk_chair", "tv_stand", "shelf_3", "hanger_rack", "curtain"].map((id) => p.addons[id] as number));
    expect(furnitureMin).toBe(2500);
    expect(line("가구·생활상품")).toContain("2,500엔부터 26,000엔까지");
    for (const e of entries) {
      expect(e, e.slice(0, 20)).not.toMatch(/\{\{|\}\}/);
      expect(e, e.slice(0, 20)).not.toContain("청소기(유선 스틱형) 4,000엔");
    }
  });

  it("목록·품목 하나의 답 (readItemsAsk)", () => {
    expect(readItemsAsk("추가렌탈 뭐 있어요?", faq, APPLY, p)!.text).toContain("· 청소기 4,500엔");
    expect(readItemsAsk("TV 빌리면 얼마?", faq, APPLY, p)!.text).toBe(`TV (32인치) 렌탈의 안내 기준 금액(1년)은 1개 18,000엔입니다. ${TAX_NOTE}`);
    expect(readItemsAsk("가구 렌탈 얼마예요?", faq, APPLY, p)!.text).toContain("(싱글) 17,000엔");
  });

  it("조합의 계산과 합계 (readCombo) — 새 값으로, FAQ 와 같아 계산한다", () => {
    const c = readCombo("TV랑 오븐 빌리면 얼마예요?", faq, p)!;
    expect(c.mode).toBe("exact");
    expect(c.totals).toEqual(["25500엔"]);
    const b = readCombo("가전 기본렌탈 2개에 서큘레이터 추가하면?", faq, p)!;
    expect(b.text).toContain("비제휴 46,000엔");
    expect(b.totals).toContain("50000엔");
  });

  it("검산: AI 가 예전 값(4,000엔)을 말하면 걸린다 (FAQ 에 없는 값)", () => {
    const l = line("추가가전의");
    expect(checkFaqGenAnswer(l, faq, [l]).ok).toBe(true); // 새 값의 FAQ 문장 그대로는 지난다
    expect(checkFaqGenAnswer(l.replace("청소기(유선 스틱형) 4,500엔", "청소기(유선 스틱형) 4,000엔"), faq, [l])).toMatchObject({ ok: false, reason: "AMOUNT" });
  });

  it("FAQ 와 계산의 값이 다르면 (FAQ 는 처음 값, 계산은 새 값) 계산하지 않는다 — 서로 다른 출처를 섞지 않는다", () => {
    expect(readCombo("TV랑 오븐 빌리면 얼마예요?", fillFaq(RAW, APPLY), p)).toBeNull();
  });

  it("DB 에서 값을 지운 (상담, null) 품목은 합계에 넣지 않는다", () => {
    const q = structuredClone(p);
    q.addons.oven = null;
    const f = fillFaq(RAW, APPLY, q);
    expect(readCombo("TV랑 오븐 빌리면 얼마예요?", f, q)).toBeNull();
    expect(readItemsAsk("오븐 얼마예요?", f, APPLY, q)!.text).toBe(`오븐 렌탈의 금액은 상담으로 안내드립니다. ${TAX_NOTE}`);
    expect(faqEntries(f).filter(isItemListEntry)[0]).toContain("오븐 상담");
  });
});

describe("kakaoReply·aiRuntime: DB 의 값을 바꾸면 챗봇의 답도 바뀐다 (가짜 AI)", () => {
  const sysOf = (q: FakeRequest) => String(q.body?.messages?.[0]?.content ?? "");

  it("aiRuntime(…, prices): faq() 와 reply.prices 가 그 값", async () => {
    await savePrices(db, changed());
    const prices = await aiPrices(async () => db);
    const rt = aiRuntime({}, ROOT, prices);
    expect(rt.reply.prices).toEqual(prices);
    expect(rt.reply.faq()).toContain("청소기(유선 스틱형) 4,500엔");
    expect(aiRuntime({}, ROOT).reply.faq()).toContain("청소기(유선 스틱형) 4,000엔");
  });

  it("같은 물음: 처음 값 → 17,000엔 / DB 에서 바꾼 뒤 → 18,000엔 (AI 없이), 조합은 AI 의 답의 검산도 새 합계", async () => {
    const f = await startFakeLlm((q) => (sysOf(q).startsWith(SELECT_MARKER) ? { content: "1" } : sysOf(q).startsWith(FAQ_GEN_MARKER) ? { content: "안내 기준 금액(1년)은 TV (32인치) 18,000엔 × 1개 = 18,000엔, 오븐 7,500엔 × 1개 = 7,500엔, 합계 25,500엔입니다." } : isJudge(q) ? { content: "아니요" } : { content: HANDOFF_TEXT }));
    closers.push(f.close);
    const llm = { baseUrl: f.baseUrl, model: "m", apiKey: null, timeoutMs: 2000 };
    const before = aiRuntime({}, ROOT, await aiPrices(async () => db)).reply;
    expect(await kakaoReply("TV 빌리면 얼마?", { ...before, llm })).toEqual({ kind: "answer", text: `TV (32인치) 렌탈의 안내 기준 금액(1년)은 1개 17,000엔입니다. ${TAX_NOTE}` });

    await savePrices(db, changed());
    forgetAiPrices();
    const after = aiRuntime({}, ROOT, await aiPrices(async () => db)).reply;
    expect(await kakaoReply("TV 빌리면 얼마?", { ...after, llm })).toEqual({ kind: "answer", text: `TV (32인치) 렌탈의 안내 기준 금액(1년)은 1개 18,000엔입니다. ${TAX_NOTE}` });
    const combo = await kakaoReply("TV랑 오븐 빌리면 얼마예요?", { ...after, llm });
    expect((combo as { text: string }).text).toContain("합계 25,500엔");

    // 처음 값의 FAQ 에서는 같은 AI 의 답(새 값)이 검산·검사에 걸려 계산한 문장(17,000+7,000=24,000)으로 간다
    const old = await kakaoReply("TV랑 오븐 빌리면 얼마예요?", { ...before, llm });
    expect((old as { text: string }).text).toContain("합계 24,000엔");
    expect((old as { text: string }).text).not.toContain("25,500");
  });

  it("DB 를 못 읽으면 처음 값으로 답한다", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const prices = await aiPrices(async () => {
      throw new Error("down");
    });
    const reply = aiRuntime({}, ROOT, prices).reply;
    expect(await kakaoReply("TV 빌리면 얼마?", { ...reply, llm: null })).toEqual({ kind: "answer", text: `TV (32인치) 렌탈의 안내 기준 금액(1년)은 1개 17,000엔입니다. ${TAX_NOTE}` });
  });
});
