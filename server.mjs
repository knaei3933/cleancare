// 커스텀 서버: 요청을 보낸 곳(IP)을 소켓 주소와 입구의 단수로 정해 앱에 넘긴다 (src/lib/entry-server.mjs).
//   사내 입구 PORT          : TRUSTED_PROXY_HOPS (NAS 는 0 = X-Forwarded-For 를 믿지 않음). 관리 화면 포함 전부
//   공개 입구 PUBLIC_PORT   : 적었을 때만 연다. PUBLIC_BASE_URL 의 이름 + 손님의 길만 (나머지 404), 단수 PUBLIC_PROXY_HOPS (기본 1)
//   공개 주소는 PUBLIC_BASE_URL (https 만, 예전 이름 PUBLIC_HOSTNAME)
// 사용: npm run build && npm start   (HOST·PORT 로 바꿀 수 있음, 기본 127.0.0.1:3471)
import http from "node:http";
import { readFileSync } from "node:fs";
import path from "node:path";
import next from "next";
import { entryConfig, makeEntryHandler } from "./src/lib/entry-server.mjs";
import { customerActionIds } from "./src/lib/public-entry.mjs";
import { makeAccessVerifier } from "./src/lib/cf-access.mjs";

const dev = process.argv.includes("--dev");
const hostname = process.env.HOST ?? "127.0.0.1";
const cfg = entryConfig(process.env);

// 같은 프로세스 안의 앱(src/lib/server.ts)이 "커스텀 서버가 헤더를 정했다"는 것을 알게 한다
globalThis[Symbol.for("move-in-intake.custom-server")] = true;

const app = next({ dev, hostname, port: cfg.internal.port });
const handle = app.getRequestHandler();
await app.prepare();

/** 공개 입구에서 부를 수 있는 서버 액션 = 손님 화면(/apply·/my)만 쓰는 것 (빌드의 목록에서) */
function loadCustomerActions() {
  try {
    const file = path.join(import.meta.dirname, ".next", "server", "server-reference-manifest.json");
    return customerActionIds(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    console.warn("public entry: 서버 액션 목록을 읽지 못해 공개 입구의 액션(신청·변경)을 모두 막습니다");
    return new Set();
  }
}
const publicCfg = cfg.public ? { hostname: cfg.public.hostname, actionIds: loadCustomerActions() } : null;
// Cloudflare Access (CF_ACCESS_TEAM_DOMAIN · CF_ACCESS_AUD): 사내 입구에서 LAN 밖의 요청은 Access JWT 가 맞을 때만
const access = cfg.access ? { cfg: cfg.access, verify: makeAccessVerifier(cfg.access) } : null;

http
  .createServer(makeEntryHandler(handle, { kind: "internal", hops: cfg.internal.hops, publicCfg, access }))
  .listen(cfg.internal.port, hostname, () => {
    console.log(
      `> ready on http://${hostname}:${cfg.internal.port} (internal entry, trusted proxy hops: ${cfg.internal.hops}${access ? ", cloudflare access: on (outside the LAN needs a valid Access JWT)" : ""})`,
    );
  });

if (cfg.public && publicCfg) {
  const { port, hops } = cfg.public;
  http.createServer(makeEntryHandler(handle, { kind: "public", hops, publicCfg })).listen(port, hostname, () => {
    console.log(`> public entry on :${port} for ${publicCfg.hostname} (customer paths only, trusted proxy hops: ${hops}, actions: ${publicCfg.actionIds.size})`);
  });
}
