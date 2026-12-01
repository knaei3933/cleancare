// Cloudflare Access 의 JWT 확인 (관리 화면을 밖에서 열 때의 두 번째 문). server.mjs·테스트가 함께 쓰므로 순수 JS.
//
// 오너 결정 (feat/kakao-flow):
//   cleancare-admin.<도메인> → Cloudflare Access (메일의 한 번용 코드) → Tunnel → app 의 사내 입구 3330.
//   앱에서도 한 번 더: CF_ACCESS_TEAM_DOMAIN · CF_ACCESS_AUD 를 적으면, 사내 LAN 밖에서 온 요청은
//   Cf-Access-Jwt-Assertion 을 Cloudflare 의 공개 키(certs)로 확인하고, 없거나 틀리면 403.
//   값이 없으면 지금과 같다. 사내 LAN(ADMIN_LAN_CIDRS, 기본 10.10.10.0/24 와 이 기계 자신)에서 온 것은 그대로.
//
// "어디서 왔나"는 꾸밀 수 없는 것으로만 정한다:
//   - 소켓의 상대 주소 (TCP 라 꾸밀 수 없다). X-Forwarded-For 는 보지 않는다.
//   - Cloudflare 의 헤더(Cf-Ray · Cf-Connecting-Ip · Cf-Access-Jwt-Assertion)가 하나라도 있으면 "밖" 으로 본다.
//     Tunnel 로 온 요청에는 Cloudflare 가 늘 붙이므로, cloudflared 가 같은 기계(127.0.0.1)나 LAN 주소에서 이어도 밖으로 센다.
//     LAN 의 사람이 이 헤더를 일부러 붙이면 밖으로 세어져 JWT 가 필요해질 뿐 (안전한 쪽).

import { BlockList, isIP } from "node:net";
import { createPublicKey, verify as cryptoVerify } from "node:crypto";

const TEAM_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;
const AUD_RE = /^[A-Za-z0-9_-]{8,200}$/;
export const DEFAULT_LAN_CIDRS = "10.10.10.0/24";
export const JWT_HEADER = "cf-access-jwt-assertion";
const CERTS_TTL_MS = 60 * 60_000;
const REFETCH_MIN_MS = 60_000;
const FETCH_TIMEOUT_MS = 3000;
const CLOCK_SKEW_S = 60;
const MAX_JWT_CHARS = 8192;

/**
 * @param {Record<string, string | undefined>} env
 * @returns {{ teamDomain: string, issuer: string, aud: string, lan: BlockList } | null}
 */
export function accessConfigFromEnv(env) {
  const rawTeam = (env.CF_ACCESS_TEAM_DOMAIN ?? "").trim().toLowerCase();
  const aud = (env.CF_ACCESS_AUD ?? "").trim();
  if (rawTeam === "" && aud === "") return null;
  // 하나만 적었으면 시작을 멈춘다 (반쯤 켜진 문을 만들지 않는다). 값은 메시지에 넣지 않는다
  if (rawTeam === "" || aud === "") throw new Error("CF_ACCESS_TEAM_DOMAIN 과 CF_ACCESS_AUD 는 함께 적습니다 (둘 다 비우면 Access 확인을 하지 않습니다)");
  const team = rawTeam.replace(/^https:\/\//, "").replace(/\/+$/, "");
  if (!TEAM_RE.test(team)) throw new Error("CF_ACCESS_TEAM_DOMAIN 은 <팀>.cloudflareaccess.com 처럼 이름만 적습니다");
  if (!AUD_RE.test(aud)) throw new Error("CF_ACCESS_AUD 의 모양이 아닙니다 (Access 앱의 Application Audience (AUD) Tag)");
  return { teamDomain: team, issuer: `https://${team}`, aud, lan: lanFromEnv(env) };
}

/** ADMIN_LAN_CIDRS: 쉼표로 (예 10.10.10.0/24,192.168.1.0/24). 이 기계 자신(127.0.0.0/8, ::1)은 늘 넣는다 */
export function lanFromEnv(/** @type {Record<string, string | undefined>} */ env) {
  const list = new BlockList();
  list.addSubnet("127.0.0.0", 8, "ipv4");
  list.addAddress("::1", "ipv6");
  const raw = (env.ADMIN_LAN_CIDRS ?? "").trim() || DEFAULT_LAN_CIDRS;
  for (const item of raw.split(",").map((x) => x.trim()).filter(Boolean)) {
    const m = /^([0-9a-fA-F:.]+)\/(\d{1,3})$/.exec(item);
    const kind = m ? isIP(m[1]) : 0;
    const bits = m ? Number(m[2]) : -1;
    if (!m || kind === 0 || bits > (kind === 4 ? 32 : 128)) throw new Error("ADMIN_LAN_CIDRS 는 10.10.10.0/24 꼴을 쉼표로 적습니다");
    list.addSubnet(m[1], bits, kind === 4 ? "ipv4" : "ipv6");
  }
  return list;
}

/** 소켓 주소가 사내 LAN 인가 (::ffff:10.10.10.5 도 IPv4 로) */
export function isLanSocket(/** @type {BlockList} */ lan, /** @type {string | undefined} */ addr) {
  if (!addr) return false;
  const a = addr.startsWith("::ffff:") && isIP(addr.slice(7)) === 4 ? addr.slice(7) : addr;
  const kind = isIP(a);
  if (kind === 0) return false;
  return lan.check(a, kind === 4 ? "ipv4" : "ipv6");
}

/** Cloudflare 를 거친 요청의 표시 (하나라도 있으면 밖으로 센다) */
export function hasCloudflareHeaders(/** @type {import("node:http").IncomingHttpHeaders} */ h) {
  return h["cf-ray"] !== undefined || h["cf-connecting-ip"] !== undefined || h[JWT_HEADER] !== undefined || h["cf-access-client-id"] !== undefined;
}

const b64url = (/** @type {string} */ s) => Buffer.from(s, "base64url");

/**
 * Access JWT 를 확인하는 것. 공개 키는 https://<팀>/cdn-cgi/access/certs 에서 받아 1시간 둔다.
 * 모르는 kid 가 오면 (키가 바뀜) 1분에 한 번까지 다시 받는다. 받지 못하면 거절 (열지 않는 쪽).
 * @param {{ teamDomain: string, issuer: string, aud: string }} cfg
 * @param {{ fetchImpl?: typeof fetch, now?: () => number }} [opts]
 */
export function makeAccessVerifier(cfg, opts = {}) {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const now = opts.now ?? Date.now;
  /** @type {Map<string, import("node:crypto").KeyObject>} */
  let keys = new Map();
  let fetchedAt = 0;
  let lastTry = -Infinity;
  /** @type {Promise<void> | null} */
  let inflight = null;

  async function load() {
    lastTry = now();
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await fetchImpl(`${cfg.issuer}/cdn-cgi/access/certs`, { signal: ac.signal, redirect: "error" });
      if (!res.ok) throw new Error(`certs ${res.status}`);
      const body = /** @type {{ keys?: unknown }} */ (await res.json());
      const next = new Map();
      for (const k of Array.isArray(body.keys) ? body.keys : []) {
        if (!k || typeof k !== "object" || k.kty !== "RSA" || typeof k.kid !== "string") continue;
        try {
          next.set(k.kid, createPublicKey({ key: { kty: "RSA", n: k.n, e: k.e }, format: "jwk" }));
        } catch {
          // 모양이 이상한 키는 건너뛴다
        }
      }
      if (next.size > 0) {
        keys = next;
        fetchedAt = now();
      }
    } finally {
      clearTimeout(t);
    }
  }

  async function keyFor(/** @type {string} */ kid) {
    const stale = now() - fetchedAt > CERTS_TTL_MS;
    if ((stale || !keys.has(kid)) && now() - lastTry >= REFETCH_MIN_MS) {
      inflight ??= load()
        .catch(() => console.warn("cf access: could not load certs"))
        .finally(() => {
          inflight = null;
        });
      await inflight;
    } else if (inflight) {
      await inflight;
    }
    return keys.get(kid) ?? null;
  }

  /**
   * @param {unknown} token
   * @returns {Promise<{ ok: true } | { ok: false, reason: string }>}
   */
  return async function verifyAccessJwt(token) {
    if (typeof token !== "string" || token.length === 0 || token.length > MAX_JWT_CHARS) return { ok: false, reason: "missing" };
    const parts = token.split(".");
    if (parts.length !== 3) return { ok: false, reason: "shape" };
    let header, payload;
    try {
      header = JSON.parse(b64url(parts[0]).toString("utf8"));
      payload = JSON.parse(b64url(parts[1]).toString("utf8"));
    } catch {
      return { ok: false, reason: "shape" };
    }
    // RS256 만 (alg=none·HS256 바꿔치기를 받지 않는다)
    if (!header || header.alg !== "RS256" || typeof header.kid !== "string") return { ok: false, reason: "alg" };
    const key = await keyFor(header.kid);
    if (!key) return { ok: false, reason: "kid" };
    const good = cryptoVerify("RSA-SHA256", Buffer.from(`${parts[0]}.${parts[1]}`), key, b64url(parts[2]));
    if (!good) return { ok: false, reason: "signature" };
    const t = Math.floor(now() / 1000);
    if (!payload || typeof payload !== "object") return { ok: false, reason: "claims" };
    const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    if (!aud.includes(cfg.aud)) return { ok: false, reason: "aud" };
    if (payload.iss !== cfg.issuer) return { ok: false, reason: "iss" };
    if (typeof payload.exp !== "number" || payload.exp + CLOCK_SKEW_S < t) return { ok: false, reason: "expired" };
    if (typeof payload.nbf === "number" && payload.nbf - CLOCK_SKEW_S > t) return { ok: false, reason: "nbf" };
    if (typeof payload.iat === "number" && payload.iat - CLOCK_SKEW_S > t) return { ok: false, reason: "iat" };
    return { ok: true };
  };
}
