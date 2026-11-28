// 커스텀 서버: 요청을 보낸 곳(IP)을 소켓 주소와 TRUSTED_PROXY_HOPS 로 정해 앱에 넘긴다.
//   TRUSTED_PROXY_HOPS=0 (기본): X-Forwarded-For 를 믿지 않음 → 소켓 주소
//   TRUSTED_PROXY_HOPS=n       : 앞에 믿는 프록시가 n 단 → X-Forwarded-For 의 오른쪽에서 n 번째
// 사용: npm run build && npm start   (HOST·PORT 로 바꿀 수 있음, 기본 127.0.0.1:3471)
import http from "node:http";
import next from "next";
import { clientKey, parseHops } from "./src/lib/client-ip.mjs";

const dev = process.argv.includes("--dev");
const hostname = process.env.HOST ?? "127.0.0.1";
const port = Number(process.env.PORT ?? 3471);
const hops = parseHops(process.env.TRUSTED_PROXY_HOPS);
const HEADER = "x-intake-client";

// 같은 프로세스 안의 앱(src/lib/server.ts)이 "커스텀 서버가 헤더를 정했다"는 것을 알게 한다
globalThis[Symbol.for("move-in-intake.custom-server")] = true;

const app = next({ dev, hostname, port });
const handle = app.getRequestHandler();
await app.prepare();

http
  .createServer((req, res) => {
    delete req.headers[HEADER];
    // IPv6 는 /64 로 묶은 값 (REVIEW-nas M3)
    req.headers[HEADER] = clientKey(req.headers["x-forwarded-for"], req.socket.remoteAddress, hops);
    handle(req, res);
  })
  .listen(port, hostname, () => {
    console.log(`> ready on http://${hostname}:${port} (trusted proxy hops: ${hops})`);
  });
