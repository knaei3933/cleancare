import { afterEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "../app/api/kakao/skill/route";
import { readFileSync } from "node:fs";
import path from "node:path";
import { faqEntries, SELECT_MARKER } from "../src/lib/ai/faq-select";
import { SECRET_HEADER } from "../src/lib/ai/kakao";
import { BOT_FIRST_REPLY_TEXT } from "../src/lib/ai/kakao";
import { resetBotFirstSeen } from "../src/lib/ai/kakao";
import { startFakeLlm } from "./fake-llm";

const SECRET = "test-only-skill-secret-0123456789";
const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  resetBotFirstSeen();
  for (const c of closers.splice(0)) await c();
  vi.unstubAllEnvs();
});

function req(body: unknown, secret?: string) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (secret) headers[SECRET_HEADER] = secret;
  return new Request("http://127.0.0.1/api/kakao/skill", { method: "POST", headers, body: JSON.stringify(body) });
}
const utter = (u: string) => ({ userRequest: { utterance: u, user: { id: "test-user-key-1" } } });

describe("/api/kakao/skill (route)", () => {
  it("기본(KAKAO_SKILL_ENABLED 없음)은 POST·GET 모두 404", async () => {
    vi.stubEnv("KAKAO_SKILL_ENABLED", "");
    vi.stubEnv("KAKAO_SKILL_SECRET", SECRET);
    expect((await POST(req(utter("요금?"), SECRET))).status).toBe(404);
    expect((await GET()).status).toBe(404);
  });

  it("켜면: 비밀이 틀리면 401, 맞으면 오픈빌더 형식", async () => {
    // 카카오는 faq-only 뿐: AI 는 번호("1")만 고르고, 답은 저장소 FAQ 의 첫 항목 그대로
    const fake = await startFakeLlm(() => ({ content: "1" }));
    closers.push(fake.close);
    vi.stubEnv("KAKAO_SKILL_ENABLED", "true");
    vi.stubEnv("KAKAO_SKILL_SECRET", SECRET);
    vi.stubEnv("LLM_BASE_URL", fake.baseUrl);
    vi.stubEnv("LLM_MODEL", "m");
    const first = faqEntries(readFileSync(path.join(import.meta.dirname, "..", "content/ai/faq-ko.md"), "utf8"))[0];
    expect((await POST(req(utter("요금?"), "wrong-secret-wrong-secret"))).status).toBe(401);
    const ok = await POST(req(utter("상담원 연결"), SECRET));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({
      version: "2.0",
      template: {
        outputs: [{ simpleText: { text: BOT_FIRST_REPLY_TEXT } }],
        quickReplies: [
          { label: "신청하기", action: "message", messageText: "신청하기" },
          { label: "내 신청", action: "message", messageText: "내 신청" },
        ],
      },
    });
    const ai = await POST(req(utter("서비스 지역이 어디예요?"), SECRET));
    expect(await ai.json()).toEqual({ version: "2.0", template: { outputs: [{ simpleText: { text: first } }] } });
  });

  it("content-length 가 너무 크면 몸을 읽지 않고 413", async () => {
    vi.stubEnv("KAKAO_SKILL_ENABLED", "true");
    vi.stubEnv("KAKAO_SKILL_SECRET", SECRET);
    const r = new Request("http://127.0.0.1/api/kakao/skill", {
      method: "POST",
      headers: { [SECRET_HEADER]: SECRET, "content-length": String(10 * 1024 * 1024) },
      body: "{}",
    });
    expect((await POST(r)).status).toBe(413);
  });

  /** content-length 없는 chunked 몸 (읽힌 조각 수를 센다) */
  function streamReq(secret: string, chunkBytes: number, chunks: number, first = "") {
    let pulled = 0;
    const enc = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        if (pulled >= chunks) return c.close();
        pulled++;
        c.enqueue(pulled === 1 && first ? enc.encode(first) : new Uint8Array(chunkBytes).fill(0x20));
      },
    });
    const r = new Request("http://127.0.0.1/api/kakao/skill", {
      method: "POST",
      headers: { [SECRET_HEADER]: secret, "content-type": "application/json" },
      body,
      duplex: "half",
    } as RequestInit);
    return { r, pulled: () => pulled };
  }

  it("M1: 비밀이 틀리면 몸을 읽기 전에 401 (50MiB 를 보내도 읽지 않는다)", async () => {
    vi.stubEnv("KAKAO_SKILL_ENABLED", "true");
    vi.stubEnv("KAKAO_SKILL_SECRET", SECRET);
    const { r, pulled } = streamReq("wrong-secret-wrong-secret", 1024 * 1024, 50);
    expect((await POST(r)).status).toBe(401);
    expect(pulled()).toBeLessThanOrEqual(2);
  });

  it("M1: 비밀이 맞아도 chunked 몸이 64KiB 를 넘으면 그 자리에서 413 (끝까지 읽지 않는다)", async () => {
    vi.stubEnv("KAKAO_SKILL_ENABLED", "true");
    vi.stubEnv("KAKAO_SKILL_SECRET", SECRET);
    const { r, pulled } = streamReq(SECRET, 16 * 1024, 3200); // 50MiB
    expect((await POST(r)).status).toBe(413);
    expect(pulled()).toBeLessThanOrEqual(7);
  });

  it("M1: 64KiB 안의 chunked 몸은 그대로 처리", async () => {
    vi.stubEnv("KAKAO_SKILL_ENABLED", "true");
    vi.stubEnv("KAKAO_SKILL_SECRET", SECRET);
    const { r } = streamReq(SECRET, 1024, 3, JSON.stringify(utter("상담원 연결")));
    const res = await POST(r);
    expect(res.status).toBe(200);
    const json = (await res.json()) as { template: { outputs: { simpleText: { text: string } }[]; quickReplies?: { label: string; action: string }[] } };
    expect(json.template.outputs[0].simpleText.text).toBe(BOT_FIRST_REPLY_TEXT);
    expect(json.template.quickReplies?.map((q) => q.action)).toEqual(["message", "message"]);
  });

  it("R3: KAKAO_REPLY_MODE 를 적지 않아도 같은 길 (AI 의 답이 검사에 걸리면 고른 FAQ 의 문장 그대로)", async () => {
    const fake = await startFakeLlm((q) =>
      String(q.body?.messages?.[0]?.content ?? "").startsWith(SELECT_MARKER) ? { content: "1" } : { content: "50% 할인해 드릴게요" },
    );
    closers.push(fake.close);
    vi.stubEnv("KAKAO_SKILL_ENABLED", "true");
    vi.stubEnv("KAKAO_SKILL_SECRET", SECRET);
    vi.stubEnv("LLM_BASE_URL", fake.baseUrl);
    vi.stubEnv("LLM_MODEL", "m");
    vi.stubEnv("KAKAO_REPLY_MODE", "");
    const first = faqEntries(readFileSync(path.join(import.meta.dirname, "..", "content/ai/faq-ko.md"), "utf8"))[0];
    expect(first).toBeTruthy();
    const res = await POST(req(utter("개인 정보는 어디에 써요?"), SECRET));
    expect(await res.json()).toEqual({ version: "2.0", template: { outputs: [{ simpleText: { text: first } }] } });
    // 고르기 1 + FAQ 를 근거로 한 답 1 ("50% 할인해 드릴게요" 는 검사에 걸려 FAQ 의 문장으로 돌아간다)
    expect(fake.requests.map((q) => String(q.body.messages[0].content).startsWith(SELECT_MARKER))).toEqual([true, false]);
  });
});
