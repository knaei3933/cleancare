// 공개 입구 (Cloudflare Tunnel → cloudflared → app 의 공개 포트) 의 문지기. server.mjs·middleware.ts·테스트가 함께 쓰므로 순수 JS.
//
// 대표의 결정: 밖에서는 손님의 길만 연다. /apply · /my · /api/kakao/skill · 그 화면이 쓰는 정적 파일(/_next/static/).
//   관리 화면(/admin…)과 그 밖은 모두 404. 관리 화면은 사내(10.10.10.3:3330)에서만.
// Next 의 서버 액션은 어느 경로로 와도 ID 만 맞으면 불린다 (예: /apply 에 로그인 액션). 그래서 공개 입구에서는
//   - /apply · /my 의 POST 는 Next-Action 헤더가 있고, 그 ID 가 손님 화면만 쓰는 액션일 때만 통과
//   - 헤더 없는 POST(본문의 $ACTION_ID_… 로 부르는 길)는 막는다

const METHODS = new Set(["GET", "HEAD", "POST"]);
const PAGES = new Set(["/", "/apply", "/my"]);
const ACTION_PAGES = new Set(["/apply", "/my"]);
const API = new Set(["/api/kakao/skill"]);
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
const CUSTOMER_WORKERS = new Set(["app/apply/page", "app/my/page"]);
const HOST_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;

/** PUBLIC_HOSTNAME: 이름만 (예 apply.example.jp). 비면 null. 다른 모양은 시작을 멈춘다 (값은 메시지에 넣지 않는다) */
export function parsePublicHostname(/** @type {string | undefined} */ raw) {
  const v = (raw ?? "").trim().toLowerCase();
  if (v === "") return null;
  if (!HOST_RE.test(v)) throw new Error("PUBLIC_HOSTNAME 은 이름만 적습니다 (예 apply.example.jp, https:// · 포트 · 경로 없이)");
  return v;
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

/** 손님의 길인가 (쿼리는 보지 않는다) */
export function isPublicPath(/** @type {string} */ url) {
  const p = pathOf(url);
  if (PAGES.has(p) || API.has(p)) return true;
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
  if (actionOf(req.nextAction) !== undefined) return method === "POST" && ACTION_PAGES.has(p);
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
    if (w.length > 0 && w.every((x) => CUSTOMER_WORKERS.has(x))) ids.add(id);
  }
  return ids;
}

/**
 * 관리 화면(사내 주소)에서 만든 손님 링크의 앞부분. 공개했으면 https://<PUBLIC_HOSTNAME>, 아니면 null (화면의 주소를 쓴다).
 * @param {Record<string, string | undefined>} env
 * @returns {string | null}
 */
export function customerLinkOrigin(env) {
  const h = parsePublicHostname(env.PUBLIC_HOSTNAME);
  return h ? `https://${h}` : null;
}
