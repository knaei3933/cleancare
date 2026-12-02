import { describe, expect, it } from "vitest";
import path from "node:path";
import { applyUrlFromEnv, APPLY_URL_FALLBACK, faqForPrompt, fillFaq, findLinks, KAKAO_CHAT_URL } from "../src/lib/ai/knowledge";
import { aiRuntime } from "../src/lib/ai/runtime";
import { faqEntries } from "../src/lib/ai/faq-select";
import { answerIssues, checkAnswer } from "../src/lib/ai/policy";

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

describe("fillFaq (표시를 한 문장으로 바꾼다)", () => {
  const SRC = "- 입주 신청은 신청서로 받습니다. {{APPLY_URL}}\n- 다시: {{APPLY_URL}}";
  it("주소가 있으면 모든 {{APPLY_URL}} 을 「신청서는 <주소> 에서 적어 주세요.」로", () => {
    expect(fillFaq(SRC, "https://apply.example.jp/apply")).toBe(
      "- 입주 신청은 신청서로 받습니다. 신청서는 https://apply.example.jp/apply 에서 적어 주세요.\n- 다시: 신청서는 https://apply.example.jp/apply 에서 적어 주세요.",
    );
  });
  it("주소가 없으면 「신청서 링크는 카카오톡 채팅으로 보내 드립니다.」(REVIEW L7: 「:」 뒤에 문장이 오지 않게)", () => {
    expect(APPLY_URL_FALLBACK).toBe("신청서 링크는 카카오톡 채팅으로 보내 드립니다.");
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
    expect(faqEntries(faq).find((e) => e.startsWith("입주 신청은"))).toBe("입주 신청은 신청서로 받습니다. 신청서는 https://apply.example.jp/apply 에서 적어 주세요.");
  });

  it("바꿈 없음 (설정 없음): 주소 대신 카카오톡 채팅 안내, 깨진 주소·표시가 없다", () => {
    const faq = faqWith({});
    expect(faq).not.toContain("{{");
    // AI·카카오에 가는 부분 (<!-- --> 메모는 가지 않는다)
    expect(faqForPrompt(faq)).not.toMatch(/https?:\/\/\/|\/apply/);
    expect(faqEntries(faq).find((e) => e.startsWith("입주 신청은"))).toBe("입주 신청은 신청서로 받습니다. 신청서 링크는 카카오톡 채팅으로 보내 드립니다.");
  });

  it("사내 주소만 (APP_BASE_URL=http://10.10.10.3:3330): 사내 주소를 손님에게 보이지 않는다", () => {
    const faq = faqWith({ APP_BASE_URL: "http://10.10.10.3:3330" });
    expect(faqForPrompt(faq)).not.toContain("10.10.10.3");
    expect(faq).not.toContain("{{");
    expect(faqEntries(faq).find((e) => e.startsWith("입주 신청은"))).toBe("입주 신청은 신청서로 받습니다. 신청서 링크는 카카오톡 채팅으로 보내 드립니다.");
  });

  it("상담 가능 시간 (평일 09:00~17:00 일본 시간, 그 밖은 다음 상담 가능 시간에) — REVIEW L6·L7", () => {
    const line = faqEntries(faqWith({})).find((e) => e.includes("상담 가능 시간"));
    expect(line).toBe("상담 가능 시간은 평일 09:00~17:00(일본 시간)입니다. 그 밖의 시간(주말·일본 공휴일 포함)에 보내신 문의는 다음 상담 가능 시간에 답변드립니다.");
  });

  it("문의하기: 카카오톡 채팅 링크(고정)가 FAQ 항목에 있다", () => {
    expect(KAKAO_CHAT_URL).toBe("https://pf.kakao.com/_cYxleX/chat"); // REVIEW L5: https
    const faq = faqWith({});
    expect(faqForPrompt(faq)).toContain("## 문의하기");
    // REVIEW L7: 제목 「문의하기」 를 줄에서 되풀이하지 않는다
    expect(faqEntries(faq).find((e) => e.includes(KAKAO_CHAT_URL))).toBe(`문의는 카카오톡 채팅(${KAKAO_CHAT_URL})으로 보내 주세요.`);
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
    expect(checkAnswer("상담 가능 시간은 평일 09:00~17:00(일본 시간)입니다.", faq).ok).toBe(true);
    expect(checkAnswer("신청서는 https://apply.example.jp/apply 에서 적어 주세요.", faq).ok).toBe(true);
    expect(checkAnswer(`문의는 ${KAKAO_CHAT_URL} 로 해 주세요.`, faq).ok).toBe(true);
  });
});

/** 검수 REVIEW-faqlink.md 의 Medium 1·Low 1–4 (기대값은 검수의 「직し の 案」에서) */
describe("REVIEW-faqlink 의 직し", () => {
  it("M1: http 의 공개 APP_BASE_URL 은 링크로 쓰지 않는다 (https 만)", () => {
    expect(applyUrlFromEnv({ APP_BASE_URL: "http://cc.example.jp" })).toBeNull();
    expect(applyUrlFromEnv({ APP_BASE_URL: "https://cc.example.jp" })).toBe("https://cc.example.jp/apply");
    const faq = faqWith({ APP_BASE_URL: "http://cc.example.jp" });
    expect(faqForPrompt(faq)).not.toContain("cc.example.jp");
    expect(faqEntries(faq).find((e) => e.startsWith("입주 신청은"))).toContain(APPLY_URL_FALLBACK);
  });

  it.each(["https://[::ffff:10.10.10.3]:3330", "https://[::ffff:a0a:a03]", "https://[::ffff:8.8.8.8]", "https://router.home.arpa", "https://intake.localtest.invalid", "https://app.test", "https://site.example", "https://0x0a.0.0.3"])(
    "L1: 사내·쓸 수 없는 주소의 다른 모양도 쓰지 않는다 (APP_BASE_URL): %s",
    (v) => {
      expect(applyUrlFromEnv({ APP_BASE_URL: v })).toBeNull();
    },
  );

  it.each(["0x0a.0.0.3", "10.0.0.3", "intake.localtest.invalid", "router.home.arpa", "app.test", "site.example", "1.2.3.4"])("L1: PUBLIC_HOSTNAME 도: %s", (v) => {
    expect(applyUrlFromEnv({ PUBLIC_HOSTNAME: v })).toBeNull();
  });

  it("L2: APP_BASE_URL 의 경로는 쓰지 않는다 (origin + /apply)", () => {
    expect(applyUrlFromEnv({ APP_BASE_URL: "https://cc.example.jp/admin" })).toBe("https://cc.example.jp/apply");
    expect(applyUrlFromEnv({ APP_BASE_URL: "https://cc.example.jp:8443/x/y/?q=1#h" })).toBe("https://cc.example.jp:8443/apply");
  });

  it("L3: 링크 바로 뒤의 한국어 조사는 링크가 아니다", () => {
    expect(findLinks("https://apply.example.jp/apply에서 적어 주세요")).toEqual(["https://apply.example.jp/apply"]);
    expect(findLinks(`${KAKAO_CHAT_URL}으로 보내 주세요`)).toEqual([KAKAO_CHAT_URL]);
    const faq = faqWith({ PUBLIC_HOSTNAME: "apply.example.jp" });
    expect(checkAnswer("신청서는 https://apply.example.jp/apply에서 적어 주세요.", faq).ok).toBe(true);
    expect(checkAnswer(`문의는 ${KAKAO_CHAT_URL}으로 보내 주세요.`, faq).ok).toBe(true);
    // 다른 링크는 조사가 붙어도 여전히 막힌다
    expect(checkAnswer("신청서는 https://evil.example.jp/apply에서 적어 주세요.", faq)).toMatchObject({ ok: false, reason: "LINK" });
  });

  it("L4: 「{{ APPLY_URL }}」(빈칸·대소문자 차이)도 바꾼다", () => {
    expect(fillFaq("- a {{ APPLY_URL }} b {{apply_url}} c {{APPLY_URL }}", null)).toBe(`- a ${APPLY_URL_FALLBACK} b ${APPLY_URL_FALLBACK} c ${APPLY_URL_FALLBACK}`);
  });

  it("L4: 그래도 남은 「{{…}}」 줄은 손님에게 나가는 항목에서 뺀다", () => {
    const faq = fillFaq("## x\n- 좋은 줄입니다.\n- 신청서: {{APPLY_LINK}}\n- 또 {{ 다른 것 }} 줄", null);
    expect(faqEntries(faq)).toEqual(["좋은 줄입니다."]);
    expect(checkAnswer("신청서: {{APPLY_LINK}}", faq)).toMatchObject({ ok: false, reason: "PLACEHOLDER" });
  });
});

/** 재검수 (REVIEW-faqlink.md 「再検収」) 의 Low 3 (기대값은 재검수의 「直しの 案」에서) */
describe("재검수 R-L1·R-L3·R-L4", () => {
  it.each(["https://[::10.10.10.3]", "https://[64:ff9b::10.10.10.3]", "https://[64:ff9b::a0a:a03]:3330", "https://[2001:db8::1]", "https://[2400:cb00::1]"])(
    "R-L1: IPv6 주소의 APP_BASE_URL 은 모두 쓰지 않는다: %s",
    (v) => {
      expect(applyUrlFromEnv({ APP_BASE_URL: v })).toBeNull();
    },
  );

  it.each(["::10.10.10.3", "[::1]", "64:ff9b::a0a:a03"])("R-L1: IPv6 모양의 PUBLIC_HOSTNAME 도 쓰지 않는다: %s", (v) => {
    expect(applyUrlFromEnv({ PUBLIC_HOSTNAME: v })).toBeNull();
  });

  it("R-L3: 허락된 링크 + 한글 + 경로(/ ? # \\ %)는 링크의 이어짐으로 보고 막는다", () => {
    const faq = faqWith({ PUBLIC_HOSTNAME: "apply.example.jp" });
    for (const tail of ["가/../admin", "가?x=1", "가#a", "가\\..\\admin", "가%2F..%2Fadmin"]) {
      const a = `신청서는 https://apply.example.jp/apply${tail} 에서 적어 주세요.`;
      expect(checkAnswer(a, faq).ok, tail).toBe(false);
      // 막힌 이유 가운데 LINK 가 있다 ("%" 는 PROMISE 로도 걸리므로 첫째 이유만 보지 않는다)
      expect(answerIssues(a, faq).map((i) => i.reason), tail).toContain("LINK");
    }
    // 조사만이면 그대로 통과 (앞의 L3)
    expect(checkAnswer("신청서는 https://apply.example.jp/apply에서 적어 주세요.", faq).ok).toBe(true);
    expect(checkAnswer(`문의는 ${KAKAO_CHAT_URL}으로 보내 주세요. 감사합니다.`, faq).ok).toBe(true);
  });

  it.each(["- 신청: {{APPLY_URL}", "- 신청: {APPLY_URL}}", "- 신청: {{ APPLY", "- 신청: APPLY_URL", "- 신청: apply_url 입니다", "- 신청: }} 끝"])(
    "R-L4: 「{{」·「}}」·APPLY_URL 이 남은 줄은 손님에게 나가는 항목에서 뺀다: %s",
    (line) => {
      const faq = fillFaq(`## x\n- 좋은 줄입니다.\n${line}`, null);
      expect(faqEntries(faq)).toEqual(["좋은 줄입니다."]);
      expect(checkAnswer(line.slice(2), faq)).toMatchObject({ ok: false, reason: "PLACEHOLDER" });
    },
  );
});
