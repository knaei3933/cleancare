import { afterEach, describe, expect, it } from "vitest";
import http from "node:http";
import net from "node:net";
import type { AddressInfo } from "node:net";
import { readBodyLimited } from "../src/lib/ai/kakao";

/**
 * 재검수 2 L6': 진짜 서버에서는 몸이 Node 의 IncomingMessage 를 감싼 것이라, 시간 초과 뒤의 cancel 이 끝나지 않아 408 이 나가지 않았다.
 * 검수의 재현 그대로: http.createServer 안에서 new Request(url, { body: req, duplex: "half" }) 의 body 를 읽는다.
 */
const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});

async function server(timeoutMs: number) {
  const s = http.createServer(async (req, res) => {
    const request = new Request(`http://127.0.0.1${req.url}`, { method: req.method, headers: req.headers as Record<string, string>, body: req as any, duplex: "half" } as RequestInit);
    const r = await readBodyLimited(request.body, 64 * 1024, timeoutMs);
    res.writeHead(r.ok ? 200 : r.status, { connection: "close" });
    res.end(r.ok ? `len=${r.text.length}` : "");
  });
  const sockets = new Set<net.Socket>();
  s.on("connection", (c) => {
    sockets.add(c);
    c.on("close", () => sockets.delete(c));
  });
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  closers.push(async () => {
    for (const c of sockets) c.destroy();
    await new Promise<void>((r) => s.close(() => r()));
  });
  return (s.address() as AddressInfo).port;
}

/** 머리와 몸의 앞부분만 보내고 멈춘다. 첫 응답 줄과 걸린 시간을 돌려준다 */
function stall(port: number, head: string, part: string, giveUpMs = 4000): Promise<{ line: string; ms: number }> {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const sock = net.connect(port, "127.0.0.1", () => sock.write(head + part));
    let buf = "";
    const done = (line: string) => {
      clearTimeout(timer);
      sock.destroy();
      resolve({ line, ms: Date.now() - t0 });
    };
    const timer = setTimeout(() => done("(no response)"), giveUpMs);
    sock.on("data", (d) => {
      buf += d.toString();
      if (buf.includes("\r\n")) done(buf.split("\r\n")[0]);
    });
    sock.on("error", () => done("(error)"));
  });
}

describe("L6': 진짜 IncomingMessage 의 몸이 멈추면 408", () => {
  it("Content-Length 1000 인데 2 바이트만 보내고 멈춤 → 408 (시간 제한 300ms)", async () => {
    const port = await server(300);
    const r = await stall(port, "POST /x HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: 1000\r\n\r\n", "{}");
    expect(r.line).toBe("HTTP/1.1 408 Request Timeout");
    expect(r.ms).toBeLessThan(2000);
  });

  it("chunked 로 한 조각 보내고 멈춤 → 408", async () => {
    const port = await server(300);
    const r = await stall(port, "POST /x HTTP/1.1\r\nHost: 127.0.0.1\r\nTransfer-Encoding: chunked\r\n\r\n", "2\r\n{}\r\n");
    expect(r.line).toBe("HTTP/1.1 408 Request Timeout");
    expect(r.ms).toBeLessThan(2000);
  });

  it("제때 다 보내면 그대로 읽는다", async () => {
    const port = await server(1000);
    const r = await stall(port, "POST /x HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 2\r\n\r\n", "{}");
    expect(r.line).toBe("HTTP/1.1 200 OK");
  });
});
