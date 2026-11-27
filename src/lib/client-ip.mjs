// 요청을 보낸 곳(IP)을 정한다. server.mjs(커스텀 서버)와 테스트가 함께 쓰므로 순수 JS.
//
// hops = 앱 앞에 있는 "믿는 프록시"의 단 수 (TRUSTED_PROXY_HOPS).
//   0 (기본): X-Forwarded-For 를 믿지 않는다 → 소켓 주소.
//   n >= 1 : [X-Forwarded-For 항목들..., 소켓 주소] 를 이은 줄에서 오른쪽부터 n 개(믿는 프록시)를 건너뛴 값.
//            = X-Forwarded-For 의 오른쪽에서 n 번째. 줄이 짧으면 가장 왼쪽.
// (Express 의 "trust proxy = n" 과 같은 셈법)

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
