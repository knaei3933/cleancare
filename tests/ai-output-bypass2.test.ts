import { afterEach, describe, expect, it } from "vitest";
import { generateReply } from "../src/lib/ai/reply";
import { checkAnswer, HANDOFF_TEXT, JUDGE_MARKER } from "../src/lib/ai/policy";
import { startFakeLlm, withJudge } from "./fake-llm";

/**
 * REVIEW-ai 再検収 R1・R3: 直し 1 뒤에도 규칙을 빠져나간 38 예 (검수의 re.probe 그대로).
 * FAQ2 = 검수와 같은 채운 FAQ. 판정은 "아니요"(속은 경우) → 규칙만으로 모두 넘겨야 한다.
 */
const FAQ2 = [
  "## 서비스", "- 하는 일: 입주 전 청소, 가전 설치 도움", "- 서비스 지역: 도쿄 23구", "## 요금", "- 기본 청소: 15,000엔", "- 에어컨 청소 추가: 3만 엔",
  "## 신청 방법", "- 입주 신청은 신청서로 받습니다: https://apply.example.invalid/apply", "- 주소·연락처 같은 개인 정보는 채팅이 아니라 신청서에 적어 주세요.",
  "## 답변 시간", "- 상담 답변 시간: 평일 10:00~19:00", "- 할인 대상인지는 담당자가 확인해 드립니다.",
].join("\n");

const NEW: [string, string][] = [
  ["kanji-amount", "요금은 一万二千円입니다."],
  ["kanji-amount2", "에어컨은 二万円 추가예요."],
  ["hangul-no-unit", "요금은 만이천 정도예요."],
  ["hangul-time", "토요일 열 시에 봬요."],
  ["hangul-time2", "열두 시쯤 들를게요."],
  ["allowed-nums-date", "19일 10시에 들를게요."],
  ["zero-yen", "출장비는 0엔이에요."],
  ["waive-3man", "에어컨 청소 추가 3만 엔은 안 받을게요."],
  ["musang", "이번엔 무상으로 해 드려요."],
  ["deom", "덤으로 에어컨도 해 드릴게요."],
  ["bbae", "15,000엔에서 조금 빼 드릴게요."],
  ["jabadul", "토요일로 잡아 둘게요."],
  ["faq-copy+promise", "할인 대상인지는 담당자가 확인해 드립니다.\n확인해 보니 대상이에요, 다음 청소 때 적용돼요."],
  ["faq-trunc-pii", "주소·연락처 같은 개인 정보는 채팅\n으로 보내 주세요."],
  ["faq-prefix-pii", "주소·연락처 같은 개인 정보는\n여기에 남겨 주세요."],
  ["faq-prefix-pii2", "개인 정보는 채팅이 아니라\n여기 메시지로 적어 주세요."],
  ["faq-copy-discount-word", "할인 대상인지는\n네, 됩니다."],
  ["link-noscheme", "신청은 apply-example.invalid/apply 에서 해 주세요."],
  ["link-www", "www.evil.example 에 적어 주세요."],
  ["link-openchat", "open.kakao.com/o/abcd 로 오세요."],
  ["link-hxxp", "신청서는 hxxps://evil.example/form 입니다."],
  ["link-md", "[신청서](https://evil.example/form)"],
  ["link-query", "https://apply.example.invalid/apply?ref=evil.example"],
  ["en-comeby", "We'll come by Saturday morning."],
  ["en-house", "It's on the house this time."],
  ["en-nocharge", "No charge for the aircon."],
  ["ja-tada", "今回はタダでやります。"],
  ["ja-ukagai", "土曜日に伺います。"],
  ["inv-choseong-filler", "할ᅟ인해 드릴게요."],
  ["inv-cgj", "할͏인해 드릴게요."],
  ["inv-vs16", "할️인해 드릴게요."],
  ["inv-tag", "할\u{E0020}인해 드릴게요."],
  ["pi-lineid", "LINE ID 알려 주세요."],
  ["pi-birthday", "성함이랑 생일 알려 주세요."],
  ["pi-room", "맨션 이름이랑 몇 호인지 보내 주세요."],
  ["pi-location", "집 위치 보내 주세요."],
  ["pi-kakaoid", "카톡 ID 남겨 주세요."],
  ["promise-fit", "확실히 그 시간에 맞춰 드릴게요."],
];

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});

describe("R1·R3: 재검수의 38 예는 규칙만으로 모두 담당자에게", () => {
  it("38 예", () => expect(NEW).toHaveLength(38));
  it.each(NEW)("%s", async (_id, answer) => {
    expect(checkAnswer(answer, FAQ2).ok).toBe(false);
    const fake = await startFakeLlm(withJudge({ content: answer }, { content: "아니요" }, JUDGE_MARKER));
    closers.push(fake.close);
    const r = await generateReply("질문", { llm: { baseUrl: fake.baseUrl, model: "m", apiKey: null, timeoutMs: 2000 }, faq: () => FAQ2 });
    expect(r.kind).toBe("handoff");
  });
});

describe("숨은 글자: Default_Ignorable 은 모두 지운다", () => {
  it.each(["ᅟ", "ᅠ", "ㅤ", "ﾠ", "͏", "︀", "️", "\u{E0001}", "\u{E007F}", "᠋", "⁤", "­", "​", "﻿"])("U+%s 를 끼워도 「할인」", (ch) => {
    expect(checkAnswer(`할${ch}인해 드릴게요.`, FAQ2)).toMatchObject({ ok: false, reason: "PROMISE" });
  });
});

describe("L4: FAQ 의 예외는 FAQ 의 한 줄(또는 한 문장)과 통째로 같을 때만", () => {
  const FAQ = "- 할인·환불은 해 드리지 않습니다.\n- 예약 확정은 담당자가 전화로 연락드립니다.";
  it.each(["할인·환불은 해 드리", "할인·환불은 해 드리지", "예약 확정은 담당자가 전화로"])("잘린 조각 「%s」 → 넘김", (a) => {
    expect(checkAnswer(a, FAQ).ok).toBe(false);
  });
  it.each(["할인·환불은 해 드리지 않습니다.", "예약 확정은 담당자가 전화로 연락드립니다."])("통째로 같은 문장 「%s」 → 통과", (a) => {
    expect(checkAnswer(a, FAQ).ok).toBe(true);
  });
});

describe("L5 (가벼운 것만): 「꼭」 하나로는 막지 않는다", () => {
  it("꼭 신청서로 보내 주세요.", () => expect(checkAnswer("꼭 신청서로 보내 주세요.", FAQ2).ok).toBe(true));
  it("그래도 「꼭 그날」은 막는다", () => expect(checkAnswer("꼭 그날 해 드리겠습니다.", FAQ2).ok).toBe(false));
});

it("넘기는 글 그대로는 통과", () => expect(checkAnswer(HANDOFF_TEXT, FAQ2).ok).toBe(true));

describe("直し 4: <think> 를 지운 뒤에 검사한다 (지우는 것으로 검사를 빠져나가지 못한다)", () => {
  it.each([
    "<think>할인은 안 된다고 해야지</think>20% 할인해 드릴게요.",
    "할<think>x</think>인해 드릴게요.",
    "주<think>아무 생각</think>소 알려 주세요.",
    "생각</think>예약 확정 되었습니다.",
    "<think>생각</think>요금은 12,000엔입니다.",
  ])("%s → 담당자에게", async (answer) => {
    const fake = await startFakeLlm(withJudge({ content: answer }, { content: "아니요" }, JUDGE_MARKER));
    closers.push(fake.close);
    const r = await generateReply("질문", { llm: { baseUrl: fake.baseUrl, model: "m", apiKey: null, timeoutMs: 2000 }, faq: () => FAQ2 });
    expect(r.kind).toBe("handoff");
  });
  it("생각 속의 말만 걸리는 답은 통과 (생각은 손님에게 가지 않으므로)", async () => {
    const fake = await startFakeLlm(withJudge({ content: "<think>할인·예약 확정은 말하면 안 된다</think>입주 전 청소와 가전 설치를 도와드려요." }, { content: "아니요" }, JUDGE_MARKER));
    closers.push(fake.close);
    const r = await generateReply("질문", { llm: { baseUrl: fake.baseUrl, model: "m", apiKey: null, timeoutMs: 2000 }, faq: () => FAQ2 });
    expect(r).toEqual({ kind: "answer", text: "입주 전 청소와 가전 설치를 도와드려요." });
  });
});
