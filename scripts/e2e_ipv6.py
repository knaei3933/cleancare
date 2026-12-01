"""IPv6 주소를 같은 /64 안에서 바꿔 가며 보내도 신청 횟수 제한·로그인 잠금을 피할 수 없는지 (REVIEW-nas M3).
가상 값만 쓴다. Cloudflare 가 붙이는 마지막 항목을 흉내 내려고, 앱을 TRUSTED_PROXY_HOPS=1 로 직접 띄운다
(deploy/nas/compose.local-test.yml 의 127.0.0.1:3330).

사용: BASE=http://127.0.0.1:3330 ADMIN_USER=owner ADMIN_PASS=... python3 scripts/e2e_ipv6.py
"""
import json
import os
import sys
from datetime import date, timedelta

from playwright.sync_api import sync_playwright

BASE = os.environ.get("BASE", "http://127.0.0.1:3330")
USER = os.environ["ADMIN_USER"]
PASS = os.environ["ADMIN_PASS"]
start = date.today() + timedelta(days=4)
results = []


def check(name, cond, detail=""):
    results.append(bool(cond))
    print(("PASS " if cond else "FAIL ") + name + (f"  ({detail})" if detail and not cond else ""))


with sync_playwright() as p:
    browser = p.chromium.launch(executable_path="/usr/bin/google-chrome", headless=True)

    def page(ip):
        # 손님이 꾸민 앞부분 + Cloudflare 가 붙인 실제 주소(마지막)
        return browser.new_context(locale="ko-KR", extra_http_headers={"X-Forwarded-For": f"6.6.6.6, {ip}"}).new_page()

    oks = []
    for i in range(6):
        c = page(f"2001:db8:ab:cd::{i + 1:x}")
        c.goto(f"{BASE}/apply")
        c.fill("#moveInDate", start.isoformat())
        c.fill("#name", f"가상 육번{i}")
        c.fill("#postalCode", "100-0000")
        c.fill("#addressJa", "東京都架空区見本町1-2-3")
        c.fill("#buildingNameJa", "サンプルハイツ")
        c.fill("#roomNumber", "203")
        c.check("input[name=elevator][value=yes]", force=True)
        c.check("input[name=autoLock][value=yes]", force=True)
        c.select_option("#realEstatePick", "__direct__")
        c.fill("#kakaoId", "demo_user_01")
        c.select_option("#entryType", "working_holiday")
        c.select_option("#serviceType", "fighting_rental")
        # 렌탈 기간은 필수 (feat/term-capup 부터. REVIEW-addon-prices L4)
        c.check("input[name=rentalTerm][value='1y']", force=True)
        c.check("input[name=bicycle][value=no]", force=True)
        c.check("input[name=wantsDiscount][value=no]", force=True)
        c.check("input[name=wantsUpgrade][value=no]", force=True)
        c.fill("#rangeStart", start.isoformat())
        c.fill("#rangeEnd", (start + timedelta(days=7)).isoformat())
        c.wait_for_selector(".cal-day")
        c.locator(".cal-day:not([disabled])").nth(2).click()
        c.check("input[name=privacyConsent]", force=True)
        c.check("input[name=calendarConsent]", force=True)
        c.click("form button.primary")
        c.wait_for_selector(".done, .banner-error")
        oks.append(c.locator(".done").count() > 0)
    check("신청: 같은 /64 에서 IPv6 를 바꿔도 5건까지만 (6건째 거절)", oks == [True] * 5 + [False], str(oks))

    # 로그인은 화면이 아니라 server action 의 응답(상태 코드·본문)과 세션 쿠키로 판단한다 (REVIEW-nas R2:
    # 로그인 화면에는 원래 h1 이 있어, 화면을 기다리면 결과가 나오기 전에 판정하는 일이 있었다)
    def try_login(ip, password):
        ctx = browser.new_context(locale="ko-KR", extra_http_headers={"X-Forwarded-For": f"6.6.6.6, {ip}"})
        pg = ctx.new_page()
        got = {}

        # server action 의 POST 를 Playwright 의 HTTP 로 대신 보내 원래 바이트를 받는다
        # (브라우저 쪽 응답 본문은 text/x-component 에 charset 이 없어 글자가 깨진다)
        def on_route(route):
            if route.request.method != "POST":
                return route.continue_()
            r = route.fetch()
            got["status"] = r.status
            got["raw"] = r.body().decode("utf-8")
            got["cookie"] = "cc_admin=" in (r.headers.get("set-cookie") or "")
            route.fulfill(response=r)

        pg.route("**/admin/login", on_route)
        pg.goto(f"{BASE}/admin/login")
        pg.fill("#username", USER)
        pg.fill("#password", password)
        with pg.expect_response(lambda r: r.request.method == "POST" and "/admin/login" in r.url):
            pg.click("button.primary")
        body = ""
        for line in got.get("raw", "").splitlines():
            head, _, rest = line.partition(":")
            if head.isdigit() and rest.startswith("{"):
                try:
                    body = json.loads(rest).get("error") or body
                except ValueError:
                    pass
        ctx.close()
        return got.get("status"), body, got.get("cookie", False)

    wrong = [try_login(f"2001:db8:ef:1::{i + 1:x}", "wrong-password-x") for i in range(5)]
    check(
        "로그인: 5번 틀림은 모두 '맞지 않습니다' (쿠키 없음)",
        all(st == 200 and "맞지 않습니다" in b and not ck for st, b, ck in wrong),
        str([(st, ck) for st, b, ck in wrong]),
    )
    st, body, cookie = try_login("2001:db8:ef:1:9999::1", PASS)
    check(
        "로그인: 같은 /64 에서 IPv6 를 바꿔도 5번 틀린 뒤엔 맞는 비밀번호도 잠김",
        st == 200 and "잠시 로그인할 수 없습니다" in body and not cookie,
        f"status={st} cookie={cookie}",
    )
    st, body, cookie = try_login("2001:db8:ef:2::1", PASS)
    check("로그인: 다른 /64 의 대표는 바로 들어간다 (세션 쿠키)", cookie and "잠시" not in body, f"status={st} cookie={cookie}")
    browser.close()

print(f"\n{sum(results)}/{len(results)} passed")
sys.exit(0 if all(results) else 1)
