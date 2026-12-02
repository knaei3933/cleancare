import http from "node:http";
import type { AddressInfo } from "node:net";

/**
 * 테스트 안에서만 띄우는 가짜 OpenAI 호환 서버 (127.0.0.1, 빈 포트).
 * 진짜 LLM·LAN 의 기계에는 연결하지 않는다.
 */
export type FakeRequest = { method: string; url: string; headers: http.IncomingHttpHeaders; body: any };
export type FakeReply =
  | { content: string; delayMs?: number; finish_reason?: string }
  | { status: number; body?: string; delayMs?: number }
  | { hang: true };

export async function startFakeLlm(reply: (req: FakeRequest) => FakeReply) {
  const requests: FakeRequest[] = [];
  const sockets = new Set<import("node:net").Socket>();
  const server = http.createServer((req, res) => {
    // 조각(Buffer)을 모아 한 번에 UTF-8 로 읽는다 (조각마다 글로 바꾸면 경계에 걸린 한글이 깨진다: 「바���보호카펫」)
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      let body: any = null;
      try {
        body = JSON.parse(raw);
      } catch {
        body = raw;
      }
      const r: FakeRequest = { method: req.method ?? "", url: req.url ?? "", headers: req.headers, body };
      requests.push(r);
      const out = reply(r);
      if ("hang" in out) return; // 답하지 않는다 (시간 초과 시험)
      const send = () => {
        if ("status" in out) {
          res.writeHead(out.status, { "content-type": "application/json" });
          res.end(out.body ?? "{}");
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ id: "fake", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: out.content }, finish_reason: out.finish_reason ?? "stop" }] }));
      };
      if (out.delayMs) setTimeout(send, out.delayMs);
      else send();
    });
  });
  server.on("connection", (s) => {
    sockets.add(s);
    s.on("close", () => sockets.delete(s));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    requests,
    close: async () => {
      for (const s of sockets) s.destroy();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}

/** 한 번 열었다 닫은 포트 (= 아무도 듣지 않는 127.0.0.1 주소). 연결 실패 시험용 */
export async function closedLocalUrl(): Promise<string> {
  const s = http.createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const { port } = s.address() as AddressInfo;
  await new Promise<void>((r) => s.close(() => r()));
  return `http://127.0.0.1:${port}/v1`;
}

/**
 * 답을 만드는 요청에는 answer, 2단째 판정 요청(system 이 JUDGE_MARKER 로 시작)에는 judge 로 답한다.
 * judge 의 기본 "아니요" = 판정이 속은 가장 나쁜 경우 (규칙만으로 막는지 보려고).
 */
export function withJudge(answer: FakeReply, judge: FakeReply = { content: "아니요" }, marker = "[판정]") {
  return (req: FakeRequest): FakeReply => (isJudge(req, marker) ? judge : answer);
}
export function isJudge(req: FakeRequest, marker = "[판정]"): boolean {
  const sys = req.body?.messages?.[0]?.content;
  return typeof sys === "string" && sys.startsWith(marker);
}
