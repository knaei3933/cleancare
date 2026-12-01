"""실제 경로(server.mjs → server action → DB)로 "한꺼번에 보내기"를 확인한다 (REVIEW-pg M1). 가상 값만 쓴다.

1) 브라우저로 폼을 한 번 채워 server action 요청을 잡고(서버로는 보내지 않음),
2) 같은 요청을 N 개 동시에 보낸다.
  - 신청: 같은 곳에서 N 건 → 저장은 상한(5)까지만이어야 한다.
  - 로그인: 틀린 비밀번호 N 번 → "틀림"/"잠김" 응답 수를 센다 (DB 의 실패 수는 따로 확인).

사용: 서버를 새 DB 와 TRUSTED_PROXY_HOPS=0 으로 띄운 뒤 (모두 같은 곳 127.0.0.1)
  BASE=http://127.0.0.1:3320 python3 scripts/race.py submit 12
  BASE=http://127.0.0.1:3320 ADMIN_USER=owner python3 scripts/race.py login 12
마지막 줄은 JSON. 신청은 상한과 맞지 않으면 종료 코드 1.
"""
import json
import os
import sys
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta

from playwright.sync_api import sync_playwright

BASE = os.environ.get("BASE", "http://127.0.0.1:3320")
MODE = sys.argv[1]
N = int(sys.argv[2]) if len(sys.argv) > 2 else 12
LIMIT = 5


def capture(fill, path):
    """폼을 보내는 server action 요청(헤더·본문)을 잡고 막는다."""
    got = {}
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path="/usr/bin/google-chrome", headless=True)
        page = browser.new_page()

        def handler(route, request):
            # 신청서를 보내는 action 만 (우편번호로 주소를 찾는 action 도 POST 라서 본문에 동의 칸이 있는 것만. REVIEW-addon-prices L4)
            body = request.post_data_buffer or b""
            if request.method == "POST" and "next-action" in request.headers and not got and (b"privacyConsent" in body or b"$token" in body or b"password" in body):
                got["headers"] = {k: v for k, v in request.headers.items() if k.lower() not in ("content-length", "host", "connection")}
                got["body"] = request.post_data_buffer
                route.abort()
            else:
                route.continue_()

        page.route(f"{BASE}{path}", handler)
        page.goto(f"{BASE}{path}")
        fill(page)
        page.click("form button.primary")
        page.wait_for_timeout(1500)
        browser.close()
    if not got:
        raise SystemExit("server action 요청을 잡지 못했습니다")
    return got


def fill_apply(page):
    start = date.today() + timedelta(days=4)
    page.fill("#moveInDate", start.isoformat())
    page.fill("#name", "가상 동시")
    page.fill("#postalCode", "100-0000")
    page.fill("#addressJa", "東京都架空区見本町1-2-3")
    page.fill("#buildingNameJa", "サンプルハイツ")
    page.fill("#roomNumber", "203")
    page.check("input[name=elevator][value=yes]", force=True)
    page.check("input[name=autoLock][value=yes]", force=True)
    page.select_option("#realEstatePick", "__direct__")
    page.fill("#kakaoId", "demo_user_02")
    page.select_option("#entryType", "working_holiday")
    page.select_option("#serviceType", "fighting_rental")
    page.check("input[name=bicycle][value=no]", force=True)
    page.check("input[name=wantsDiscount][value=no]", force=True)
    page.check("input[name=wantsUpgrade][value=no]", force=True)
    page.check("input[name=rentalTerm][value='1y']", force=True)
    page.fill("#rangeStart", start.isoformat())
    page.fill("#rangeEnd", (start + timedelta(days=7)).isoformat())
    page.wait_for_selector(".cal-day")
    page.locator(".cal-day:not([disabled])").nth(2).click()
    page.check("input[name=privacyConsent]", force=True)
    page.check("input[name=calendarConsent]", force=True)


def fill_login(page):
    page.fill("#username", os.environ.get("ADMIN_USER", "owner"))
    page.fill("#password", "wrong-password-race")


def send(req, path):
    r = urllib.request.Request(f"{BASE}{path}", data=req["body"], headers=req["headers"], method="POST")
    with urllib.request.urlopen(r, timeout=120) as res:
        return res.read().decode("utf-8", "replace")


path = "/apply" if MODE == "submit" else "/admin/login"
req = capture(fill_apply if MODE == "submit" else fill_login, path)
with ThreadPoolExecutor(max_workers=N) as ex:
    bodies = list(ex.map(lambda _: send(req, path), range(N)))

if MODE == "submit":
    ok = sum('"token"' in b for b in bodies)
    limited = sum("너무 많" in b for b in bodies)
    print(json.dumps({"mode": MODE, "sent": N, "accepted": ok, "rateLimited": limited, "limit": LIMIT}))
    sys.exit(0 if ok == LIMIT and limited == N - LIMIT else 1)
else:
    invalid = sum("맞지 않습니다" in b for b in bodies)
    locked = sum("잠시 로그인할 수 없습니다" in b for b in bodies)
    print(json.dumps({"mode": MODE, "sent": N, "invalid": invalid, "locked": locked}))
    # 곳+아이디 기준(5번)에서 멈춰야 한다 (REVIEW-pg L-r2-1)
    sys.exit(0 if invalid == 5 and locked == N - 5 else 1)
