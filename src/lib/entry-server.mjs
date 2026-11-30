// server.mjs の 두 입구. 순수 JS (테스트가 진짜 소켓으로 부른다).
//
// - 사내 입구 (PORT, NAS 에서는 10.10.10.3:3330): 관리 화면을 포함한 전부. 앞에 프록시가 없으므로 TRUSTED_PROXY_HOPS=0
//   → X-Forwarded-For 를 꾸며도 소켓 주소로 센다.
// - 공개 입구 (PUBLIC_PORT, Docker 안의 네트워크에서 cloudflared 만 닿는다. 호스트에는 열지 않는다):
//   PUBLIC_BASE_URL(https, 예전 이름 PUBLIC_HOSTNAME)의 이름 + 손님의 길만 (public-entry.mjs). 단수 PUBLIC_PROXY_HOPS (기본 1 = cloudflared).
// 입구마다 단수를 따로 두므로, 사내의 직접 요청과 Tunnel 의 요청에서 보낸 곳을 세는 법이 섞이지 않는다.
// 사내 입구에 공개 호스트 이름·Cloudflare 헤더로 온 요청(Tunnel 이 잘못 사내 포트로 이어진 경우)도 손님의 길만.

import { clientKey, parseHops } from "./client-ip.mjs";
import { publicGate, publicHostnameFromEnv } from "./public-entry.mjs";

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
 * @returns {{ internal: { port: number, hops: number }, public: { port: number, hops: number, hostname: string } | null }}
 */
export function entryConfig(env) {
  const internal = { port: env.PORT === undefined || env.PORT === "" ? 3471 : parsePort(env.PORT, "PORT"), hops: parseHops(env.TRUSTED_PROXY_HOPS) };
  if (env.PUBLIC_PORT === undefined || env.PUBLIC_PORT.trim() === "") return { internal, public: null };
  const port = parsePort(env.PUBLIC_PORT, "PUBLIC_PORT");
  if (port === internal.port) throw new Error("PUBLIC_PORT 는 PORT(사내 입구)와 달라야 합니다");
  const hostname = publicHostnameFromEnv(env);
  if (!hostname) throw new Error("PUBLIC_PORT 를 쓰면 PUBLIC_BASE_URL(공개 주소, https) 또는 PUBLIC_HOSTNAME 을 꼭 적습니다");
  const raw = env.PUBLIC_PROXY_HOPS;
  const hops = raw === undefined || raw.trim() === "" ? 1 : parseHops(raw);
  return { internal, public: { port, hops, hostname } };
}

/** @param {import("node:http").IncomingMessage} req @param {string} hostname */
function cameThroughCloudflare(req, hostname) {
  const h = (req.headers.host ?? "").trim().toLowerCase().replace(/:\d+$/, "").replace(/\.$/, "");
  return h === hostname || req.headers["cf-connecting-ip"] !== undefined || req.headers["cf-ray"] !== undefined;
}

/**
 * @param {(req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) => unknown} handle  Next 의 요청 처리
 * @param {{ kind: "internal" | "public", hops: number, publicCfg: { hostname: string, actionIds: Set<string> } | null }} opts
 */
export function makeEntryHandler(handle, opts) {
  const { kind, hops, publicCfg } = opts;
  return (/** @type {import("node:http").IncomingMessage} */ req, /** @type {import("node:http").ServerResponse} */ res) => {
    delete req.headers[CLIENT_HEADER];
    delete req.headers[ENTRY_HEADER];
    const gated = kind === "public" || (publicCfg !== null && cameThroughCloudflare(req, publicCfg.hostname));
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
    req.headers[CLIENT_HEADER] = clientKey(req.headers["x-forwarded-for"], req.socket.remoteAddress, hops);
    req.headers[ENTRY_HEADER] = gated ? "public" : "internal";
    handle(req, res);
  };
}
