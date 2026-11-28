"""IPv6 주소를 같은 /64 안에서 바꿔 가며 보내도 신청 횟수 제한·로그인 잠금을 피할 수 없는지 (REVIEW-nas M3).
가상 값만 쓴다. Cloudflare 가 붙이는 마지막 항목을 흉내 내려고, 앱을 TRUSTED_PROXY_HOPS=1 로 직접 띄운다
(deploy/nas/compose.local-test.yml 의 127.0.0.1:3330).

사용: BASE=http://127.0.0.1:3330 ADMIN_USER=owner ADMIN_PASS=... python3 scripts/e2e_ipv6.py
"""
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
        c.fill("#addressJa", "東京都架空区見本町1-2-3")
        c.fill("#buildingNameJa", "サンプルハイツ")
        c.fill("#roomNumber", "203")
        c.check("input[name=elevator][value=yes]", force=True)
        c.fill("#contact", "kakao: demo_user_01")
        c.select_option("#entryType", "working_holiday")
        c.select_option("#serviceType", "fighting_rental")
        c.check("input[name=basicAppliances][value=washer]", force=True)
        c.check("input[name=bicycle][value=no]", force=True)
        c.check("input[name=wantsDiscount][value=no]", force=True)
        c.check("input[name=wantsUpgrade][value=no]", force=True)
        c.fill("#rangeStart", start.isoformat())
        c.fill("#rangeEnd", (start + timedelta(days=7)).isoformat())
        c.check("input[name=privacyConsent]", force=True)
        c.check("input[name=calendarConsent]", force=True)
        c.click("form button.primary")
        c.wait_for_selector(".done, .banner-error")
        oks.append(c.locator(".done").count() > 0)
    check("신청: 같은 /64 에서 IPv6 를 바꿔도 5건까지만 (6건째 거절)", oks == [True] * 5 + [False], str(oks))

    msgs = []
    for i in range(5):
        a = page(f"2001:db8:ef:1::{i + 1:x}")
        a.goto(f"{BASE}/admin/login")
        a.fill("#username", USER)
        a.fill("#password", "wrong-password-x")
        a.click("button.primary")
        a.wait_for_selector(".banner-error")
    a = page("2001:db8:ef:1:9999::1")
    a.goto(f"{BASE}/admin/login")
    a.fill("#username", USER)
    a.fill("#password", PASS)
    a.click("button.primary")
    a.wait_for_selector(".banner-error, a[href='/admin/calendar'], h1")
    err = a.locator(".banner-error")
    msg = err.text_content() if err.count() else ""
    check("로그인: 같은 /64 에서 IPv6 를 바꿔도 5번 틀린 뒤엔 맞는 비밀번호도 잠김", "잠시" in (msg or ""), msg or "(잠기지 않음)")

    b = page("2001:db8:ef:2::1")
    b.goto(f"{BASE}/admin/login")
    b.fill("#username", USER)
    b.fill("#password", PASS)
    b.click("button.primary")
    b.wait_for_load_state("networkidle")
    check("로그인: 다른 /64 의 대표는 바로 들어간다", "/admin/login" not in b.url and b.locator(".banner-error").count() == 0, b.url)
    browser.close()

print(f"\n{sum(results)}/{len(results)} passed")
sys.exit(0 if all(results) else 1)
