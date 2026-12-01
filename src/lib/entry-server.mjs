// server.mjs の 두 입구. 순수 JS (테스트가 진짜 소켓으로 부른다).
//
// - 사내 입구 (PORT, NAS 에서는 10.10.10.3:3330): 관리 화면을 포함한 전부. 앞에 프록시가 없으므로 TRUSTED_PROXY_HOPS=0
//   → X-Forwarded-For 를 꾸며도 소켓 주소로 센다.
// - 공개 입구 (PUBLIC_PORT, Docker 안의 네트워크에서 cloudflared 만 닿는다. 호스트에는 열지 않는다):
//   PUBLIC_BASE_URL(https, 예전 이름 PUBLIC_HOSTNAME)의 이름 + 손님의 길만 (public-entry.mjs). 단수 PUBLIC_PROXY_HOPS (기본 1 = cloudflared).
// 입구마다 단수를 따로 두므로, 사내의 직접 요청과 Tunnel 의 요청에서 보낸 곳을 세는 법이 섞이지 않는다.
// 사내 입구에 공개 호스트 이름·Cloudflare 헤더로 온 요청(Tunnel 이 잘못 사내 포트로 이어진 경우)도 손님의 길만.

import { isIP } from "node:net";
import { clientKey, parseHops } from "./client-ip.mjs";
import { publicGate, publicHostnameFromEnv } from "./public-entry.mjs";
import { accessConfigFromEnv, hasCloudflareHeaders, isLanSocket, JWT_HEADER } from "./cf-access.mjs";

export const CLIENT_HEADER = "x-intake-client";
export const ENTRY_HEADER = "x-intake-entry";

/** @param {string | undefined} raw @param {string} name @returns {number} */
function parsePort(raw, name) {
  const v = (raw ?? "").trim();
  if (!/^\d{1,5}$/.test(v) || Number(v) < 1 || Number(v) > 65535) throw new Error(`${name} 는 1~65535 의 정수여야 합니다`);
  return Number(v);
}

/**
 * @param {Record<string, string | undefined>} env
 * @returns {{ internal: { port: number, hops: number }, public: { port: number, hops: number, hostname: string } | null, access: ReturnType<typeof accessConfigFromEnv> }}
 */
export function entryConfig(env) {
  const internal = { port: env.PORT === undefined || env.PORT === "" ? 3471 : parsePort(env.PORT, "PORT"), hops: parseHops(env.TRUSTED_PROXY_HOPS) };
  // feat/kakao-flow: 관리 화면을 Cloudflare Access 뒤에서 열 때 (CF_ACCESS_TEAM_DOMAIN · CF_ACCESS_AUD · ADMIN_LAN_CIDRS). 없으면 null
  const access = accessConfigFromEnv(env);
  if (env.PUBLIC_PORT === undefined || env.PUBLIC_PORT.trim() === "") return { internal, public: null, access };
  const port = parsePort(env.PUBLIC_PORT, "PUBLIC_PORT");
  if (port === internal.port) throw new Error("PUBLIC_PORT 는 PORT(사내 입구)와 달라야 합니다");
  const hostname = publicHostnameFromEnv(env);
  if (!hostname) throw new Error("PUBLIC_PORT 를 쓰면 PUBLIC_BASE_URL(공개 주소, https) 또는 PUBLIC_HOSTNAME 을 꼭 적습니다");
  const raw = env.PUBLIC_PROXY_HOPS;
  const hops = raw === undefined || raw.trim() === "" ? 1 : parseHops(raw);
  return { internal, public: { port, hops, hostname }, access };
}

/** @param {import("node:http").IncomingMessage} req @param {string | null} hostname 공개 이름 (공개 설정이 없으면 null: 헤더만 본다) */
function cameThroughCloudflare(req, hostname) {
  const h = (req.headers.host ?? "").trim().toLowerCase().replace(/:\d+$/, "").replace(/\.$/, "");
  return (hostname !== null && h === hostname) || req.headers["cf-connecting-ip"] !== undefined || req.headers["cf-ray"] !== undefined;
}

let warnedNoClientHeader = false;

/**
 * REVIEW-tunnel L1: 공개 입구의 손님 주소. Cloudflare 가 늘 다시 쓰는 Cf-Connecting-Ip 를 먼저 (IP 의 모양일 때만),
 * 없으면 X-Forwarded-For 를 단수로. 둘 다 없으면 소켓(= cloudflared) 이라 모든 손님이 한 곳으로 세어지므로, 한 번 경고한다.
 * 사내 입구에서는 Cf-Connecting-Ip 를 보지 않는다 (사내에서는 누구나 붙일 수 있다).
 * @param {import("node:http").IncomingMessage} req @param {number} hops
 */
function publicClientKey(req, hops) {
  const cf = req.headers["cf-connecting-ip"];
  const v = typeof cf === "string" ? cf.trim() : "";
  if (isIP(v)) return clientKey(undefined, v, 0);
  if (req.headers["x-forwarded-for"] === undefined && !warnedNoClientHeader) {
    warnedNoClientHeader = true;
    console.warn("public entry: no Cf-Connecting-Ip / X-Forwarded-For (all customers are counted as one source; check Cloudflare's visitor IP header settings)");
  }
  return clientKey(req.headers["x-forwarded-for"], req.socket.remoteAddress, hops);
}

let lastDenyLog = 0;
/** 403 의 이유 종류만 (1분에 한 줄까지). 토큰·주소·메일은 남기지 않는다 */
function logAccessDenied(/** @type {string} */ reason) {
  const t = Date.now();
  if (t - lastDenyLog < 60_000) return;
  lastDenyLog = t;
  console.warn(`cf access: denied an admin request from outside the LAN (${reason})`);
}

/** @param {import("node:http").ServerResponse} res @param {boolean} notFound */
function deny(res, notFound) {
  res.writeHead(notFound ? 404 : 403, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
  res.end(notFound ? "Not Found" : "Forbidden");
}

/**
 * @param {(req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) => unknown} handle  Next 의 요청 처리
 * @param {{ kind: "internal" | "public", hops: number, publicCfg: { hostname: string, actionIds: Set<string> } | null,
 *   access?: { cfg: { lan: import("node:net").BlockList }, verify: (token: unknown) => Promise<{ ok: boolean, reason?: string }> } | null }} opts
 *   access: 사내 입구에서 LAN 밖의 요청에 Access JWT 를 요구한다 (feat/kakao-flow). 없으면 지금과 같다
 */
export function makeEntryHandler(handle, opts) {
  const { kind, hops, publicCfg } = opts;
  const access = kind === "internal" ? (opts.access ?? null) : null;
  return (/** @type {import("node:http").IncomingMessage} */ req, /** @type {import("node:http").ServerResponse} */ res) => {
    delete req.headers[CLIENT_HEADER];
    delete req.headers[ENTRY_HEADER];
    if (access) {
      // 밖 = 소켓이 LAN 이 아니거나, Cloudflare 의 헤더가 있다 (X-Forwarded-For 는 보지 않는다)
      const outside = !isLanSocket(access.cfg.lan, req.socket.remoteAddress) || hasCloudflareHeaders(req.headers);
      if (outside) {
        const viaCf = cameThroughCloudflare(req, publicCfg?.hostname ?? null);
        void access.verify(req.headers[JWT_HEADER]).then(
          (r) => {
            if (r.ok) {
              // Access 를 지난 대표: 관리 화면 포함 전부. 횟수 제한의 단위는 Cloudflare 가 붙인 손님 주소 (IP 모양일 때만), 없으면 소켓
              const cf = req.headers["cf-connecting-ip"];
              const ip = typeof cf === "string" && isIP(cf.trim()) ? cf.trim() : undefined;
              req.headers[CLIENT_HEADER] = ip ? clientKey(undefined, ip, 0) : clientKey(undefined, req.socket.remoteAddress, 0);
              req.headers[ENTRY_HEADER] = "internal";
              handle(req, res);
              return;
            }
            // JWT 가 없어도 손님의 길(공개 이름 + 손님 화면)은 지금처럼 (터널을 3330 에 잘못 이은 경우의 손님)
            if (viaCf && publicCfg !== null && publicGate({ method: req.method, url: req.url, host: req.headers.host, nextAction: req.headers["next-action"] }, publicCfg)) {
              req.headers[CLIENT_HEADER] = publicClientKey(req, 1);
              req.headers[ENTRY_HEADER] = "public";
              handle(req, res);
              return;
            }
            // Cloudflare 를 거친 것은 지금과 같은 404 (밖에서 관리 화면이 있는지도 알리지 않는다), LAN 밖의 직접 요청은 403
            logAccessDenied(r.reason ?? "invalid");
            deny(res, viaCf || hasCloudflareHeaders(req.headers));
          },
          () => {
            logAccessDenied("error");
            deny(res, true);
          },
        );
        return;
      }
    }
    // REVIEW-tunnel M2: 공개 설정(PUBLIC_BASE_URL)이 없어도 Cloudflare 의 헤더로 온 요청은 막는다 (publicCfg 가 없으면 아래에서 모두 404).
    // 터널을 PUBLIC_BASE_URL 없이 세우고 Service 를 3330 으로 잘못 이어도 관리 화면이 밖에 나가지 않게 (안전한 쪽으로)
    const gated = kind === "public" || cameThroughCloudflare(req, publicCfg?.hostname ?? null);
    if (gated) {
      const ok =
        publicCfg !== null &&
        publicGate({ method: req.method, url: req.url, host: req.headers.host, nextAction: req.headers["next-action"] }, publicCfg);
      if (!ok) {
        res.writeHead(404, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
        res.end("Not Found");
        return;
      }
    }
    // IPv6 는 /64 로 묶은 값 (REVIEW-nas M3)
    req.headers[CLIENT_HEADER] = kind === "public" ? publicClientKey(req, hops) : clientKey(req.headers["x-forwarded-for"], req.socket.remoteAddress, hops);
    req.headers[ENTRY_HEADER] = gated ? "public" : "internal";
    handle(req, res);
  };
}
