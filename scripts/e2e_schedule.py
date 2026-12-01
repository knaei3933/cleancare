"""배송 후보일 (feat/schedule-sheet) 을 실제 화면·server action 으로 확인하고 스크린샷을 찍는다. 가상 값만 쓴다.

사용: 서버를 새 DATA_DIR 로 띄운 뒤 (TRUSTED_PROXY_HOPS=1)
  BASE=http://127.0.0.1:3471 ADMIN_USER=owner ADMIN_PASS=... python3 scripts/e2e_schedule.py screenshots/schedule-sheet
실패가 하나라도 있으면 종료 코드 1.
"""
import os
import sys
from datetime import date, timedelta

from playwright.sync_api import sync_playwright

from confirm_step import admin_proposed, customer_confirm

BASE = os.environ.get("BASE", "http://127.0.0.1:3471")
USER = os.environ["ADMIN_USER"]
PASS = os.environ["ADMIN_PASS"]
OUT = sys.argv[1] if len(sys.argv) > 1 else "screenshots/schedule-sheet"
os.makedirs(OUT, exist_ok=True)

start = date.today() + timedelta(days=5)
end = start + timedelta(days=13)
results = []


def check(name, cond, detail=""):
    results.append((name, bool(cond)))
    print(("PASS " if cond else "FAIL ") + name + (f"  ({detail})" if detail and not cond else ""))


def shot(page, name, full=True):
    page.screenshot(path=os.path.join(OUT, name), full_page=full)


def label(d):
    return f"{d.month}월 {d.day}일"


def fill_base(page, name, postal="100-0000"):
    page.goto(f"{BASE}/apply")
    page.fill("#moveInDate", start.isoformat())
    page.fill("#name", name)
    page.fill("#postalCode", postal)
    page.fill("#addressJa", "東京都架空区見本町4-5-6")
    page.fill("#buildingNameJa", "テストレジデンス")
    page.fill("#roomNumber", "502")
    page.check("input[name=elevator][value=yes]", force=True)
    page.check("input[name=autoLock][value=yes]", force=True)
    page.select_option("#realEstatePick", "__direct__")
    page.fill("#kakaoId", "demo_user_77")
    page.select_option("#entryType", "student")
    page.select_option("#serviceType", "fighting_rental")
    page.check("input[name=bicycle][value=no]", force=True)
    page.check("input[name=wantsDiscount][value=yes]", force=True)
    page.check("input[name=wantsUpgrade][value=no]", force=True)
    page.check("input[name=rentalTerm][value='1y']", force=True)
    page.fill("#rangeStart", start.isoformat())
    page.fill("#rangeEnd", end.isoformat())
    page.check("input[name=privacyConsent]", force=True)
    page.check("input[name=calendarConsent]", force=True)


def tap(page, d):
    page.click(f".cal-day[aria-label^='{label(d)} ']")


def submit(page):
    page.click("form button.primary")
    page.wait_for_selector(".done, .banner-error")
    return page.locator(".done").count() > 0


with sync_playwright() as p:
    browser = p.chromium.launch(executable_path="/usr/bin/google-chrome", headless=True)

    def phone(ip):
        return browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, locale="ko-KR", extra_http_headers={"X-Forwarded-For": ip})

    def pc(ip):
        return browser.new_context(viewport={"width": 1280, "height": 900}, locale="ko-KR", extra_http_headers={"X-Forwarded-For": ip})

    # ── 1. 스마트폰: 기간 → 달력 → 후보 3일, 하루는 오후만
    c = phone("198.51.100.1").new_page()
    c.goto(f"{BASE}/apply")
    check("폼: 희망 시간대 라디오는 없어짐", c.locator("input[name=preferredTimeSlot]").count() == 0)
    check("폼: 기간 전에는 달력 대신 안내", "기간" in (c.locator(".cand .strip-empty").text_content() or ""))
    fill_base(c, "가상 후보고객")
    c.wait_for_selector(".cal-day")
    check("폼: 기간의 날이 달력으로 (14일)", c.locator(".cal-day").count() == 14, str(c.locator(".cal-day").count()))
    d1, d2, d3 = start + timedelta(days=1), start + timedelta(days=3), start + timedelta(days=6)
    for d in (d1, d2, d3):
        tap(c, d)
    check("폼: 누른 날은 오전·오후 둘 다로 들어감", c.locator(".cand-list li").count() == 3 and c.locator("input[name=deliveryCandidates]").count() == 6)
    c.locator(".cand-list li").nth(1).locator("input[type=checkbox]").first.uncheck(force=True)
    check("폼: 한쪽 시간대를 끄면 그 시간대만 빠짐", c.locator("input[name=deliveryCandidates]").count() == 5)
    c.locator(".cand").scroll_into_view_if_needed()
    shot(c, "s1_apply_candidates_phone.png", full=False)
    shot(c, "s1b_apply_candidates_phone_full.png")
    # 기간을 줄여도 고른 것을 잊지 않고, 기간 밖은 보내지 않는다
    c.fill("#rangeEnd", (start + timedelta(days=5)).isoformat())
    check("폼: 기간을 줄이면 밖의 후보는 빠짐", c.locator(".cand-list li").count() == 2)
    c.fill("#rangeEnd", end.isoformat())
    check("폼: 다시 넓히면 돌아옴", c.locator(".cand-list li").count() == 3)
    ok = submit(c)
    check("폼: 후보일과 함께 저장", ok)
    link = c.input_value(".secret input")

    # ── 2. 서버 검사: 후보 없음 / 기간 밖 후보를 꾸며 보냄 / 우편번호 꼴
    c2 = phone("198.51.100.2").new_page()
    fill_base(c2, "가상 후보없음")
    check("서버: 후보 없이 보내면 거절", not submit(c2) and c2.locator("#deliveryCandidates-error").count() == 1)
    fill_base(c2, "가상 꾸밈")
    c2.wait_for_selector(".cal-day")
    tap(c2, d1)
    c2.evaluate(
        """(bad) => { const f = document.querySelector('form.form'); const i = document.createElement('input');
        i.type = 'hidden'; i.name = 'deliveryCandidates'; i.value = bad; f.appendChild(i); }""",
        (end + timedelta(days=3)).isoformat() + "|am",
    )
    ok = submit(c2)
    msg = c2.locator("#deliveryCandidates-error").text_content() if c2.locator("#deliveryCandidates-error").count() else ""
    check("서버: 기간 밖 후보를 꾸며 보내면 거절", not ok and "기간" in (msg or ""), msg)
    fill_base(c2, "가상 우편", postal="〒100-0000")
    c2.wait_for_selector(".cal-day")
    tap(c2, d1)
    check("서버: 〒 이 붙은 우편번호는 거절", not submit(c2) and c2.locator("#postalCode-error").count() == 1)
    fill_base(c2, "가상 전각우편", postal="１００－０００１")
    c2.wait_for_selector(".cal-day")
    tap(c2, d1)
    check("서버: 전각 숫자 우편번호는 반각으로 저장", submit(c2))

    # ── 3. 최대 10일: 11번째 날은 누를 수 없음
    c3 = phone("198.51.100.3").new_page()
    fill_base(c3, "가상 최대")
    c3.wait_for_selector(".cal-day")
    for i in range(10):
        tap(c3, start + timedelta(days=i))
    check("폼: 10일을 고르면 나머지 날은 꺼짐", c3.locator(f".cal-day[aria-label^='{label(start + timedelta(days=11))} ']").is_disabled())

    # ── 4. PC 화면
    w = pc("198.51.100.4").new_page()
    fill_base(w, "가상 PC고객")
    w.wait_for_selector(".cal-day")
    for d in (d1, d2):
        tap(w, d)
    w.locator(".cand").scroll_into_view_if_needed()
    shot(w, "s2_apply_candidates_pc.png", full=False)

    # ── 5. 고객 링크: 후보가 보이고, 고치기 화면은 고른 것을 그대로 들고 온다
    c.goto(link)
    c.wait_for_selector(".status-card")
    card = c.locator(".status-card").text_content() or ""
    check("내 신청: 고른 후보일이 보임", "고른 후보일" in card and "오전·오후" in card and "오후" in card, card[:120])
    c.click("button:has-text('신청 내용 바꾸기')")
    c.wait_for_selector(".cand-list li")
    check("고치기: 후보 3일이 그대로", c.locator(".cand-list li").count() == 3 and c.locator("input[name=deliveryCandidates]").count() == 5)
    shot(c, "s3_my_edit_candidates_phone.png", full=False)

    # ── 6. 관리 화면: 상세에 후보, 후보를 눌러 승인 → 캘린더
    a = pc("198.51.100.10").new_page()
    a.goto(f"{BASE}/admin/login")
    a.fill("#username", USER)
    a.fill("#password", PASS)
    a.click("button[type=submit]")
    a.wait_for_url("**/admin")
    lst = a.locator("table.apps").text_content() or ""
    check("관리 목록: 후보 수", "후보 3일" in lst, lst[:120])
    a.click("table.apps a:text('가상 후보고객')")
    a.wait_for_selector(".approve")
    detail = a.locator(".sheet").first.text_content() or ""
    check("관리 상세: 후보일과 시간대", f"{d1.isoformat()}(" in detail and f"{d3.isoformat()}(" in detail, detail[-200:])
    btns = a.locator(".approve .cand-pick button")
    check("승인 칸: 후보 버튼 (날×시간대 = 5개)", btns.count() == 5, str(btns.count()))
    btns.nth(2).click()  # d2 오후
    check("승인 칸: 후보를 누르면 배송일·시간대가 들어감", a.input_value("#deliveryDate") == d2.isoformat() and a.is_checked("input[name=timeSlotId][value=pm]"))
    shot(a, "s4_admin_detail_candidates_pc.png")
    a.click(".approve button.primary")
    admin_proposed(a)
    customer_confirm(c, link)
    a.goto(f"{BASE}/admin/calendar")
    cal = a.locator(".cal-list").text_content() or ""
    check("승인: 캘린더에 그 날 13:00~19:00", d2.isoformat() in cal and "13:00~19:00" in cal, cal[:120])

    # 스마트폰 폭의 관리 상세
    am = phone("198.51.100.11")
    am.add_cookies(a.context.cookies())
    mp = am.new_page()
    mp.goto(f"{BASE}/admin")
    mp.click("table.apps a:text('가상 전각우편')")
    mp.wait_for_selector(".approve")
    check("관리 상세: 전각 우편번호가 반각으로", "〒100-0001" in (mp.locator(".sheet").first.text_content() or ""))
    shot(mp, "s5_admin_detail_candidates_phone.png")

    browser.close()

failed = [n for n, ok in results if not ok]
print(f"\n{len(results) - len(failed)}/{len(results)} passed")
sys.exit(1 if failed else 0)
