import { describe, expect, it } from "vitest";
import path from "node:path";
import { applyUrlFromEnv, APPLY_URL_FALLBACK, faqForPrompt, fillFaq, KAKAO_CHAT_URL } from "../src/lib/ai/knowledge";
import { aiRuntime } from "../src/lib/ai/runtime";
import { faqEntries } from "../src/lib/ai/faq-select";
import { checkAnswer } from "../src/lib/ai/policy";

/**
 * FAQ 의 신청서 링크는 손으로 적지 않고 설정에서 채운다 (task_893b9374af28).
 * 기대값은 지시서에서: 공개 주소 + "/apply", 없으면 "카카오톡 채팅으로 신청서 링크를 보내 드립니다", 사내 주소(10.10.10.3)는 손님에게 보이지 않는다.
 * 주소는 가상의 것 (apply.example.jp).
 */
const ROOT = path.resolve(import.meta.dirname, "..");
const faqWith = (env: Record<string, string | undefined>) => aiRuntime(env, ROOT).reply.faq();

describe("applyUrlFromEnv (신청서 주소)", () => {
  it("PUBLIC_HOSTNAME 이 있으면 https://<이름>/apply", () => {
    expect(applyUrlFromEnv({ PUBLIC_HOSTNAME: "apply.example.jp" })).toBe("https://apply.example.jp/apply");
  });
  it("PUBLIC_HOSTNAME 이 APP_BASE_URL 보다 먼저", () => {
    expect(applyUrlFromEnv({ PUBLIC_HOSTNAME: "apply.example.jp", APP_BASE_URL: "https://other.example.jp" })).toBe("https://apply.example.jp/apply");
  });
  it("PUBLIC_HOSTNAME 이 없으면 공개 APP_BASE_URL + /apply (끝의 / 는 하나로)", () => {
    expect(applyUrlFromEnv({ APP_BASE_URL: "https://cc.example.jp/" })).toBe("https://cc.example.jp/apply");
  });
  it("아무 설정도 없으면 null", () => {
    expect(applyUrlFromEnv({})).toBeNull();
    expect(applyUrlFromEnv({ PUBLIC_HOSTNAME: "", APP_BASE_URL: "  " })).toBeNull();
  });
  it.each(["http://10.10.10.3:3330", "http://10.10.10.3", "http://192.168.1.5:3330", "http://172.20.0.2", "http://127.0.0.1:3330", "http://localhost:3330", "http://nas:3330", "http://nas.local", "http://[::1]:3330"])(
    "사내·자기 주소만 있으면 null (손님은 열 수 없다): %s",
    (v) => {
      expect(applyUrlFromEnv({ APP_BASE_URL: v })).toBeNull();
    },
  );
  it("PUBLIC_HOSTNAME 이 사내 IP 이거나 잘못된 모양이면 쓰지 않는다 (던지지 않는다)", () => {
    expect(applyUrlFromEnv({ PUBLIC_HOSTNAME: "10.10.10.3" })).toBeNull();
    expect(applyUrlFromEnv({ PUBLIC_HOSTNAME: "https://apply.example.jp/x" })).toBeNull();
  });
  it("모양이 깨진 APP_BASE_URL·http(s) 밖·사용자 정보가 든 주소는 쓰지 않는다", () => {
    expect(applyUrlFromEnv({ APP_BASE_URL: "not a url" })).toBeNull();
    expect(applyUrlFromEnv({ APP_BASE_URL: "ftp://cc.example.jp" })).toBeNull();
    expect(applyUrlFromEnv({ APP_BASE_URL: "https://u:p@cc.example.jp" })).toBeNull();
  });
});

describe("fillFaq (표시를 바꾼다)", () => {
  const SRC = "- 입주 신청은 신청서로 받습니다: {{APPLY_URL}}\n- 문의하기: {{APPLY_URL}} 또는 채팅";
  it("주소가 있으면 모든 {{APPLY_URL}} 을 그 주소로", () => {
    expect(fillFaq(SRC, "https://apply.example.jp/apply")).toBe(
      "- 입주 신청은 신청서로 받습니다: https://apply.example.jp/apply\n- 문의하기: https://apply.example.jp/apply 또는 채팅",
    );
  });
  it("주소가 없으면 카카오톡 채팅으로 보내 드린다는 글로", () => {
    expect(APPLY_URL_FALLBACK).toContain("카카오톡 채팅으로 신청서 링크를 보내 드립니다");
    const out = fillFaq(SRC, null);
    expect(out).not.toContain("{{");
    expect(out).toContain(APPLY_URL_FALLBACK);
  });
});

describe("aiRuntime 의 FAQ (AI·카카오 자동 답에 가는 글, 저장소의 content/ai/faq-ko.md)", () => {
  it("저장소의 FAQ 에는 손으로 쓴 주소 대신 {{APPLY_URL}} 이 있다", async () => {
    const { readFileSync } = await import("node:fs");
    const raw = readFileSync(path.join(ROOT, "content/ai/faq-ko.md"), "utf8");
    expect(raw).toContain("{{APPLY_URL}}");
    expect(raw).not.toContain("(여기에 신청서 링크를 적어 주세요)");
  });

  it("바꿈 있음: 공개 주소 + /apply 가 신청 줄에 들어간다", () => {
    const faq = faqWith({ PUBLIC_HOSTNAME: "apply.example.jp" });
    expect(faq).not.toContain("{{");
    expect(faqEntries(faq).find((e) => e.startsWith("입주 신청은"))).toBe("입주 신청은 신청서로 받습니다: https://apply.example.jp/apply");
  });

  it("바꿈 없음 (설정 없음): 주소 대신 카카오톡 채팅 안내, 깨진 주소·표시가 없다", () => {
    const faq = faqWith({});
    expect(faq).not.toContain("{{");
    // AI·카카오에 가는 부분 (<!-- --> 메모는 가지 않는다)
    expect(faqForPrompt(faq)).not.toMatch(/https?:\/\/\/|\/apply/);
    expect(faqEntries(faq).find((e) => e.startsWith("입주 신청은"))).toContain("카카오톡 채팅으로 신청서 링크를 보내 드립니다");
  });

  it("사내 주소만 (APP_BASE_URL=http://10.10.10.3:3330): 사내 주소를 손님에게 보이지 않는다", () => {
    const faq = faqWith({ APP_BASE_URL: "http://10.10.10.3:3330" });
    expect(faqForPrompt(faq)).not.toContain("10.10.10.3");
    expect(faq).not.toContain("{{");
    expect(faqEntries(faq).find((e) => e.startsWith("입주 신청은"))).toContain("카카오톡 채팅으로 신청서 링크를 보내 드립니다");
  });

  it("상담 가능 시간 (평일 10:00~19:00 일본 시간, 그 밖은 다음 평일)이 FAQ 항목에 있다", () => {
    const line = faqEntries(faqWith({})).find((e) => e.includes("상담 가능 시간"));
    expect(line).toBeDefined();
    for (const w of ["평일", "10:00", "19:00", "일본 시간", "다음 평일", "답변"]) expect(line).toContain(w);
  });

  it("문의하기: 카카오톡 채팅 링크(고정)가 FAQ 항목에 있다", () => {
    expect(KAKAO_CHAT_URL).toBe("http://pf.kakao.com/_cYxleX/chat");
    const line = faqEntries(faqWith({})).find((e) => e.includes(KAKAO_CHAT_URL));
    expect(line).toContain("문의하기");
  });

  it.each([
    ["공개", { PUBLIC_HOSTNAME: "apply.example.jp" }],
    ["설정 없음", {}],
    ["사내만", { APP_BASE_URL: "http://10.10.10.3:3330" }],
  ] as const)("%s: 모든 항목이 출구 검사를 그대로 지난다 (링크·시간 숫자가 FAQ 에 있는 것으로 본다)", (_n, env) => {
    const faq = faqWith(env);
    for (const e of faqEntries(faq)) expect(checkAnswer(e, faq), e.slice(0, 30)).toEqual({ ok: true, text: e });
  });

  it("AI 의 답이 상담 가능 시간과 신청서 링크를 말해도 막히지 않는다", () => {
    const faq = faqWith({ PUBLIC_HOSTNAME: "apply.example.jp" });
    expect(checkAnswer("상담 가능 시간은 평일 10:00~19:00 (일본 시간)입니다.", faq).ok).toBe(true);
    expect(checkAnswer("신청서는 https://apply.example.jp/apply 에서 적어 주세요.", faq).ok).toBe(true);
    expect(checkAnswer(`문의는 ${KAKAO_CHAT_URL} 로 해 주세요.`, faq).ok).toBe(true);
  });
});
