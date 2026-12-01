"""실제 경로(폼 전송·server action)로 경계를 확인하고, 바뀐 화면을 찍는다. 가상 값만 쓴다.

사용: 서버를 새 DATA_DIR 로 띄운 뒤
  BASE=http://127.0.0.1:3471 ADMIN_USER=owner ADMIN_PASS=... python3 scripts/e2e.py screenshots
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
OUT = sys.argv[1] if len(sys.argv) > 1 else "screenshots"
os.makedirs(OUT, exist_ok=True)

start = date.today() + timedelta(days=4)
end = start + timedelta(days=7)
pick = start + timedelta(days=2)
results = []


def check(name, cond, detail=""):
    results.append((name, bool(cond)))
    print(("PASS " if cond else "FAIL ") + name + (f"  ({detail})" if detail and not cond else ""))


def shot(page, name, full=True):
    page.screenshot(path=os.path.join(OUT, name), full_page=full)


def fill_form(page, name, move_in=None, rs=None, re_=None):
    page.goto(f"{BASE}/apply")
    page.fill("#moveInDate", (move_in or start).isoformat())
    page.fill("#name", name)
    page.fill("#postalCode", "100-0000")
    page.fill("#addressJa", "東京都架空区見本町1-2-3")
    page.fill("#buildingNameJa", "サンプルハイツ")
    page.fill("#roomNumber", "203")
    page.check("input[name=elevator][value=yes]", force=True)
    page.check("input[name=autoLock][value=yes]", force=True)
    page.select_option("#realEstatePick", "__direct__")
    page.fill("#kakaoId", "demo_user_01")
    page.select_option("#entryType", "working_holiday")
    page.select_option("#serviceType", "fighting_rental")
    page.check("input[name=bicycle][value=no]", force=True)
    page.check("input[name=wantsDiscount][value=no]", force=True)
    page.check("input[name=wantsUpgrade][value=no]", force=True)
    page.check("input[name=rentalTerm][value='1y']", force=True)
    page.fill("#rangeStart", (rs or start).isoformat())
    page.fill("#rangeEnd", (re_ or end).isoformat())
    pick_candidates(page, 1)
    page.check("input[name=privacyConsent]", force=True)
    page.check("input[name=calendarConsent]", force=True)


def pick_candidates(page, n, skip=2):
    """후보일 달력에서 고를 수 있는 날을 skip 번째부터 n 개 누른다 (처음엔 오전·오후 둘 다)"""
    page.wait_for_selector(".cal-day")
    days = page.locator(".cal-day:not([disabled])")
    for i in range(skip, skip + n):
        days.nth(i).click()


def submit(page):
    page.click("form button.primary")
    page.wait_for_selector(".done, .banner-error")
    return page.locator(".done").count() > 0


def link_of(page):
    return page.input_value(".secret input")


with sync_playwright() as p:
    browser = p.chromium.launch(executable_path="/usr/bin/google-chrome", headless=True)

    def phone(ip):
        return browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, locale="ko-KR", extra_http_headers={"X-Forwarded-For": ip})

    def pc(ip):
        return browser.new_context(viewport={"width": 1280, "height": 900}, locale="ko-KR", extra_http_headers={"X-Forwarded-For": ip})

    # ── 1. 폼 경계: 배송 시작일이 입주일보다 앞 / 6일 범위 → 서버가 거절 (실제 폼 전송)
    c = phone("192.0.2.1").new_page()
    fill_form(c, "가상 경계1", move_in=start + timedelta(days=1), rs=start, re_=end)
    ok = submit(c)
    msg = c.locator("#rangeStart-error").text_content() if c.locator("#rangeStart-error").count() else ""
    check("폼: 시작일 < 입주일 은 저장 안 됨", not ok and "입주일" in (msg or ""), msg)
    c.locator("#rangeStart").scroll_into_view_if_needed()
    shot(c, "v2_01_form_before_movein_rejected.png", full=False)
    fill_form(c, "가상 경계2", rs=start, re_=start + timedelta(days=5))
    check("폼: 6일 범위는 저장 안 됨", not submit(c))
    fill_form(c, "가상 경계3", move_in=date.today() - timedelta(days=400))
    check("폼: 입주일이 1년보다 더 과거면 저장 안 됨", not submit(c))

    # ── 1b. 동의 두 가지 (둘 다 필수, 문구의 판이 다르면 다시 확인)
    fill_form(c, "가상 동의1")
    c.uncheck("input[name=calendarConsent]", force=True)
    ok = submit(c)
    msg = c.locator("#calendarConsent-error").text_content() if c.locator("#calendarConsent-error").count() else ""
    check("동의: ② Google 캘린더 동의 없이는 저장 안 됨", not ok and "Google 캘린더" in (msg or ""), msg)
    fill_form(c, "가상 동의2")
    c.uncheck("input[name=privacyConsent]", force=True)
    check("동의: ① 개인정보 동의 없이는 저장 안 됨", not submit(c) and c.locator("#privacyConsent-error").count() == 1)
    fill_form(c, "가상 동의3")
    c.evaluate("() => { document.querySelector('input[name=consentPrivacyVersion]').value = 'privacy-v1-000000000000'; }")
    ok = submit(c)
    msg = c.locator("#privacyConsent-error").text_content() if c.locator("#privacyConsent-error").count() else ""
    check("동의: 화면의 판이 서버의 판과 다르면 저장 안 됨", not ok and "바뀌었" in (msg or ""), msg)
    c.goto(f"{BASE}/apply")
    c.click("text=① 개인정보 수집·이용 안내 — 전문 보기")
    body = c.locator(".consent").text_content() or ""
    check("동의: 전문에 미설정 칸은 (미정)", "사업자 이름: (미정)" in body and "Google LLC(미국)" in body, body[:120])
    shot(c, "v3_01_consent_two_checks.png")

    # ── 2. 신청 횟수 제한 (같은 곳 5번까지)
    cl = phone("192.0.2.50").new_page()
    oks = []
    for i in range(5):
        fill_form(cl, f"가상 제한{i}")
        oks.append(submit(cl))
    fill_form(cl, "가상 제한6")
    sixth = submit(cl)
    banner = cl.locator(".banner-error").text_content() if cl.locator(".banner-error").count() else ""
    check("횟수 제한: 같은 곳 5건은 통과", all(oks))
    check("횟수 제한: 6건째는 거절", not sixth and "너무 많" in (banner or ""), banner)
    other = phone("192.0.2.51").new_page()
    fill_form(other, "가상 다른곳")
    check("횟수 제한: 다른 곳은 영향 없음", submit(other))

    # ── 3. 로그인 잠금은 보낸 곳별
    atk = pc("203.0.113.66").new_page()
    for i in range(5):
        atk.goto(f"{BASE}/admin/login")
        atk.fill("#username", USER)
        atk.fill("#password", "wrong-password-x")
        atk.click("button.primary")
        atk.wait_for_selector(".banner-error")
    atk.goto(f"{BASE}/admin/login")
    atk.fill("#username", USER)
    atk.fill("#password", PASS)
    atk.click("button.primary")
    atk.wait_for_selector(".banner-error")
    lock_msg = atk.locator(".banner-error").text_content()
    check("로그인: 5번 틀린 곳은 맞는 비밀번호도 잠시 거절", "잠시" in (lock_msg or ""), lock_msg)
    shot(atk, "v2_02_login_locked_for_that_source.png", full=False)

    a = pc("198.51.100.10").new_page()
    a.goto(f"{BASE}/admin/login")
    a.fill("#username", USER)
    a.fill("#password", PASS)
    a.click("button.primary")
    a.wait_for_url(f"{BASE}/admin")
    check("로그인: 대표는 다른 곳에서 바로 로그인", a.url.endswith("/admin"))

    # ── 4. 승인 (시간대 오전/오후) → 캘린더
    cust = phone("192.0.2.60").new_page()
    fill_form(cust, "테스트 김하나")
    submit(cust)
    link1 = link_of(cust)

    # ── 4a. 렌탈 신청 하나 (feat/one-rental-form): /rental → /apply, 우편번호·이용 부동산 필수, 관리 화면에 보인다
    rp = phone("192.0.2.61").new_page()
    rp.goto(f"{BASE}/rental")
    check("렌탈: /rental 은 /apply 의 렌탈 신청으로", rp.url.endswith("/apply") and "렌탈 신청" in (rp.locator("h1").text_content() or ""), rp.url)
    fill_form(rp, "가상 우편없음")
    rp.fill("#postalCode", "53-0001")
    ok = submit(rp)
    check("렌탈: 우편번호가 7자리가 아니면 서버가 거절", not ok and rp.locator("#postalCode-error").count() == 1)
    fill_form(rp, "가상 부동산고객")
    rp.select_option("#realEstatePick", "__other__")
    ok = submit(rp)
    check("렌탈: 부동산을 통해 왔는데 이름이 없으면 거절", not ok and rp.locator("#realEstateAgency-error").count() == 1)
    rp.fill("#realEstateAgency", "가상부동산 우메다점")
    # 앞의 오류 띠가 남아 있으므로 .done 만 기다린다
    rp.click("form button.primary")
    rp.wait_for_selector(".done")
    check("렌탈: 이름을 적으면 저장", rp.locator(".done").count() == 1)
    a.goto(f"{BASE}/admin")
    lst = a.locator("table.apps").text_content() or ""
    check("렌탈: 관리 목록에 우편번호·이용 부동산", "〒100-0000" in lst and "가상부동산 우메다점" in lst and "부동산 없이 직접 신청" in lst, lst[:120])
    a.click("table.apps a:text('가상 부동산고객')")
    a.wait_for_selector(".approve")
    sheet = a.locator(".sheet").first.text_content() or ""
    check("렌탈: 관리 상세에 우편번호·이용 부동산·후보일", "〒100-0000" in sheet and "가상부동산 우메다점" in sheet and f"{pick.isoformat()}(" in sheet and "오전·오후" in sheet, sheet[:120])
    check("렌탈: 승인 칸에 고객의 후보 (오전·오후 두 개)", a.locator(".approve .cand-pick button").count() == 2)
    shot(a, "r1_admin_detail_postal_agency.png")
    a.goto(f"{BASE}/admin")
    a.click("table.apps a:text('테스트 김하나')")
    a.wait_for_selector(".approve")
    check("승인: 시간대를 고르기 전에는 승인 버튼이 꺼져 있음", a.locator(".approve button.primary").is_disabled())
    a.fill("#deliveryDate", pick.isoformat())
    # 브라우저 쪽 막음을 걷어내고 시간대 없이 server action 으로 보낸다 → 서버가 거절해야 함
    a.evaluate("""() => { document.querySelectorAll('.approve input[name=timeSlotId]').forEach(e => e.required = false);
      const b = document.querySelector('.approve button.primary'); b.disabled = false; b.click(); }""")
    a.wait_for_selector(".approve .banner-error")
    check("승인: 시간대 없이 보낸 요청은 서버가 거절", "시간대" in (a.locator(".approve .banner-error").text_content() or ""))
    check("승인: 거절된 뒤에도 승인 대기 그대로", a.locator(".status-pill.st-pending").count() == 1)
    a.check("input[name=timeSlotId][value=pm]", force=True)
    shot(a, "v2_03_admin_approve_two_slots.png")
    a.click(".approve button.primary")
    # feat/confirm-flow: 대표가 고른 날은 고객이 /my 에서 확정해야 캘린더에 들어간다
    admin_proposed(a)
    a.goto(f"{BASE}/admin/calendar")
    check("확정 전: 캘린더에 아직 없음", a.locator("text=들어간 일정이 없습니다").count() == 1)
    customer_confirm(cust, link1)
    a.goto(f"{BASE}/admin/calendar")
    cal = a.locator(".cal-list").text_content() or ""
    check("승인: 캘린더에 13:00~19:00 일정", "13:00~19:00" in cal, cal[:80])

    # ── 4b. 고객이 고칠 때도 동의 두 가지를 다시 받는다
    cust.goto(link1)
    cust.reload()
    cust.wait_for_selector(".status-card")
    cust.click("button:has-text('신청 내용 바꾸기')")
    cust.fill("#roomNumber", "305")
    cust.click("button.primary >> text=바꾼 내용 저장")
    # 고칠 곳이 둘(동의 두 가지)이면 폼 위에 오류 목록 (form-v3)
    cust.wait_for_selector(".banner-error, .error-summary")
    check("고치기: 동의 체크 없이는 저장 안 됨", cust.locator("#privacyConsent-error").count() == 1 and cust.locator("#calendarConsent-error").count() == 1)
    check("고치기: 오류 둘이면 위에 목록", cust.locator(".error-summary .error-jump").count() == 2)
    cust.check("input[name=privacyConsent]", force=True)
    cust.check("input[name=calendarConsent]", force=True)
    cust.click("button.primary >> text=바꾼 내용 저장")
    cust.wait_for_selector(".status-card.st-changed")
    check("고치기: 동의하면 저장 → 변경 확인 중", cust.locator(".status-card.st-changed").count() == 1)

    # ── 5. 고객 취소 요청 → 일정은 남고 표시 → 대표 취소 승인 → 삭제
    cust.goto(link1)
    cust.reload()
    cust.wait_for_selector(".status-card")
    cust.click("text=취소 요청하기")
    shot(cust, "v2_04_customer_cancel_request_confirm.png", full=False)
    cust.click("text=네, 취소를 요청합니다")
    cust.wait_for_selector("text=취소 요청 확인 중")
    shot(cust, "v2_05_customer_cancel_requested.png", full=False)
    check("취소 요청: 고객 화면에서 바꾸기 버튼이 사라짐", cust.locator("button:has-text('신청 내용 바꾸기')").count() == 0)
    a.goto(f"{BASE}/admin/calendar")
    cal = a.locator(".cal-list").text_content() or ""
    check("취소 요청: 일정은 남고 '취소 요청' 표시", "[취소 요청·확인 대기]" in cal)
    shot(a, "v2_06_calendar_cancel_requested.png", full=False)
    a.goto(f"{BASE}/admin")
    shot(a, "v2_07_admin_list_cancel_requested.png")
    a.click("table.apps a:text('테스트 김하나')")
    a.wait_for_selector(".cancel-req")
    shot(a, "v2_08_admin_cancel_request_panel.png")
    # feat/kakao-flow: 승인 뒤의 취소는 대표가 수수료(엔)를 매번 넣는다 (0 도 됨)
    if a.locator("#feeAmount").count():
        a.fill("#feeAmount", "0")
    a.click(".cancel-req button.danger")
    a.wait_for_selector(".cancel-req .banner-ok, .status-pill.st-cancelled")
    a.goto(f"{BASE}/admin/calendar")
    check("취소 승인: 캘린더 일정이 지워짐", a.locator("text=들어간 일정이 없습니다").count() == 1)
    cust.reload()
    cust.wait_for_selector(".status-card")
    check("취소 승인: 고객 화면은 '취소됨'", cust.locator(".status-pill:text('취소됨')").count() == 1)
    shot(cust, "v2_09_customer_cancelled.png", full=False)

    # ── 6. 거절 (코멘트 필수) → 고객 화면에 코멘트
    cust2 = phone("192.0.2.61").new_page()
    fill_form(cust2, "테스트 박두리")
    submit(cust2)
    link2 = link_of(cust2)
    a.goto(f"{BASE}/admin")
    a.click("table.apps a:text('테스트 박두리')")
    a.wait_for_selector(".approve")
    a.click("text=이 신청 거절하기")
    check("거절: 코멘트가 비면 거절 버튼이 꺼져 있음", a.locator(".reject button.danger").is_disabled())
    a.evaluate("""() => { const t = document.querySelector('#comment'); t.required = false;
      const b = document.querySelector('.reject button.danger'); b.disabled = false; b.click(); }""")
    a.wait_for_selector(".reject .banner-error")
    check("거절: 코멘트 없이 보낸 요청은 서버가 거절", "이유" in (a.locator(".reject .banner-error").text_content() or ""))
    a.fill("#comment", "희망하신 기간에는 배송 차량이 모두 차 있습니다. 기간을 바꿔 다시 신청해 주세요.")
    shot(a, "v2_10_admin_reject_form.png")
    a.click(".reject button.danger")
    a.wait_for_selector(".status-pill.st-rejected")
    cust2.goto(link2)
    cust2.reload()
    cust2.wait_for_selector(".status-card")
    check("거절: 고객 링크 화면에 코멘트", "배송 차량이 모두 차" in (cust2.locator(".reject-note").text_content() or ""))
    shot(cust2, "v2_11_customer_rejected_comment.png", full=False)

    # ── 7. 로그인 없이 대표 화면
    anon = pc("192.0.2.99").new_page()
    anon.goto(f"{BASE}/admin")
    check("로그인 없이 /admin → 로그인 화면", "/admin/login" in anon.url)

    browser.close()

failed = [n for n, ok in results if not ok]
print(f"\n{len(results) - len(failed)}/{len(results)} passed")
sys.exit(1 if failed else 0)
