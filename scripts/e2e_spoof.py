"""TRUSTED_PROXY_HOPS=0 (기본) 으로 띄운 서버에서, X-Forwarded-For 를 바꿔 가며 보내도
신청 횟수 제한·로그인 잠금을 피할 수 없는지 실제 경로로 확인한다. 가상 값만 쓴다.

사용: TRUSTED_PROXY_HOPS=0 으로 새 DATA_DIR 서버를 띄운 뒤
  BASE=http://127.0.0.1:3471 ADMIN_USER=owner ADMIN_PASS=... python3 scripts/e2e_spoof.py
"""
import os
import sys
from datetime import date, timedelta

from playwright.sync_api import sync_playwright

BASE = os.environ.get("BASE", "http://127.0.0.1:3471")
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
        return browser.new_context(locale="ko-KR", extra_http_headers={"X-Forwarded-For": ip}).new_page()

    oks = []
    for i in range(6):
        c = page(f"10.9.0.{i + 1}")
        c.goto(f"{BASE}/apply")
        c.fill("#moveInDate", start.isoformat())
        c.fill("#name", f"가상 꾸밈{i}")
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
        c.check("input[name=bicycle][value=no]", force=True)
        c.check("input[name=wantsDiscount][value=no]", force=True)
        c.check("input[name=wantsUpgrade][value=no]", force=True)
        c.check("input[name=rentalTerm][value='1y']", force=True)
        c.fill("#rangeStart", start.isoformat())
        c.fill("#rangeEnd", (start + timedelta(days=7)).isoformat())
        c.wait_for_selector(".cal-day")
        c.locator(".cal-day:not([disabled])").nth(2).click()
        c.check("input[name=privacyConsent]", force=True)
        c.check("input[name=calendarConsent]", force=True)
        c.click("form button.primary")
        c.wait_for_selector(".done, .banner-error")
        oks.append(c.locator(".done").count() > 0)
    check("신청: X-Forwarded-For 를 바꿔도 5건까지만 (6건째 거절)", oks == [True] * 5 + [False], str(oks))

    msgs = []
    for i in range(6):
        a = page(f"10.8.0.{i + 1}")
        a.goto(f"{BASE}/admin/login")
        a.fill("#username", USER)
        a.fill("#password", "wrong-password-x")
        a.click("button.primary")
        a.wait_for_selector(".banner-error")
        msgs.append(a.locator(".banner-error").text_content() or "")
    check("로그인: X-Forwarded-For 를 바꿔도 6번째는 잠김", "잠시" in msgs[-1], msgs[-1])
    browser.close()

print(f"\n{sum(results)}/{len(results)} passed")
sys.exit(0 if all(results) else 1)
