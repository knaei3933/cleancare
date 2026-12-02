"""feat/term-capup 의 e2e: 렌탈 기간 고르기(필수) → 그 기간의 요금으로 견적 초안, 용량 업은 유료 줄, 예전 신청(기간 없음). 가상 값만 쓴다.

사용:
  # 예전 신청 만들기: 기간 칸이 생기기 전의 빌드(master)를 새 DATA_DIR 로 띄운 뒤
  BASE=... python3 scripts/e2e_term_capup.py seed-legacy <out-dir>     → <out-dir>/legacy-link.txt
  # 본 시험: 같은 DATA_DIR 로 이 브랜치의 빌드를 ESTIMATE_REQUIRED=on(기본)·POSTAL_PROVIDER=fake 로 띄운 뒤
  BASE=... ADMIN_USER=owner ADMIN_PASS=... python3 scripts/e2e_term_capup.py run <out-dir>
실패가 하나라도 있으면 종료 코드 1.
"""
import os
import sys
from datetime import date, timedelta

from playwright.sync_api import sync_playwright

from confirm_step import admin_proposed, customer_confirm

BASE = os.environ.get("BASE", "http://127.0.0.1:3471")
MODE = sys.argv[1] if len(sys.argv) > 1 else "run"
OUT = sys.argv[2] if len(sys.argv) > 2 else "screenshots/term-capup"
os.makedirs(OUT, exist_ok=True)
LEGACY_FILE = os.path.join(OUT, "legacy-link.txt")

start = date.today() + timedelta(days=4)
end = start + timedelta(days=7)
results = []


def check(name, cond, detail=""):
    results.append((name, bool(cond)))
    print(("PASS " if cond else "FAIL ") + name + (f"  ({detail})" if detail and not cond else ""))


def shot(page, name, full=True):
    page.screenshot(path=os.path.join(OUT, name), full_page=full)


def submit(page):
    page.evaluate("document.querySelector('form.form')?.setAttribute('data-old', '1')")
    page.click("form button.primary")
    page.wait_for_selector(".done, form.form:not([data-old])")
    return page.locator(".done").count() > 0


def fill(page, name, term=None, upgrade=True, discount=False, legacy_form=False):
    """신청서. term=None 이면 기간을 고르지 않는다. legacy_form = 기간 칸이 생기기 전(master)의 화면"""
    page.goto(f"{BASE}/apply")
    page.fill("#moveInDate", start.isoformat())
    page.fill("#name", name)
    page.fill("#postalCode", "100-0000")
    page.fill("#addressJa", "東京都架空区見本町7-8-9")
    page.fill("#buildingNameJa", "サンプルコーポ")
    page.fill("#roomNumber", "201")
    page.check("input[name=elevator][value=yes]", force=True)
    page.check("input[name=autoLock][value=unknown]", force=True)
    page.select_option("#realEstatePick", "__direct__")
    page.fill("#kakaoId", "term_demo_user")
    page.select_option("#entryType", "working_holiday")
    page.select_option("#serviceType", "fighting_rental")
    if term and not legacy_form:
        page.check(f"input[name=rentalTerm][value='{term}']", force=True)
    page.check("input[name=bicycle][value=no]", force=True)
    page.check(f"input[name=wantsDiscount][value={'yes' if discount else 'no'}]", force=True)
    page.check(f"input[name=wantsUpgrade][value={'yes' if upgrade else 'no'}]", force=True)
    page.fill("#rangeStart", start.isoformat())
    page.fill("#rangeEnd", end.isoformat())
    page.wait_for_selector(".cal-day")
    page.locator(".cal-day:not([disabled])").nth(2).click()
    page.check("input[name=privacyConsent]", force=True)
    page.check("input[name=calendarConsent]", force=True)


def rows(a):
    labels = a.eval_on_selector_all(".estimate-rows li > input:first-child", "els => els.map(e => e.value)")
    amounts = a.eval_on_selector_all(".estimate-rows li > input.amount", "els => els.map(e => e.value)")
    flags = a.eval_on_selector_all(".estimate-rows li", "els => els.map(e => !!e.querySelector('.check-flag'))")
    return list(zip(labels, amounts, flags))


with sync_playwright() as p:
    browser = p.chromium.launch(executable_path="/usr/bin/google-chrome", headless=True)

    def phone(ip):
        return browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, locale="ko-KR", extra_http_headers={"X-Forwarded-For": ip})

    def pc(ip):
        return browser.new_context(viewport={"width": 1280, "height": 900}, locale="ko-KR", extra_http_headers={"X-Forwarded-For": ip})

    if MODE == "seed-legacy":
        c = phone("192.0.2.210").new_page()
        fill(c, "가상 기간없음손님", upgrade=True, legacy_form=True)
        c.click("form button.primary")
        c.wait_for_selector(".done")
        with open(LEGACY_FILE, "w") as f:
            f.write(c.input_value(".secret input"))
        print("seeded legacy application")
        browser.close()
        sys.exit(0)

    # ── 1. /apply (스마트폰): 기간은 필수, 큰 버튼 두 개, 용량 업은 유료라고 쓰여 있다
    c = phone("192.0.2.41").new_page()
    fill(c, "가상 이년손님", term=None, upgrade=True)
    opts = c.eval_on_selector_all("input[name=rentalTerm]", "els => els.map(e => e.value)")
    check("/apply: 기간 선택지는 1y·2y", opts == ["1y", "2y"], str(opts))
    seg = c.locator(".term-pick label").first.bounding_box()
    check("/apply: 기간 버튼은 손가락 크기 (높이 44px 이상)", seg and seg["height"] >= 44, str(seg))
    up = c.locator("[data-field=wantsUpgrade]").text_content() or ""
    note = c.locator("fieldset:has([data-field=wantsUpgrade]) .note").text_content() or ""
    check("/apply: 용량 업은 '유료' (이벤트라고 쓰지 않음)", "유료" in up and "유료" in note and "이벤트" not in up, up)
    check("/apply: 기간 없이 보내면 막히고 그 칸으로", not submit(c) and c.locator("#rentalTerm-error").count() == 1)
    c.locator("[data-field=rentalTerm]").scroll_into_view_if_needed()
    shot(c, "tc_01_phone_term_error.png", full=False)
    # 고친 뒤(새 폼이 다시 그려졌으므로 다시 채운다)
    fill(c, "가상 이년손님", term="2y", upgrade=True)
    c.locator("[data-field=rentalTerm]").scroll_into_view_if_needed()
    c.evaluate("window.scrollBy(0, -120)")
    shot(c, "tc_02_phone_term_picked.png", full=False)
    shot(c, "tc_03_phone_apply_full.png")
    check("/apply: 2년을 골라 보내기", submit(c))
    link2y = c.input_value(".secret input")

    # 서버 검사: 화면을 고쳐 목록에 없는 값을 보내도 받지 않는다
    s = phone("192.0.2.42").new_page()
    fill(s, "가상 꾸밈손님", term="1y")
    s.evaluate("document.querySelector('input[name=rentalTerm][value=\"1y\"]').value = '10y'")
    check("서버: 목록에 없는 기간(10y)은 받지 않음", not submit(s) and "목록에서" in (s.locator("#rentalTerm-error").text_content() or ""))

    # PC
    w = pc("192.0.2.43").new_page()
    fill(w, "가상 일년손님", term="1y", upgrade=True)
    w.locator("[data-field=rentalTerm]").scroll_into_view_if_needed()
    w.evaluate("window.scrollBy(0, -200)")
    shot(w, "tc_04_pc_term_picked.png", full=False)
    check("/apply (PC): 1년을 골라 보내기", submit(w))
    link1y = w.input_value(".secret input")

    # ── 2. 관리: 고른 기간의 요금으로 견적 초안, 용량 업은 유료 줄
    a = pc("192.0.2.40").new_page()
    a.goto(f"{BASE}/admin/login")
    a.fill("#username", os.environ["ADMIN_USER"])
    a.fill("#password", os.environ["ADMIN_PASS"])
    a.click("button[type=submit]")
    a.wait_for_url(f"{BASE}/admin")

    def open_admin(name):
        a.goto(f"{BASE}/admin")
        a.click(f"table.apps a:text('{name}')")
        a.wait_for_selector(".estimate-panel")

    open_admin("가상 이년손님")
    detail = a.locator(".sheet").first.text_content() or ""
    check("관리 상세: 렌탈 기간 2년", "렌탈기간2년" in detail.replace(" ", ""), detail[:300])
    r = rows(a)
    check("견적(2년): 기본 요금 67,500 · 라벨 2년", r[0][0].startswith("기본 가전렌탈 2년 (비제휴)") and r[0][1] == "67500" and not r[0][2], str(r[:1]))
    ups = [x for x in r if x[0].startswith("용량 업")]
    # 대표 12/02: 2년 = 1년 × 1.5 → 용량 업 2년 = 7,000 × 1.5 = 10,500 (확인 필요 없음)
    check("견적(2년): 용량 업 2줄 (유료), 1년 7,000 × 1.5 = 10,500 (확인 필요 없음)", len(ups) == 2 and all("유료" in x[0] and x[1] == "10500" and not x[2] for x in ups), str(ups))
    check("견적(2년): 패널에 렌탈 기간 2년", "2년" in (a.locator(".estimate-term").text_content() or ""))
    shot(a, "tc_05_admin_estimate_2y.png")

    open_admin("가상 일년손님")
    r = rows(a)
    ups = [x for x in r if x[0].startswith("용량 업")]
    check("견적(1년): 기본 45,000, 용량 업 7,000 × 2 (확인 필요 없음)", r[0][1] == "45000" and [x[1] for x in ups] == ["7000", "7000"] and not any(x[2] for x in ups), str(r))
    sums = a.locator(".estimate-sum").text_content() or ""
    check("견적(1년): 합계 59,000 + 5,900 = 64,900", "59,000엔" in sums and "64,900엔" in sums, sums)
    shot(a, "tc_06_admin_estimate_1y.png")
    # 보내고 → 고객 동의 → 승인 → 캘린더에 기간
    a.click(".estimate-form button.primary")
    a.wait_for_selector(".estimate-panel .banner-ok")
    m1 = phone("192.0.2.44").new_page()
    m1.goto(link1y)
    m1.wait_for_selector("section.estimate-card:has(#estimate-card-title)")
    check("/my: 렌탈 기간 1년이 보임", "렌탈 기간 1년" in (m1.locator(".status-card").text_content() or ""))
    card = m1.locator("section.estimate-card:has(#estimate-card-title)").text_content() or ""
    check("/my: 견적에 용량 업 (유료) 줄과 금액", "용량 업 (유료)" in card and "7,000엔" in card)
    shot(m1, "tc_07_my_estimate_1y.png")
    m1.click("text=이 견적에 동의합니다")
    m1.wait_for_selector(".estimate-agreed")
    open_admin("가상 일년손님")
    a.locator(".approve .cand-pick button").first.click()
    a.click(".approve button.primary")
    admin_proposed(a)
    customer_confirm(m1, link1y)
    a.goto(f"{BASE}/admin/calendar")
    cal = a.locator("main").text_content() or ""
    check("캘린더: 설명에 '렌탈 기간: 1년'", "렌탈 기간: 1년" in cal, cal[:200])

    # ── 3. 가격 설정: 1년만 넣는다 (대표 12/02: 2년은 1년 × 1.5 로 계산, 2년의 칸은 없다)
    a.goto(f"{BASE}/admin/prices")
    check("가격: 2년의 칸이 없고 1년 제휴＋후기는 38,000", a.locator("[id^='price-term.2y.']").count() == 0 and a.input_value("#price-term\\.1y\\.base\\.affiliate_review") == "38000")
    check("가격: 「1년 값 × 1.5」 의 안내가 보인다", "1년 값 × 1.5" in (a.locator("main").text_content() or ""))
    a.fill("#price-term\\.1y\\.upgradeWasher", "8,000")
    a.fill("#price-term\\.1y\\.upgradeFridge", "8000")
    a.click(".price-form button.primary")
    a.wait_for_selector(".price-form .banner-ok")
    shot(a, "tc_08_admin_prices.png")
    a.fill("#price-term\\.1y\\.upgradeWasher", "칠천")
    a.click(".price-form button.primary")
    a.wait_for_selector(".price-form .banner-error")
    check("가격: 숫자가 아니면 저장 안 됨", "정수" in (a.locator(".price-form .banner-error").text_content() or ""))
    c3 = phone("192.0.2.45").new_page()
    fill(c3, "가상 새가격손님", term="2y", upgrade=True)
    submit(c3)
    open_admin("가상 새가격손님")
    ups = [x for x in rows(a) if x[0].startswith("용량 업")]
    check("가격: 1년 용량 업 8,000 → 새 2년 초안에 12,000 (× 1.5, 확인 필요 없음)", [x[1] for x in ups] == ["12000", "12000"] and not any(x[2] for x in ups), str(ups))

    # /my: 2년 고객
    m2 = phone("192.0.2.46").new_page()
    m2.goto(link2y)
    m2.wait_for_selector(".status-card")
    check("/my: 렌탈 기간 2년이 보임", "렌탈 기간 2년" in (m2.locator(".status-card").text_content() or ""))
    m2.click("button:has-text('신청 내용 바꾸기')")
    m2.wait_for_selector("input[name=rentalTerm]")
    check("/my 고치기: 2년이 골라져 있음", m2.locator("input[name=rentalTerm][value='2y']").is_checked())

    # ── 4. 예전 신청 (기간 칸이 생기기 전의 빌드로 만든 것)
    if os.path.exists(LEGACY_FILE):
        # seed 때의 주소(다른 포트)는 버리고 이 서버의 /my 로
        legacy_link = BASE + "/my" + open(LEGACY_FILE).read().strip().split("/my", 1)[1]
        open_admin("가상 기간없음손님")
        detail = a.locator(".sheet").first.text_content() or ""
        check("예전 신청 관리: 렌탈 기간 '기록 없음 (예전 신청)'", "기록 없음 (예전 신청)" in detail, detail[:300])
        r = rows(a)
        check("예전 신청 견적: 1년 요금 + '예전 신청' + 확인 필요", r[0][1] == "45000" and "예전 신청" in r[0][0] and r[0][2], str(r[:1]))
        ups = [x for x in r if x[0].startswith("용량 업")]
        check("예전 신청 견적: 용량 업 줄도 확인 필요", len(ups) == 2 and all(x[2] for x in ups), str(ups))
        shot(a, "tc_09_admin_estimate_legacy.png")
        m = phone("192.0.2.47").new_page()
        m.goto(legacy_link)
        m.wait_for_selector(".status-card")
        check("예전 신청 /my: 기간이 없다고 안내", "렌탈 기간이 아직 없습니다" in (m.locator(".status-card").text_content() or ""))
        m.click("button:has-text('신청 내용 바꾸기')")
        m.wait_for_selector("input[name=rentalTerm]")
        check("예전 신청 /my: 아무 기간도 골라져 있지 않음", not any(m.locator("input[name=rentalTerm]").nth(i).is_checked() for i in range(2)))
        m.fill("#roomNumber", "202")
        m.check("input[name=privacyConsent]", force=True)
        m.check("input[name=calendarConsent]", force=True)
        m.locator("[data-field=rentalTerm]").scroll_into_view_if_needed()
        shot(m, "tc_10_my_legacy_edit.png", full=False)
        m.click("form button.primary")
        m.wait_for_selector(".banner-ok, .banner-error, .error-summary, #rentalTerm-error")
        check("예전 신청 /my: 기간을 고르지 않아도 저장", m.locator(".banner-ok").count() == 1 and m.locator("#rentalTerm-error").count() == 0)
        m.click("button:has-text('신청 내용 바꾸기')")
        m.wait_for_selector("input[name=rentalTerm]")
        m.check("input[name=rentalTerm][value='2y']", force=True)
        m.check("input[name=privacyConsent]", force=True)
        m.check("input[name=calendarConsent]", force=True)
        m.click("form button.primary")
        try:
            m.wait_for_function("() => (document.querySelector('.status-card')?.textContent || '').includes('렌탈 기간 2년')", timeout=10000)
            saw = True
        except Exception:
            saw = False
        check("예전 신청 /my: 2년을 고르면 저장되고 보임", saw, (m.locator(".status-card").text_content() or "")[:200])
        open_admin("가상 기간없음손님")
        r = rows(a)
        check("예전 신청: 고른 뒤 초안은 2년 요금 (확인 필요 없음)", r[0][1] == "67500" and not r[0][2], str(r[:1]))
    else:
        print("SKIP 예전 신청 (seed-legacy 를 먼저 돌리지 않음)")

    browser.close()

failed = [n for n, ok in results if not ok]
print(f"\n{len(results) - len(failed)}/{len(results)} passed")
sys.exit(1 if failed else 0)
