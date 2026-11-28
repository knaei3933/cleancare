// 요청을 보낸 곳(IP)을 정한다. server.mjs(커스텀 서버)와 테스트가 함께 쓰므로 순수 JS.
//
// hops = 앱 앞에 있는 "믿는 프록시"의 단 수 (TRUSTED_PROXY_HOPS).
//   0 (기본): X-Forwarded-For 를 믿지 않는다 → 소켓 주소.
//   n >= 1 : [X-Forwarded-For 항목들..., 소켓 주소] 를 이은 줄에서 오른쪽부터 n 개(믿는 프록시)를 건너뛴 값.
//            = X-Forwarded-For 의 오른쪽에서 n 번째. 줄이 짧으면 가장 왼쪽.
// (Express 의 "trust proxy = n" 과 같은 셈법)

import { isIP } from "node:net";

const MAX_HOPS = 5;

/** @param {string | undefined} raw @returns {number} */
export function parseHops(raw) {
  if (raw === undefined || raw.trim() === "") return 0;
  if (!/^\d+$/.test(raw.trim())) throw new Error("TRUSTED_PROXY_HOPS 는 0~5 의 정수여야 합니다");
  const n = Number(raw.trim());
  if (n > MAX_HOPS) throw new Error("TRUSTED_PROXY_HOPS 는 0~5 의 정수여야 합니다");
  return n;
}

/**
 * @param {string | string[] | undefined} xff  X-Forwarded-For 헤더 (여러 줄이면 배열)
 * @param {string | undefined} socketAddr      소켓의 상대 주소
 * @param {number} hops                        믿는 프록시 단 수
 * @returns {string}
 */
export function pickClientIp(xff, socketAddr, hops) {
  const clean = (/** @type {string} */ s) => s.trim().slice(0, 100);
  const socket = socketAddr ? clean(socketAddr) : "unknown";
  if (!hops) return socket;
  const list = (Array.isArray(xff) ? xff.join(",") : (xff ?? ""))
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
  if (list.length === 0) return socket;
  const idx = list.length - hops;
  return clean(list[Math.max(0, idx)]);
}

// ── 세는 단위 (REVIEW-nas M3)
// IPv6 는 한 집·한 회선에 /64(2^64 개 주소)가 통째로 나오므로, 주소 하나를 한 곳으로 세면
// 주소를 바꿔 가며 신청 횟수 제한·로그인 잠금을 피할 수 있다. 그래서 IPv6 는 앞 64비트로 묶어 센다.
// IPv4 와 IPv4 매핑 IPv6(::ffff:a.b.c.d) 는 IPv4 주소 그대로. 주소가 아닌 값은 그대로.
/** @param {string} s @returns {number[] | null} 16비트 8개 */
function ipv6Hextets(s) {
  if (isIP(s) !== 6) return null;
  const [head, tail] = s.includes("::") ? s.split("::") : [s, null];
  const part = (/** @type {string} */ x) => (x ? x.split(":") : []);
  /** @param {string[]} xs */
  const toNums = (xs) =>
    xs.flatMap((x) => {
      if (x.includes(".")) {
        const [a, b, c, d] = x.split(".").map(Number);
        return [(a << 8) | b, (c << 8) | d];
      }
      return [parseInt(x, 16)];
    });
  const h = toNums(part(head));
  const t = tail === null ? [] : toNums(part(tail));
  const fill = tail === null ? [] : new Array(8 - h.length - t.length).fill(0);
  const all = [...h, ...fill, ...t];
  return all.length === 8 ? all : null;
}

/** @param {string} ip @returns {string} */
export function sourceKey(ip) {
  let s = ip.trim().slice(0, 100);
  if (s.startsWith("[") && s.endsWith("]")) s = s.slice(1, -1);
  const zone = s.indexOf("%");
  const bare = zone >= 0 ? s.slice(0, zone) : s;
  if (isIP(bare) === 4) return bare;
  const h = ipv6Hextets(bare);
  if (!h) return s;
  // ::ffff:a.b.c.d
  if (h.slice(0, 5).every((x) => x === 0) && h[5] === 0xffff) {
    return [h[6] >> 8, h[6] & 255, h[7] >> 8, h[7] & 255].join(".");
  }
  return `${h.slice(0, 4).map((x) => x.toString(16)).join(":")}::/64`;
}

/**
 * 커스텀 서버가 쓰는 것: 단수로 손님 주소를 고른 뒤 세는 단위로.
 * @param {string | string[] | undefined} xff @param {string | undefined} socketAddr @param {number} hops
 */
export function clientKey(xff, socketAddr, hops) {
  return sourceKey(pickClientIp(xff, socketAddr, hops));
}
