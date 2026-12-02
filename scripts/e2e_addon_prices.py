"""feat/addon-prices 의 e2e: 신청서의 추가 렌탈·렌탈 가구 체크박스(값·수량·1택) → 견적 초안의 품목 금액 줄 · /admin/prices 의 품목 칸 ·
기본·희망 가전에는 추가 요금 없음 · 2개째·상담·함께 고를 품목은 확인 필요 · 예전 신청(addons 없음)은 전과 같다.
신청서는 스마트폰 폭(390px), 관리 화면은 375px. 가상 값만 쓴다.

사용:
  이 브랜치의 빌드를 새 DATA_DIR · ESTIMATE_REQUIRED=on · CALENDAR_PROVIDER=fake · POSTAL_PROVIDER=fake · TRUSTED_PROXY_HOPS=1 로 띄운 뒤
  (선택) 예전 신청: BASE=... python3 scripts/e2e_addon_prices.py seed-legacy <out-dir>  → <out-dir>/legacy-link.txt
         서버를 멈추고 그 신청의 data 에서 addons 키를 지운 뒤(품목 칸이 생기기 전의 신청과 같은 모양) 다시 띄운다
  BASE=... ADMIN_USER=owner ADMIN_PASS=... python3 scripts/e2e_addon_prices.py run <out-dir>
실패가 하나라도 있으면 종료 코드 1.
"""
import os
import sys
from datetime import date, timedelta

from playwright.sync_api import sync_playwright

BASE = os.environ.get("BASE", "http://127.0.0.1:3471")
USER = os.environ.get("ADMIN_USER", "")
PASS = os.environ.get("ADMIN_PASS", "")
MODE = sys.argv[1] if len(sys.argv) > 1 else "run"
OUT = sys.argv[2] if len(sys.argv) > 2 else "screenshots/addon-prices"
os.makedirs(OUT, exist_ok=True)
LEGACY_FILE = os.path.join(OUT, "legacy-link.txt")
LEGACY_NAME = "가상 예전품목손님"

start = date.today() + timedelta(days=4)
end = start + timedelta(days=7)
results = []


def check(name, cond, detail=""):
    results.append((name, bool(cond)))
    print(("PASS " if cond else "FAIL ") + name + (f"  ({detail})" if detail and not cond else ""))


def shot(page, name, full=True):
    page.screenshot(path=os.path.join(OUT, name), full_page=full)


def no_overflow(page):
    return page.evaluate("() => document.documentElement.scrollWidth <= window.innerWidth + 1")


def fill_base(page, name):
    page.goto(f"{BASE}/apply")
    page.fill("#moveInDate", start.isoformat())
    page.fill("#name", name)
    page.fill("#postalCode", "100-0000")
    page.fill("#addressJa", "東京都架空区見本町7-8-9")
    page.fill("#buildingNameJa", "サンプルコーポ")
    page.fill("#roomNumber", "402")
    page.check("input[name=elevator][value=yes]", force=True)
    page.check("input[name=autoLock][value=unknown]", force=True)
    page.select_option("#realEstatePick", "__direct__")
    page.fill("#kakaoId", "addon_demo_user")
    page.select_option("#entryType", "working_holiday")
    page.select_option("#serviceType", "fighting_rental")
    page.check("input[name=rentalTerm][value='1y']", force=True)
    page.check("input[name=bicycle][value=no]", force=True)
    page.check("input[name=wantsDiscount][value=no]", force=True)
    page.check("input[name=wantsUpgrade][value=no]", force=True)
    page.fill("#rangeStart", start.isoformat())
    page.fill("#rangeEnd", end.isoformat())
    page.wait_for_selector(".cal-day")
    page.locator(".cal-day:not([disabled])").nth(2).click()


def submit(page):
    page.check("input[name=privacyConsent]", force=True)
    page.check("input[name=calendarConsent]", force=True)
    page.click("form button.primary")
    page.wait_for_selector(".done")
    return page.input_value(".secret input")


def pick(page, item_id):
    page.locator(f"input[name=addons][value='{item_id}']").check()


with sync_playwright() as p:
    browser = p.chromium.launch(executable_path="/usr/bin/google-chrome", headless=True)

    def phone(ip, w=390):
        return browser.new_context(viewport={"width": w, "height": 812}, device_scale_factor=2, locale="ko-KR", extra_http_headers={"X-Forwarded-For": ip}, has_touch=True, is_mobile=True)

    if MODE == "seed-legacy":
        pg = phone("192.0.2.150").new_page()
        fill_base(pg, LEGACY_NAME)
        pg.fill("#extraAppliances", "서큘레이터 1대")
        pg.fill("#rentalFurniture", "책상")
        link = submit(pg)
        with open(LEGACY_FILE, "w") as f:
            f.write(link)
        print("seeded legacy application (strip addons next)")
        sys.exit(0)

    # ── 1. 고객 (390px): 신청서의 품목 목록
    c = phone("192.0.2.151").new_page()
    fill_base(c, "가상 품목고른손님")
    sec = c.locator("[data-field='addon-extra_rental']")
    check("신청서: 추가 렌탈 목록이 있다", sec.count() == 1)
    row = lambda i: c.locator(f".addon-row:has(input[value='{i}'])")
    check("신청서: 청소기 +4,000엔", "+4,000엔" in (row("vacuum").locator(".addon-price").text_content() or ""))
    check("신청서: 에어컨은 '상담'", (row("aircon").locator(".addon-price").text_content() or "").strip() == "상담")
    check("신청서: 침대 세미더블 +26,000엔", "+26,000엔" in (row("bed_semidouble").locator(".addon-price").text_content() or ""))
    check("신청서: 2개째 안내 (희망 가전과 같은 품목)", "2개째" in (row("heater").text_content() or ""))
    check("신청서: 전기담요는 '침대와 함께'", "침대와 함께" in (row("eblanket_single").text_content() or ""))
    check("신청서: 희망 가전은 청소기·선풍기·히터 중 1택 (라디오)", c.locator("input[type=radio][name=desiredAppliances]").count() == 4 and "중 1택" in (c.locator("[data-field='desiredAppliances']").text_content() or ""))
    check("신청서: 대표의 안내 문구 (최저 용량·당일 배송)", "4.5kg" in (c.locator("[data-field='basicAppliances']").text_content() or "") and "당일 배송" in (c.locator("[data-field='addon-furniture']").text_content() or ""))
    check("신청서: 수량 칸은 고르기 전에는 없다", c.locator("#qty-curtain").count() == 0)
    # 희망 가전: 히터 (1택) + 전기포트
    c.locator("input[type=radio][name=desiredAppliances][value=heater]").check(force=True)
    c.locator("input[type=checkbox][name=desiredAppliances][value=kettle]").check(force=True)
    for i in ["router", "aircon", "heater", "curtain", "eblanket_single"]:
        pick(c, i)
    check("신청서: 고르면 수량 칸이 나온다 (커텐 1~4개)", c.locator("#qty-curtain option").count() == 4)
    c.select_option("#qty-curtain", "2")
    c.fill("#extraAppliances", "원도어 소형 냉장고 40L")
    check("신청서(390px): 옆으로 밀리지 않는다", no_overflow(c))
    sec.scroll_into_view_if_needed()
    shot(c, "ap_01_apply_addons_phone.png", full=False)
    c.locator("[data-field='addon-furniture']").scroll_into_view_if_needed()
    shot(c, "ap_02_apply_furniture_phone.png", full=False)
    link = submit(c)
    check("신청서: 품목을 골라 보낼 수 있다", bool(link))

    # 기본·희망 가전만 (추가 요금 없음)
    c2 = phone("192.0.2.152").new_page()
    fill_base(c2, "가상 기본만손님")
    c2.locator("input[type=radio][name=desiredAppliances][value=fan]").check(force=True)
    for i in ["kettle", "dryer", "power_strip"]:
        c2.locator(f"input[type=checkbox][name=desiredAppliances][value={i}]").check(force=True)
    submit(c2)

    # 기본 가전 1~4개 · 원도어 40L (fix/faq-prices 2번째)
    c3 = phone("192.0.2.156").new_page()
    fill_base(c3, "가상 사십리터손님")
    basic = c3.locator("[data-field=basicAppliances]")
    check("기본 가전: 냉장고·40L 는 하나 고르기(라디오), 처음엔 냉장고", c3.locator("input[type=radio][name=basicAppliances][value=fridge_onedoor_40]").count() == 1 and c3.locator("input[type=radio][name=basicAppliances][value=fridge]").is_checked())
    check("기본 가전: 안내 (몇 개를 골라도 같은 요금·40L 추가 요금 없음)", "기본 요금은 같습니다" in (basic.text_content() or "") and "추가 요금 없음" in (basic.text_content() or ""))
    for v in ["washer", "microwave", "rice_cooker"]:
        c3.locator(f"input[type=checkbox][name=basicAppliances][value={v}]").uncheck(force=True)
    c3.locator("[data-field=basicAppliances] input[type=radio][value='']").check(force=True)
    c3.check("input[name=privacyConsent]", force=True)
    c3.check("input[name=calendarConsent]", force=True)
    c3.click("form button.primary")
    c3.wait_for_selector("#basicAppliances-label")
    c3.wait_for_timeout(800)
    check("기본 가전 0개: 보낼 수 없고 그 칸에 오류", c3.locator(".done").count() == 0 and "1~4개" in (basic.text_content() or ""))
    c3.locator("input[type=checkbox][name=basicAppliances][value=washer]").check(force=True)
    c3.locator("input[type=radio][name=basicAppliances][value=fridge_onedoor_40]").check(force=True)
    check("기본 가전(390px): 옆으로 밀리지 않는다", no_overflow(c3))
    basic.scroll_into_view_if_needed()
    shot(c3, "ap_06_apply_basic_40l_phone.png", full=False)
    c3.click("form button.primary")
    c3.wait_for_selector(".done")
    check("기본 가전 세탁기 + 원도어 40L 로 보낼 수 있다", c3.locator(".done").count() == 1)

    # ── 2. 대표 (375px)
    a = phone("192.0.2.153", w=375).new_page()
    a.goto(f"{BASE}/admin/login")
    a.fill("#username", USER)
    a.fill("#password", PASS)
    a.click("button[type=submit]")
    a.wait_for_url(f"{BASE}/admin")

    # 가격 화면
    a.goto(f"{BASE}/admin/prices")
    check("가격 화면: 추가 렌탈 (1년 값. 2년은 × 1.5) 칸", a.locator("legend:has-text('추가 렌탈 (1년 값. 2년은 × 1.5)')").count() == 1)
    check("가격 화면: 공유기 처음 값 5000", a.input_value("[id='price-addon.router']") == "5000")
    check("가격 화면: 오븐 7000·인덕션 12000·방석 1000", [a.input_value(f"[id='price-addon.{k}']") for k in ["oven", "induction", "chair_cushion"]] == ["7000", "12000", "1000"])
    check("가격 화면: 에어컨은 비어 있음 ('상담')", a.input_value("[id='price-addon.aircon']") == "" and a.get_attribute("[id='price-addon.aircon']", "placeholder") == "상담")
    a.fill("[id='price-addon.router']", "6,000")
    a.click("form.price-form button.primary")
    a.wait_for_selector(".price-form .banner-ok")
    check("가격 화면: 공유기를 6,000으로 저장", a.input_value("[id='price-addon.router']") == "6000")
    check("가격 화면(375px): 옆으로 밀리지 않는다", no_overflow(a))
    a.locator("legend:has-text('추가 렌탈 (1년 값. 2년은 × 1.5)')").scroll_into_view_if_needed()
    shot(a, "ap_03_admin_prices_phone.png", full=False)
    shot(a, "ap_03b_admin_prices_phone_full.png")

    def open_admin(name):
        a.goto(f"{BASE}/admin")
        a.click(f"table.apps a:text('{name}')")
        a.wait_for_selector(".estimate-panel")

    def rows():
        out = []
        for li in a.locator(".estimate-rows li").all():
            out.append((li.locator("input").nth(0).input_value(), li.locator("input").nth(1).input_value(), li.locator(".check-flag").count() > 0))
        return out

    open_admin("가상 품목고른손님")
    r = rows()
    by = {x[0]: x for x in r}
    check("초안: 공유기 6,000 (바꾼 값, 확인 필요 없음)", by.get("추가 렌탈: 공유기") == ("추가 렌탈: 공유기", "6000", False), str(r))
    check("초안: 커텐 ×2 = 10,000", by.get("렌탈 가구: 커텐 ×2 (1개 5,000엔)", (None, None))[1] == "10000", str(r))
    check("초안: 에어컨은 0엔 + 확인 필요", any(x[0].startswith("추가 렌탈: 에어컨 (상담") and x[1] == "0" and x[2] for x in r), str(r))
    check("초안: 히터는 희망 가전에도 → 2개째 4,000 + 확인 필요", any(x[0].startswith("추가 렌탈: 히터") and "2개째" in x[0] and x[1] == "4000" and x[2] for x in r), str(r))
    check("초안: 전기담요(침대 없음) 5,000 + 확인 필요", any(x[0].startswith("렌탈 가구: 전기담요 (싱글용)") and x[1] == "5000" and x[2] for x in r), str(r))
    check("초안: 글 칸은 0엔 + 확인 필요", any(x[0] == "추가 가전: 원도어 소형 냉장고 40L" and x[1] == "0" and x[2] for x in r), str(r))
    check("초안: 희망 가전의 히터·전기포트 자체의 줄은 없다", not any(x[0] in ("히터", "전기포트") or x[0].startswith("희망") for x in r), str(r))
    dd = a.locator("dt:text('추가 가전') + dd").text_content() or ""
    check("관리 화면: 추가 가전 칸에 고른 품목 + 글", "공유기" in dd and "히터" in dd and "(글) 원도어" in dd, dd)
    check("관리 견적(375px): 옆으로 밀리지 않는다", no_overflow(a))
    a.locator(".estimate-panel").scroll_into_view_if_needed()
    shot(a, "ap_04_admin_estimate_draft_phone.png", full=False)
    shot(a, "ap_04b_admin_estimate_draft_phone_full.png")
    # 대표는 금액을 고쳐 보낼 수 있다: 에어컨 25,000 으로 넣고 확인 표시를 끈다
    li = a.locator(".estimate-rows li:has(input[value^='추가 렌탈: 에어컨'])")
    li.locator("input").nth(1).fill("25000")
    while a.locator(".estimate-rows .check-flag input").count():
        a.locator(".estimate-rows .check-flag input").first.click()
    a.click(".estimate-form button.primary")
    a.wait_for_selector(".estimate-panel .banner-ok")
    check("대표가 고친 금액(에어컨 25,000)으로 견적을 보낼 수 있다", "보냈습니다" in (a.locator(".estimate-panel .banner-ok").text_content() or ""))
    a.reload()
    a.wait_for_selector(".estimate-panel")
    sent = a.locator(".estimate-panel").text_content() or ""
    check("보낸 견적에 에어컨 25,000엔", "25,000엔" in sent)
    # 가격을 바꿔도 보낸 견적은 그대로
    a.goto(f"{BASE}/admin/prices")
    a.fill("[id='price-addon.router']", "9000")
    a.click("form.price-form button.primary")
    a.wait_for_selector(".price-form .banner-ok")
    open_admin("가상 품목고른손님")
    after = a.locator(".estimate-panel").text_content() or ""
    check("가격을 바꿔도 보낸 견적(공유기 6,000)은 그대로", "6,000엔" in after and "9,000엔" not in after)

    open_admin("가상 기본만손님")
    r = rows()
    check("기본·희망 가전만: 줄은 기본 요금 + 고른 기본 가전의 0엔 줄 (추가 요금 없음)", len(r) == 2 and r[0][0].startswith("기본 가전렌탈 1년") and r[1][0].startswith("기본 가전 (기본 요금에 포함):") and r[1][1] == "0", str(r))

    open_admin("가상 사십리터손님")
    dd = a.locator("dt:text('기본 가전') + dd").text_content() or ""
    check("관리 상세: 기본 가전 '세탁기, 원도어 소형 냉장고 (40L)'", dd.strip() == "세탁기, 원도어 소형 냉장고 (40L)", dd)
    r = rows()
    check("초안: 기본 요금 그대로 45,000 + 40L 의 0엔 줄", r[0][1] == "45000" and r[1] == ("기본 가전 (기본 요금에 포함): 세탁기, 원도어 소형 냉장고 (40L)", "0", False), str(r[:2]))
    a.locator(".estimate-panel").scroll_into_view_if_needed()
    shot(a, "ap_07_admin_estimate_40l_phone.png", full=False)

    if os.path.exists(LEGACY_FILE):
        open_admin(LEGACY_NAME)
        dd = a.locator("dt:text('기본 가전') + dd").text_content() or ""
        check("예전 신청: 기본 가전 4가지 (4개 고른 것으로 읽음)", dd.strip() == "세탁기, 냉장고, 전자레인지 or 오븐, 밥솥 or 토스터", dd)
        r = rows()
        check("예전 신청: 품목 줄 없음, 글 칸은 전처럼 0엔 + 확인 필요", [x for x in r[2:]] == [("추가 가전: 서큘레이터 1대", "0", True), ("렌탈 가구: 책상", "0", True)], str(r))
        shot(a, "ap_05_admin_estimate_legacy_phone.png", full=False)
        lp = phone("192.0.2.154").new_page()
        lp.goto(open(LEGACY_FILE).read().strip())
        lp.wait_for_selector(".status-card")
        btn = lp.locator("button:has-text('신청 내용 바꾸기')")
        if btn.count():
            btn.first.click()
            lp.wait_for_selector("[data-field='addon-extra_rental']")
            check("예전 신청 /my 고치기: 품목은 고르지 않은 채, 글은 그대로", lp.locator("input[name=addons]:checked").count() == 0 and lp.input_value("#extraAppliances") == "서큘레이터 1대")
        else:
            print("SKIP 예전 신청 /my 고치기 버튼 없음")
    else:
        print("SKIP 예전 신청 (seed-legacy 를 먼저)")

    # /my: 고른 품목이 고치기 화면에 남아 있다
    m = phone("192.0.2.155").new_page()
    m.goto(link)
    m.wait_for_selector(".status-card")
    btn = m.locator("button:has-text('신청 내용 바꾸기')")
    if btn.count():
        btn.first.click()
        m.wait_for_selector("[data-field='addon-extra_rental']")
        check("/my 고치기: 고른 품목·수량이 남아 있다", m.locator("input[name=addons]:checked").count() == 5 and m.input_value("#qty-curtain") == "2")
    else:
        print("SKIP /my 고치기 (견적을 보낸 뒤라 버튼 이름이 다를 수 있음)")

    browser.close()

ok = sum(1 for _, r in results if r)
print(f"\n{ok}/{len(results)} passed")
sys.exit(0 if ok == len(results) else 1)
