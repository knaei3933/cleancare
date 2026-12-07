// 공개 입구 (Cloudflare Tunnel → cloudflared → app 의 공개 포트) 의 문지기. server.mjs·middleware.ts·테스트가 함께 쓰므로 순수 JS.
//
// 대표의 결정: 밖에서는 손님의 길과当日 token 만 있는 driver 画面 (/driver/r/<token>) 만 연다.
//   driver 는 256 bit token · DB hash · 当日終わりの期限 · 取り消しだけで入る。管理者画面とほかの道は 404。
//   관리 화면(/admin…)과 그 밖은 모두 404. 관리 화면은 사내(10.10.10.3:3330)에서만.
// Next 의 서버 액션은 어느 경로로 와도 ID 만 맞으면 불린다 (예: /apply 에 로그인 액션). 그래서 공개 입구에서는
//   - /apply · /my 의 POST 는 Next-Action 헤더가 있고, 그 ID 가 손님 화면만 쓰는 액션일 때만 통과
//   - 헤더 없는 POST(본문의 $ACTION_ID_… 로 부르는 길)는 막는다

const METHODS = new Set(["GET", "HEAD", "POST"]);
const PAGES = new Set(["/", "/apply", "/my"]);
const ACTION_PAGES = new Set(["/apply", "/my"]);
const API = new Set(["/api/kakao/skill", "/api/kakao/account"]);
// feat/kakao-notify-multi: 대표가 만든 초대 링크로 지인이 카카오 알림을 잇는 두 길. GET·HEAD 만 (POST·서버 액션은 닫힘).
//   관리 화면(/admin/kakao-notify…)은 공개 쪽에서 여전히 404. 터널 대시보드의 경로 규칙은 KAKAO_NOTIFY_TUNNEL_PATH.
const KAKAO_NOTIFY_PUBLIC = new Set(["/kakao-notify/join", "/kakao-notify/callback"]);
/** Cloudflare 터널의 대시보드에 따로 넣는 경로 규칙 (driver 의 규칙과 같은 꼴. service 는 http://cleancare-app:3331) */
export const KAKAO_NOTIFY_TUNNEL_PATH = "^/kakao-notify/(join|callback)$";
// review M2: driver 画面だけを別に許す。token の形が正しい path だけ（43 文字 = 256 bit base64url）。
const DRIVER_PATH_RE = /^\/driver\/r\/[A-Za-z0-9_-]{43}$/;
const DRIVER_CHUNK_RE = /^\/_next\/static\/chunks\/app\/driver\/r\/%5Btoken%5D\/(?:page|[^/]+)-[A-Za-z0-9_~-]+\.js$/;
// 정적 파일 (/_next/static/ 뒤). 이름 한 마디(SEG)는 영문·숫자·_~- 로 시작 (점으로 시작하는 .. 없음, % 없음).
// 관리 화면의 chunk(chunks/app/admin/…: 관리 액션 ID 가 들어 있다, REVIEW-public L5)는 열지 않는다. app 의 chunk 는 손님 화면 것만:
//   chunks/<파일>              Next·React 의 공용 chunk
//   chunks/app/(apply|my|_not-found)/…, chunks/app/(layout|page)-<파일>
//   css/…, media/…, <buildId>/_buildManifest.js · _ssgManifest.js
// cloudflared/ingress.yml 의 path 도 이 글자를 그대로 쓴다 (Go 의 RE2 와 JS 에서 같은 뜻인 것만 썼다. 테스트가 같은 답인지 본다)
const SEG = "[A-Za-z0-9_~-][A-Za-z0-9_~.-]*";
export const STATIC_PATTERN =
  `_next/static/(chunks/${SEG}|chunks/app/(apply|my|_not-found)(/${SEG})+|chunks/app/(layout|page)-${SEG}|(css|media)(/${SEG})+|${SEG}/_(build|ssg)Manifest\\.js)`;
const STATIC_RE = new RegExp(`^/${STATIC_PATTERN}$`);
const PUBLIC_WORKERS = new Set(["app/apply/page", "app/my/page", "app/driver/r/[token]/page", "app/driver/r/[token]/actions"]);
const HOST_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;

/** PUBLIC_HOSTNAME: 이름만 (예 apply.example.jp). 비면 null. 다른 모양은 시작을 멈춘다 (값은 메시지에 넣지 않는다) */
export function parsePublicHostname(/** @type {string | undefined} */ raw) {
  const v = (raw ?? "").trim().toLowerCase();
  if (v === "") return null;
  if (!HOST_RE.test(v)) throw new Error("PUBLIC_HOSTNAME 은 이름만 적습니다 (예 apply.example.jp, https:// · 포트 · 경로 없이)");
  return v;
}

/**
 * PUBLIC_BASE_URL: 공개 주소 (https 만). 예 https://apply.example.jp
 * - https:// + 이름만. 포트·경로(끝의 / 하나는 됨)·쿼리·#·아이디·비밀번호는 시작을 멈춘다. IP 주소도 안 된다.
 * - 비면 null (= 공개하지 않음. 지금까지와 같다). 값은 메시지에 넣지 않는다.
 * @returns {{ origin: string, hostname: string } | null}
 */
export function parsePublicBaseUrl(/** @type {string | undefined} */ raw) {
  const v = (raw ?? "").trim();
  if (v === "") return null;
  const bad = () => new Error("PUBLIC_BASE_URL 은 https://<이름> 만 적습니다 (예 https://apply.example.jp, http · 포트 · 경로 없이)");
  // URL 이 풀기 전에 모양부터 본다 (URL 은 \ 를 / 로, 대문자 스킴을 소문자로 바꿔 받아 주므로)
  if (!/^https:\/\/[^/?#@\\:]+\/?$/.test(v)) throw bad();
  let u;
  try {
    u = new URL(v);
  } catch {
    throw bad();
  }
  const host = u.hostname.toLowerCase();
  if (u.protocol !== "https:" || u.port !== "" || !HOST_RE.test(host) || /(^|\.)(\d+|0x[0-9a-f]+)$/.test(host)) throw bad();
  return { origin: `https://${host}`, hostname: host };
}

/**
 * 공개 주소의 이름. PUBLIC_BASE_URL (새 이름) 을 먼저, 없으면 PUBLIC_HOSTNAME (예전 이름). 둘 다 적었는데 다르면 시작을 멈춘다.
 * @param {Record<string, string | undefined>} env
 * @returns {string | null}
 */
export function publicHostnameFromEnv(env) {
  const base = parsePublicBaseUrl(env.PUBLIC_BASE_URL);
  const legacy = parsePublicHostname(env.PUBLIC_HOSTNAME);
  if (base && legacy && base.hostname !== legacy) throw new Error("PUBLIC_BASE_URL 과 PUBLIC_HOSTNAME 의 이름이 다릅니다 (하나만 적습니다)");
  return base?.hostname ?? legacy;
}

/** Host 헤더에서 이름만 (소문자, 포트·끝의 점 없이) */
function hostName(/** @type {string | undefined} */ host) {
  const h = (host ?? "").trim().toLowerCase().replace(/:\d+$/, "").replace(/\.$/, "");
  return h;
}

/** URL 의 경로 (쿼리 없이). 그대로 비교한다 (풀어 쓰지 않는다: %61dmin 같은 것은 그냥 닫힌 길) */
function pathOf(/** @type {string} */ url) {
  const q = url.indexOf("?");
  return q >= 0 ? url.slice(0, q) : url;
}

function isDriverPath(p) {
  return DRIVER_PATH_RE.test(p);
}

/** 손님의 길인가 (쿼리는 보지 않는다) */
export function isPublicPath(/** @type {string} */ url) {
  const p = pathOf(url);
  if (PAGES.has(p) || API.has(p) || KAKAO_NOTIFY_PUBLIC.has(p)) return true;
  if (isDriverPath(p)) return true;
  if (DRIVER_CHUNK_RE.test(p)) return true;
  return STATIC_RE.test(p) && !p.includes("..") && !p.includes("//");
}

/**
 * 공개 입구로 온 요청을 통과시킬까.
 * @param {{ method?: string, url?: string, host?: string, nextAction?: string | string[] }} req
 * @param {{ hostname: string, actionIds: Set<string> }} cfg
 * @returns {boolean}
 */
export function publicGate(req, cfg) {
  if (hostName(req.host) !== cfg.hostname) return false;
  if (!publicPathAllowed(req)) return false;
  const action = actionOf(req.nextAction);
  return action === undefined || cfg.actionIds.has(action);
}

/** @param {string | string[] | undefined} v */
function actionOf(v) {
  return Array.isArray(v) ? v.join(",") : v;
}

/**
 * 호스트·액션 목록 없이 길과 방법만 본다 (middleware.ts 의 두 번째 문. publicGate 도 이것을 지난다).
 * @param {{ method?: string, url?: string, nextAction?: string | string[] }} req
 */
export function publicPathAllowed(req) {
  const method = (req.method ?? "").toUpperCase();
  const url = req.url ?? "";
  if (!METHODS.has(method)) return false;
  if (!isPublicPath(url)) return false;
  const p = pathOf(url);
  if (KAKAO_NOTIFY_PUBLIC.has(p)) return method !== "POST" && actionOf(req.nextAction) === undefined;
  if (actionOf(req.nextAction) !== undefined) return method === "POST" && (ACTION_PAGES.has(p) || isDriverPath(p));
  if (method === "POST") return API.has(p);
  return true;
}

/**
 * 빌드의 .next/server/server-reference-manifest.json 에서 손님 화면만 쓰는 액션의 ID.
 * 사용처(workers)가 하나라도 관리 화면이면 넣지 않는다. edge 는 쓰지 않으므로 보지 않는다.
 * @param {{ node?: Record<string, { workers?: Record<string, unknown> }> }} manifest
 * @returns {Set<string>}
 */
export function customerActionIds(manifest) {
  const ids = new Set();
  for (const [id, v] of Object.entries(manifest.node ?? {})) {
    const w = Object.keys(v.workers ?? {});
    if (w.length > 0 && w.every((x) => PUBLIC_WORKERS.has(x))) ids.add(id);
  }
  return ids;
}

/**
 * 관리 화면(사내 주소)에서 만든 손님 링크의 앞부분. 공개했으면 https://<PUBLIC_BASE_URL 의 이름>, 아니면 null (화면의 주소를 쓴다).
 * @param {Record<string, string | undefined>} env
 * @returns {string | null}
 */
export function customerLinkOrigin(env) {
  const h = publicHostnameFromEnv(env);
  return h ? `https://${h}` : null;
}
