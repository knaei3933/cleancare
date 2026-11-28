// 시험 전용 (compose.local-test.yml 에서만). Cloudflare edge + cloudflared 1단을 흉내 낸다:
// 손님이 보낸 X-Forwarded-For 는 그대로 두고, 끝에 실제로 붙은 상대 주소를 덧붙여 app 으로 넘긴다.
// app 의 소켓 주소는 이 컨테이너 = 믿는 프록시 1단 → TRUSTED_PROXY_HOPS=1.
import http from "node:http";

const target = new URL(process.env.UPSTREAM ?? "http://app:3330");
const port = Number(process.env.PORT ?? 3331);

http
  .createServer((req, res) => {
    const prior = req.headers["x-forwarded-for"];
    const peer = req.socket.remoteAddress ?? "unknown";
    const headers = { ...req.headers, "x-forwarded-for": prior ? `${[prior].flat().join(", ")}, ${peer}` : peer };
    const up = http.request(
      { hostname: target.hostname, port: target.port, method: req.method, path: req.url, headers },
      (r) => {
        res.writeHead(r.statusCode ?? 502, r.headers);
        r.pipe(res);
      },
    );
    up.on("error", () => {
      res.writeHead(502);
      res.end("bad gateway");
    });
    req.pipe(up);
  })
  .listen(port, "0.0.0.0", () => console.log(`fake-edge :${port} -> ${target.origin}`));
