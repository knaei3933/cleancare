import { NextResponse, type NextRequest } from "next/server";
import { publicPathAllowed } from "./src/lib/public-entry.mjs";

/**
 * 앱 안의 두 번째 문. 첫 번째 문은 server.mjs 의 공개 입구 (src/lib/entry-server.mjs) 이고,
 * 거기를 지난 요청에는 x-intake-entry: public 이 붙는다 (손님이 보낸 같은 이름의 헤더는 server.mjs 가 늘 지운다).
 * 공개로 온 요청은 손님의 길(/apply · /my · /api/kakao/skill · /api/kakao/account · 정적 파일)만. 관리 화면은 404.
 * 표시가 없으면(사내 입구, 또는 server.mjs 없이 next start) 지금까지와 같다.
 */
export function middleware(req: NextRequest) {
  // review M2: driver 用 URL は、入口の種類に関係なく検索・共有 cache に残さない。
  if (/^\/driver\/r\/[A-Za-z0-9_-]{43}$/.test(req.nextUrl.pathname)) {
    const secure = NextResponse.next();
    secure.headers.set("cache-control", "private, no-store, max-age=0, must-revalidate");
    secure.headers.set("x-robots-tag", "noindex, nofollow");
    secure.headers.set("referrer-policy", "no-referrer");
    return secure;
  }
  if (req.headers.get("x-intake-entry") !== "public") return NextResponse.next();
  const ok = publicPathAllowed({
    method: req.method,
    url: req.nextUrl.pathname,
    nextAction: req.headers.get("next-action") ?? undefined,
  });
  if (ok) return NextResponse.next();
  return new NextResponse("Not Found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
}

// 정적 파일도 포함해 모든 길에서 돈다 (빼는 길을 두지 않는다)
export const config = { matcher: "/:path*" };
