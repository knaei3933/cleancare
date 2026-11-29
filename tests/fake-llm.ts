import http from "node:http";
import type { AddressInfo } from "node:net";

/**
 * 테스트 안에서만 띄우는 가짜 OpenAI 호환 서버 (127.0.0.1, 빈 포트).
 * 진짜 LLM·LAN 의 기계에는 연결하지 않는다.
 */
export type FakeRequest = { method: string; url: string; headers: http.IncomingHttpHeaders; body: any };
export type FakeReply =
  | { content: string; delayMs?: number }
  | { status: number; body?: string; delayMs?: number }
  | { hang: true };

export async function startFakeLlm(reply: (req: FakeRequest) => FakeReply) {
  const requests: FakeRequest[] = [];
  const sockets = new Set<import("node:net").Socket>();
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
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
        res.end(JSON.stringify({ id: "fake", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: out.content }, finish_reason: "stop" }] }));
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
