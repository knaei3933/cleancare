import { afterEach, describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { migrate } from "../src/lib/db";
import { addAgency, agencyNames, listAgencies, removeAgency } from "../src/lib/agencies";
import { PARTNER_AGENCIES, PARTNER_AGENCIES_SEED_KEY } from "../src/lib/partner-agencies";
import { PICK_DIRECT, PICK_OTHER, validateApplication, type RawForm } from "../src/lib/validation";
import { realEstateText } from "../src/lib/display";
import { loadOptions } from "../src/lib/config";
import { faqEntries, selectFaqReply, SELECT_MARKER } from "../src/lib/ai/faq-select";
import { faqPathFromEnv, fillFaq, loadFaq } from "../src/lib/ai/knowledge";
import { HANDOFF_TEXT } from "../src/lib/ai/policy";
import { startFakeLlm, type FakeRequest } from "./fake-llm";
import { RealEstate } from "../app/components/ApplicationForm";
import { FIXED_NOW, sampleForm, setup } from "./helpers";

// fix/partner-agents: 대표가 보낸 제휴 부동산 7곳 (12/02) + 기타 (직접 입력) + 부동산 없이 직접 신청. 가상 값만 쓴다.
const SEVEN = ["타이코부동산", "MK부동산", "하우버부동산", "아주르부동산", "민트부동산", "상선부동산", "데자이아부동산"];
const opts = loadOptions();
const newForm = (over: Partial<RawForm> = {}) => {
  const f = sampleForm(over);
  delete f.realEstateVia; // 새 화면의 모양: 드롭다운(realEstatePick) + 기타일 때만 이름
  return f;
};

describe("제휴 부동산 목록 (데이터 파일 한 곳)", () => {
  it("7곳이 대표가 보낸 순서 그대로", () => {
    expect([...PARTNER_AGENCIES]).toEqual(SEVEN);
  });

  it("회사 이름만 (전화·URL·카카오 ID·메일 같은 연락처가 없다)", () => {
    for (const n of PARTNER_AGENCIES) {
      expect(n).toMatch(/^[A-Za-z가-힣]+부동산$/);
      expect(n).not.toMatch(/\d|https?:|@|www\.|kakao/i);
    }
  });
});

describe("migrate: 제휴 부동산을 한 번만 넣는다", () => {
  it("새 DB: 7곳이 이 순서로 들어간다", async () => {
    const { db } = await setup();
    expect(await agencyNames(db)).toEqual(SEVEN);
  });

  it("두 번·세 번 돌려도 행이 늘지 않는다", async () => {
    const { db } = await setup();
    await migrate(db);
    await migrate(db);
    expect(await agencyNames(db)).toEqual(SEVEN);
    const [{ n }] = await db.query<{ n: number }>("select count(*)::int as n from app_seeds where key = $1", [PARTNER_AGENCIES_SEED_KEY]);
    expect(n).toBe(1);
  });

  it("예전 DB (대표가 넣은 행이 있음): 같은 이름은 더하지 않고, 다른 행은 남기고, 7곳은 맨 앞에 이 순서로", async () => {
    const { db } = await setup();
    // 이 기능 전의 모양: 표시 없음, 대표가 넣은 행만 (7곳 중 하나와 같은 이름 포함)
    await db.query("delete from app_seeds");
    await db.query("delete from real_estate_agencies");
    await addAgency(db, "가상하우징 우메다점");
    await addAgency(db, "민트부동산");
    await addAgency(db, "샘플부동산");
    const before = await listAgencies(db);
    const mintId = before.find((a) => a.name === "민트부동산")!.id;

    await migrate(db);
    const after = await listAgencies(db);
    expect(after.map((a) => a.name)).toEqual([...SEVEN, "가상하우징 우메다점", "샘플부동산"]);
    expect(after.filter((a) => a.name === "민트부동산")).toEqual([{ id: mintId, name: "민트부동산" }]);
    for (const old of before) expect(after.some((a) => a.id === old.id && a.name === old.name)).toBe(true);

    await migrate(db);
    expect(await listAgencies(db)).toEqual(after);
  });

  it("대표가 관리 화면에서 지운 제휴 부동산은 다시 시작해도 돌아오지 않는다. 새로 넣은 이름은 맨 뒤", async () => {
    const { db } = await setup();
    const tycho = (await listAgencies(db))[0];
    expect(await removeAgency(db, tycho.id)).toEqual({ ok: true });
    expect(await addAgency(db, "가상하우징 난바점")).toEqual({ ok: true });
    await migrate(db);
    expect(await agencyNames(db)).toEqual([...SEVEN.slice(1), "가상하우징 난바점"]);
  });
});

describe("신청 검사 (서버)", () => {
  it.each(SEVEN)("목록의 %s 를 고르면 그 이름으로 저장", async (name) => {
    const { svc } = await setup();
    const res = await svc.submit(newForm({ realEstatePick: name, realEstateAgency: "남은 글자" }));
    if (!res.ok) throw new Error(res.message);
    const v = (await svc.getForAdmin(res.id))!;
    expect([v.data.realEstateVia, v.data.realEstateAgency]).toEqual(["agency", name]);
    expect(realEstateText(v.data)).toBe(name);
  });

  it("기타 + 이름: 적은 이름으로 저장 (앞뒤 빈칸은 뗀다)", () => {
    const r = validateApplication(newForm({ realEstatePick: PICK_OTHER, realEstateAgency: "  가상 기타부동산 " }), opts, FIXED_NOW, undefined, SEVEN);
    expect(r.ok).toBe(true);
    if (r.ok) expect([r.value.realEstateVia, r.value.realEstateAgency]).toEqual(["agency", "가상 기타부동산"]);
  });

  it.each([undefined, "", "   "])("기타인데 이름이 비면 (%j) 거절", (name) => {
    const r = validateApplication(newForm({ realEstatePick: PICK_OTHER, realEstateAgency: name }), opts, FIXED_NOW, undefined, SEVEN);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.realEstateAgency).toBe("이용하신 부동산의 이름을 적어 주세요.");
  });

  it("목록에 없는 이름을 드롭다운 값으로 보내면 거절 (꾸민 값)", () => {
    const r = validateApplication(newForm({ realEstatePick: "없는부동산" }), opts, FIXED_NOW, undefined, SEVEN);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.realEstateVia).toBeDefined();
  });

  it("부동산 없이 직접 신청은 그대로 된다", () => {
    const r = validateApplication(newForm({ realEstatePick: PICK_DIRECT }), opts, FIXED_NOW, undefined, SEVEN);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.realEstateVia).toBe("direct");
  });

  it("예전 신청의 목록에 없는 이름은 관리 화면에 그대로 보인다", async () => {
    const { svc } = await setup();
    const res = await svc.submit(sampleForm({ realEstateVia: "agency", realEstateAgency: "가상옛부동산" }));
    if (!res.ok) throw new Error(res.message);
    expect(realEstateText((await svc.getForAdmin(res.id))!.data)).toBe("가상옛부동산");
  });
});

describe("신청서의 드롭다운 (RealEstate)", () => {
  const render = (pick: string, otherName = "") =>
    renderToStaticMarkup(createElement(RealEstate, { agencies: SEVEN, pick, setPick: () => {}, otherName }));
  const optionValues = (html: string) => [...html.matchAll(/<option[^>]*value="([^"]*)"/g)].map((m) => m[1]);

  it("골라 주세요 → 7곳 (이 순서) → 기타 (직접 입력) → 부동산 없이 직접 신청 (맨 끝)", () => {
    const html = render("");
    expect(optionValues(html)).toEqual(["", ...SEVEN, PICK_OTHER, PICK_DIRECT]);
    expect(html).toContain('<optgroup label="제휴 부동산">');
    expect(html).toContain(">기타 (직접 입력)</option>");
    expect(html).toMatch(/>부동산 없이 직접 신청<\/option><\/select>/);
  });

  it("이름 칸은 기타일 때만 나오고, 필수", () => {
    for (const p of ["", SEVEN[0], PICK_DIRECT]) expect(render(p)).not.toContain('name="realEstateAgency"');
    const html = render(PICK_OTHER, "가상옛부동산");
    const input = /<input[^>]*name="realEstateAgency"[^>]*>/.exec(html)?.[0] ?? "";
    expect(input).toMatch(/\brequired\b/);
    expect(html).toContain('value="가상옛부동산"');
  });
});

describe("챗봇 FAQ: 제휴 부동산이 어디예요?", () => {
  const entries = faqEntries(loadFaq(faqPathFromEnv({}, process.cwd())));
  const line = entries.filter((e) => e.startsWith("제휴 부동산:"));

  it("회사 이름이 모두 들어간 줄이 하나 있다 (순서도 같다)", () => {
    expect(line).toHaveLength(1);
    const at = SEVEN.map((n) => line[0].indexOf(n));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  it("연락처는 적지 않았다 (전화·URL·메일·카카오 ID)", () => {
    expect(line[0]).not.toMatch(/https?:|www\.|@|\d{2,4}-\d{2,4}-\d{3,4}|카카오톡 ID|pf\.kakao/);
  });
});

describe("챗봇 (가짜 AI): 「제휴 부동산이 어디예요?」", () => {
  const closers: (() => Promise<void>)[] = [];
  afterEach(async () => {
    for (const c of closers.splice(0)) await c();
  });

  it("AI 가 제휴 부동산 줄을 고르면 그 줄이 그대로 나간다 (검사에 걸려 넘기지 않는다)", async () => {
    const faq = fillFaq(loadFaq(faqPathFromEnv({}, process.cwd())), null);
    const f = await startFakeLlm((r: FakeRequest) => {
      const sys = String(r.body?.messages?.[0]?.content ?? "");
      if (!sys.startsWith(SELECT_MARKER)) return { content: "모르겠어요" };
      const line = sys.split("\n").find((l) => /^\d+\. /.test(l) && l.includes("제휴 부동산:"));
      return { content: line ? line.split(".")[0] : "0" };
    });
    closers.push(f.close);
    const r = await selectFaqReply("제휴 부동산이 어디예요?", { llm: { baseUrl: f.baseUrl, model: "m", apiKey: null, timeoutMs: 2000 }, faq: () => faq });
    expect(r.kind).toBe("answer");
    if (r.kind !== "answer") return;
    expect(r.text).not.toBe(HANDOFF_TEXT);
    for (const n of SEVEN) expect(r.text).toContain(n);
  });
});
