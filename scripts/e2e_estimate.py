"""견적 e2e: 대표가 견적 → 고객이 /my 에서 확인·문의·동의 → 대표가 승인 → 캘린더. 견적을 고치면 동의를 다시. 가상 값만 쓴다.

사용: 서버를 새 DATA_DIR · ESTIMATE_REQUIRED=on(기본) · POSTAL_PROVIDER=fake 로 띄운 뒤
  BASE=... ADMIN_USER=owner ADMIN_PASS=... python3 scripts/e2e_estimate.py <out-dir>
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
OUT = sys.argv[1] if len(sys.argv) > 1 else "screenshots/estimate"
os.makedirs(OUT, exist_ok=True)

start = date.today() + timedelta(days=4)
end = start + timedelta(days=7)
results = []


def check(name, cond, detail=""):
    results.append((name, bool(cond)))
    print(("PASS " if cond else "FAIL ") + name + (f"  ({detail})" if detail and not cond else ""))


def shot(page, name, full=True):
    page.screenshot(path=os.path.join(OUT, name), full_page=full)


def apply(page, name, upgrade=True, bicycle=True):
    page.goto(f"{BASE}/apply")
    page.fill("#moveInDate", start.isoformat())
    page.fill("#name", name)
    page.fill("#postalCode", "100-0000")
    page.fill("#addressJa", "東京都架空区見本町1-2-3")
    page.fill("#buildingNameJa", "サンプルハイツ")
    page.fill("#roomNumber", "402")
    page.check("input[name=elevator][value=yes]", force=True)
    page.check("input[name=autoLock][value=no]", force=True)
    page.select_option("#realEstatePick", "__direct__")
    page.fill("#kakaoId", "estimate_demo")
    page.select_option("#entryType", "working_holiday")
    page.select_option("#serviceType", "fighting_rental")
    page.check(f"input[name=bicycle][value={'yes' if bicycle else 'no'}]", force=True)
    page.check("input[name=wantsDiscount][value=no]", force=True)
    page.check(f"input[name=wantsUpgrade][value={'yes' if upgrade else 'no'}]", force=True)
    page.check("input[name=rentalTerm][value='1y']", force=True)
    page.fill("#rangeStart", start.isoformat())
    page.fill("#rangeEnd", end.isoformat())
    page.wait_for_selector(".cal-day")
    page.locator(".cal-day:not([disabled])").nth(2).click()
    page.check("input[name=privacyConsent]", force=True)
    page.check("input[name=calendarConsent]", force=True)
    page.click("form button.primary")
    page.wait_for_selector(".done")
    return page.input_value(".secret input")


def open_admin(a, name):
    a.goto(f"{BASE}/admin")
    a.click(f"table.apps a:text('{name}')")
    a.wait_for_selector(".estimate-panel")


def clear_checks(a):
    while a.locator(".estimate-rows .check-flag input").count():
        a.locator(".estimate-rows .check-flag input").first.click()


def row_index(a, text):
    labels = a.eval_on_selector_all(".estimate-rows li > input:first-child", "els => els.map(e => e.value)")
    return next(i for i, v in enumerate(labels) if text in v)


with sync_playwright() as p:
    browser = p.chromium.launch(executable_path="/usr/bin/google-chrome", headless=True)

    def phone(ip):
        return browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, locale="ko-KR", extra_http_headers={"X-Forwarded-For": ip})

    def pc(ip):
        return browser.new_context(viewport={"width": 1280, "height": 900}, locale="ko-KR", extra_http_headers={"X-Forwarded-For": ip})

    c = phone("192.0.2.31").new_page()
    link = apply(c, "가상 견적손님")

    a = pc("192.0.2.30").new_page()
    a.goto(f"{BASE}/admin/login")
    a.fill("#username", USER)
    a.fill("#password", PASS)
    a.click("button[type=submit]")
    a.wait_for_url(f"{BASE}/admin")
    lst = a.locator("table.apps").text_content() or ""
    check("목록: 새 신청은 '견적 작성 대기'", "견적 작성 대기" in lst)

    # ── 1. 대표: 가격표로 채운 초안 → 확인 필요 줄 → 고쳐 보내기
    open_admin(a, "가상 견적손님")
    check("승인: 견적 전에는 승인 버튼이 꺼져 있고 이유가 보임", a.locator(".approve button.primary").is_disabled() and "견적을 먼저" in (a.locator(".estimate-block").text_content() or ""))
    labels = a.eval_on_selector_all(".estimate-rows li > input:first-child", "els => els.map(e => e.value)")
    amounts = a.eval_on_selector_all(".estimate-rows li > input.amount", "els => els.map(e => e.value)")
    # fix/faq-prices: 기본 요금 아래에 고른 기본 가전의 0엔 줄. 그 줄을 보고 나머지는 전과 같이 본다
    check("초안: 고른 기본 가전의 0엔 줄 (기본 요금에 포함)", labels[1].startswith("기본 가전 (기본 요금에 포함):") and amounts[1] == "0", f"{labels[:2]} {amounts[:2]}")
    labels = labels[:1] + labels[2:]
    amounts = amounts[:1] + amounts[2:]
    check("초안: 기본 요금(비제휴 45,000)·용량 업 2줄·자전거", labels[0].startswith("기본 가전렌탈 1년 (비제휴)") and amounts[:4] == ["45000", "7000", "7000", "10000"], f"{labels} {amounts}")
    # 용량 업은 유료 (1년 7,000엔, 확인 필요 없음). 확인 필요는 크기마다 다른 자전거 1줄
    check("초안: 용량 업 줄은 유료 금액, 확인 필요 아님", all("유료" in l for l in labels[1:3]) and a.locator(".estimate-rows li").nth(2).locator(".check-flag").count() == 0, f"{labels}")
    check("초안: 확인 필요가 남으면 보낼 수 없음", a.locator(".estimate-rows .check-flag").count() == 1 and a.locator(".estimate-form button.primary").is_disabled())
    shot(a, "est_01_admin_draft.png")
    clear_checks(a)
    a.locator(".estimate-rows li > input.amount").nth(row_index(a, "자전거")).fill("15000")
    a.click("text=줄 더하기")
    a.locator(".estimate-rows li > input:first-child").last.fill("커튼 1년")
    a.locator(".estimate-rows li > input.amount").last.fill("5000")
    a.locator(".estimate-rows li > input.amount").first.fill("-1")
    check("금액이 0 미만이면 보낼 수 없음", a.locator(".estimate-form button.primary").is_disabled())
    a.locator(".estimate-rows li > input.amount").first.fill("45000")
    sums = a.locator(".estimate-sum").text_content() or ""
    check("합계 자동: 79,000 + 7,900 = 86,900", "79,000엔" in sums and "7,900엔" in sums and "86,900엔" in sums, sums)
    a.click(".estimate-form button.primary")
    a.wait_for_selector(".estimate-panel .banner-ok")
    check("견적 v1 보냄 → 고객 확인 대기", "v1 을 보냄" in (a.locator(".estimate-stage").text_content() or "") and "견적 확인 대기" in (a.locator(".detail-head").text_content() or ""))
    check("승인: 동의 전에는 여전히 꺼져 있음", a.locator(".approve button.primary").is_disabled())
    shot(a, "est_02_admin_sent.png")

    # ── 2. 고객 /my: 견적 확인 → 문의 → 동의
    c.goto(link)
    c.wait_for_selector("section.estimate-card:has(#estimate-card-title)")
    card = c.locator("section.estimate-card:has(#estimate-card-title)").text_content() or ""
    check("/my: 상태 '견적 확인 대기'", "견적 확인 대기" in (c.locator(".status-card").text_content() or ""))
    check("/my: 줄·소계·세금·합계", "커튼 1년" in card and "86,900엔" in card and "7,900엔" in card)
    check("/my: 대표의 '확인 필요' 표시는 보이지 않음", "확인 필요" not in card)
    shot(c, "est_03_my_estimate.png")
    c.fill("#estimate-question", "자전거를 26인치로 바꿀 수 있나요? (가상 문의)")
    c.click(".estimate-ask button")
    c.wait_for_selector(".estimate-sent")
    check("/my: 문의를 보내면 '보낸 문의'에", "26인치" in (c.locator(".estimate-sent").text_content() or ""))
    c.click("text=이 견적에 동의합니다")
    c.wait_for_selector(".estimate-agreed")
    check("/my: 동의 → 동의 시각·버튼 사라짐", c.locator("text=이 견적에 동의합니다").count() == 0 and "동의하셨습니다" in (c.locator(".estimate-agreed").text_content() or ""))
    shot(c, "est_04_my_agreed.png")

    # ── 3. 대표: 동의 확인 → 승인 → 캘린더에 합계
    open_admin(a, "가상 견적손님")
    check("관리: 동의함 + 고객의 문의가 보임", "동의함" in (a.locator(".estimate-stage").text_content() or "") and "26인치" in (a.locator(".estimate-inquiries").text_content() or ""))
    check("관리: 기록에 견적 보냄·문의·동의", all(x in (a.locator("main").text_content() or "") for x in ["대표가 견적을 보냄", "고객이 견적에 문의", "고객이 견적에 동의"]))
    shot(a, "est_05_admin_agreed.png")
    a.locator(".approve .cand-pick button").first.click()
    a.click(".approve button.primary")
    admin_proposed(a)
    customer_confirm(c, link)
    a.goto(f"{BASE}/admin/calendar")
    cal = a.locator("main").text_content() or ""
    # feat/confirm-flow: 드라이버용으로 이름·카카오톡 ID 가 들어간다 (② 캘린더 동의 v2)
    check("캘린더: 설명에 견적 합계 · 드라이버용 이름", "견적 합계: 86,900엔" in cal and "가상 견적손님" in cal, cal[:200])
    c.reload()
    c.wait_for_selector(".status-card")
    check("/my: 배송일 확정", "배송일 확정" in (c.locator(".status-card").text_content() or ""))

    # ── 4. 견적을 고치면 동의를 다시 받는다
    c2 = phone("192.0.2.32").new_page()
    link2 = apply(c2, "가상 고침손님", upgrade=False, bicycle=False)
    open_admin(a, "가상 고침손님")
    a.click(".estimate-form button.primary")
    a.wait_for_selector(".estimate-panel .banner-ok")
    c2.goto(link2)
    c2.wait_for_selector("section.estimate-card:has(#estimate-card-title)")
    c2.click("text=이 견적에 동의합니다")
    c2.wait_for_selector(".estimate-agreed")
    open_admin(a, "가상 고침손님")
    a.click("text=견적 고치기")
    a.click("text=줄 더하기")
    a.locator(".estimate-rows li > input:first-child").last.fill("실내건조대 1년")
    a.locator(".estimate-rows li > input.amount").last.fill("3000")
    a.click(".estimate-form button.primary")
    a.wait_for_selector(".estimate-panel .banner-ok")
    check("고침: v2 → 고객 동의 다시 (승인 꺼짐)", "v2 을 보냄" in (a.locator(".estimate-stage").text_content() or "") and a.locator(".approve button.primary").is_disabled())
    c2.reload()
    c2.wait_for_selector("section.estimate-card:has(#estimate-card-title)")
    check("/my: v2 와 다시 동의 버튼", "v2" in (c2.locator("#estimate-card-title").text_content() or "") and c2.locator("text=이 견적에 동의합니다").count() == 1 and "52,800엔" in (c2.locator("section.estimate-card:has(#estimate-card-title)").text_content() or ""))
    shot(c2, "est_06_my_revised.png")

    # ── 5. 고객이 신청을 바꾸면 견적은 다시 (동의할 수 없음)
    c2.click("button:has-text('신청 내용 바꾸기')")
    c2.wait_for_selector("#roomNumber")
    c2.fill("#roomNumber", "777")
    c2.check("input[name=privacyConsent]", force=True)
    c2.check("input[name=calendarConsent]", force=True)
    c2.click("button.primary >> text=바꾼 내용 저장")
    c2.wait_for_selector(".banner-ok")
    c2.wait_for_selector("section.estimate-card:has(#estimate-card-title)")
    # 저장 직후에는 앞의 견적 카드가 남아 있을 수 있다 — 다시 그려질 때까지 기다린다 (없으면 아래 check 가 FAIL)
    try:
        c2.wait_for_selector("section.estimate-card:has(#estimate-card-title) .banner-warn", timeout=10000)
    except Exception:
        pass
    check("/my: 바꾸면 '대표가 견적을 다시 확인' + 동의 버튼 없음", "다시 확인" in (c2.locator("section.estimate-card:has(#estimate-card-title)").text_content() or "") and c2.locator("text=이 견적에 동의합니다").count() == 0)
    open_admin(a, "가상 고침손님")
    check("관리: '견적 다시 작성' 표시", "견적 다시 작성" in (a.locator(".detail-head").text_content() or ""))

    # ── 6. 가격 설정
    a.goto(f"{BASE}/admin/prices")
    a.fill("#price-term\\.1y\\.base\\.non_affiliate", "46000")
    a.click(".price-form button.primary")
    a.wait_for_selector(".price-form .banner-ok")
    shot(a, "est_07_admin_prices.png")
    a.fill("#price-taxRatePercent", "abc")
    a.click(".price-form button.primary")
    a.wait_for_selector(".price-form .banner-error")
    check("가격: 숫자가 아니면 저장 안 됨", "정수" in (a.locator(".price-form .banner-error").text_content() or ""))
    c3 = phone("192.0.2.33").new_page()
    apply(c3, "가상 새가격손님", upgrade=False, bicycle=False)
    open_admin(a, "가상 새가격손님")
    check("가격: 고친 기본 요금이 새 초안에", a.locator(".estimate-rows li > input.amount").first.input_value() == "46000")

    # 관리 목록
    a.goto(f"{BASE}/admin")
    shot(a, "est_08_admin_list.png")
    browser.close()

failed = [n for n, ok in results if not ok]
print(f"\n{len(results) - len(failed)}/{len(results)} passed")
sys.exit(1 if failed else 0)
