"""화면 흐름을 따라가며 스크린샷을 찍는다 (가상 값만 사용).

사용: 서버를 띄운 뒤
  BASE=http://localhost:3471 ADMIN_USER=owner ADMIN_PASS=... python3 scripts/screenshots.py screenshots
"""
import os
import sys
from datetime import date, timedelta

from playwright.sync_api import sync_playwright

BASE = os.environ.get("BASE", "http://localhost:3471")
USER = os.environ["ADMIN_USER"]
PASS = os.environ["ADMIN_PASS"]
OUT = sys.argv[1] if len(sys.argv) > 1 else "screenshots"
os.makedirs(OUT, exist_ok=True)

start = date.today() + timedelta(days=4)
end = start + timedelta(days=7)
pick = start + timedelta(days=2)


def shot(page, name, full=True):
    path = os.path.join(OUT, name)
    page.screenshot(path=path, full_page=full)
    print(path)


with sync_playwright() as p:
    browser = p.chromium.launch(executable_path="/usr/bin/google-chrome", headless=True)
    phone = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, locale="ko-KR")
    pc = browser.new_context(viewport={"width": 1280, "height": 900}, locale="ko-KR")
    c = phone.new_page()

    # 1. 고객 폼: 짧은 기간을 먼저 넣어 경고 띠를 보여 준다
    c.goto(f"{BASE}/apply")
    c.fill("#moveInDate", start.isoformat())
    c.fill("#name", "테스트 김하나")
    c.fill("#postalCode", "100-0000")
    c.fill("#addressJa", "東京都架空区見本町1-2-3")
    c.fill("#buildingNameJa", "サンプルハイツ")
    c.fill("#roomNumber", "203")
    c.check("input[name=elevator][value=yes]", force=True)
    c.check("input[name=autoLock][value=yes]", force=True)
    c.select_option("#realEstatePick", "__other__")
    c.fill("#realEstateAgency", "가상부동산")
    c.fill("#kakaoId", "demo_user_01")
    c.select_option("#entryType", "working_holiday")
    c.select_option("#serviceType", "fighting_rental")
    for v in ["kettle", "dryer"]:
        c.check(f"input[name=desiredAppliances][value={v}]", force=True)
    c.check("input[name=bicycle][value=no]", force=True)
    c.fill("#otherExtras", "냉장고 시트")
    c.check("input[name=wantsDiscount][value=yes]", force=True)
    c.check("input[name=wantsUpgrade][value=yes]", force=True)
    c.check("input[name=rentalTerm][value='1y']", force=True)
    c.fill("#rangeStart", start.isoformat())
    c.fill("#rangeEnd", (start + timedelta(days=4)).isoformat())
    c.wait_for_selector(".cal-day")
    c.locator(".cal-day:not([disabled])").nth(2).click()
    c.locator(".range-set").scroll_into_view_if_needed()
    shot(c, "01_customer_form_short_range.png", full=False)
    c.fill("#rangeEnd", end.isoformat())
    c.check("input[name=privacyConsent]", force=True)
    c.check("input[name=calendarConsent]", force=True)
    shot(c, "02_customer_form_filled.png")
    c.click("button.primary")
    c.wait_for_selector(".done")
    shot(c, "03_customer_submitted_link.png", full=False)
    link = c.input_value(".secret input")

    # 2. 대표: 로그인 없이 → 로그인 화면
    a = pc.new_page()
    a.goto(f"{BASE}/admin")
    assert "/admin/login" in a.url, a.url
    shot(a, "04_admin_login_required.png", full=False)
    a.fill("#username", USER)
    a.fill("#password", PASS)
    a.click("button.primary")
    a.wait_for_url(f"{BASE}/admin")
    shot(a, "05_admin_list_pending.png")
    a.click("table.apps a")
    a.wait_for_selector(".approve")
    a.fill("#deliveryDate", pick.isoformat())
    a.check("input[name=timeSlotId][value=pm]", force=True)
    a.check("input[name=discountApplied]")
    shot(a, "06_admin_approve_panel.png")
    a.click(".approve button.primary")
    a.wait_for_selector(".status-pill.st-approved")
    shot(a, "07_admin_approved.png")

    # 3. 고객: 확정 확인 → 변경
    c.goto(link)
    c.wait_for_selector(".status-card")
    shot(c, "08_customer_status_approved.png", full=False)
    c.click("button:has-text('신청 내용 바꾸기')")
    c.fill("#roomNumber", "305")
    c.check("input[name=bicycle][value=yes]", force=True)
    c.check("input[name=privacyConsent]", force=True)
    c.check("input[name=calendarConsent]", force=True)
    c.click("button.primary >> text=바꾼 내용 저장")
    c.wait_for_selector(".status-card.st-changed")
    shot(c, "09_customer_changed_waiting.png", full=False)

    # 4. 대표: 변경 요청 보기 + 캘린더 표시
    a.goto(f"{BASE}/admin")
    shot(a, "10_admin_list_change_requested.png")
    a.click("table.apps a")
    a.wait_for_selector(".banner-warn")
    shot(a, "11_admin_change_detail.png")
    a.goto(f"{BASE}/admin/calendar")
    shot(a, "12_dev_calendar_flagged.png")
    a.goto(f"{BASE}/admin")
    a.click("table.apps a")
    a.wait_for_selector(".approve")
    a.click(".approve button.primary")
    a.wait_for_selector(".status-pill.st-approved")
    a.goto(f"{BASE}/admin/calendar")
    shot(a, "13_dev_calendar_reapproved.png")

    # 5. 고객: 취소 요청 → 대표가 취소 승인
    c.goto(link)
    c.reload()
    c.wait_for_selector(".status-card")
    c.click("text=취소 요청하기")
    shot(c, "14_customer_cancel_confirm.png", full=False)
    c.click("text=네, 취소를 요청합니다")
    c.wait_for_selector("text=취소 요청 확인 중")
    shot(c, "15_customer_cancel_requested.png", full=False)

    a.goto(f"{BASE}/admin")
    a.click("table.apps a")
    a.wait_for_selector(".cancel-req")
    # feat/kakao-flow: 승인 뒤의 취소는 대표가 수수료(엔)를 매번 넣는다 (0 도 됨)
    if a.locator("#feeAmount").count():
        a.fill("#feeAmount", "0")
    a.click(".cancel-req button.danger")
    a.wait_for_selector(".status-pill.st-cancelled")
    a.goto(f"{BASE}/admin")
    shot(a, "16_admin_list_cancelled.png")
    a.goto(f"{BASE}/admin/calendar")
    shot(a, "17_dev_calendar_removed.png", full=False)

    # 6. 틀린 토큰
    c.goto(f"{BASE}/my#t=" + "A" * 43)
    c.reload()
    c.wait_for_selector(".done")
    shot(c, "18_customer_wrong_token.png", full=False)

    browser.close()
