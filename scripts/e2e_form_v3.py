"""feat/form-v3 의 e2e: 우편번호 → 주소, 오류 목록과 이동, 기본 가전 (fix/faq-prices 부터 1~4개 고르기), 카카오톡 ID 필수, 부동산 드롭다운, 오토록, 예전 신청.
가상 값만 쓴다. 서버는 POSTAL_PROVIDER=fake 로 띄운다 (밖의 zipcloud 에 묻지 않는다).

사용:
  # (선택) 예전 신청 만들기: form-v3 전의 빌드(master)를 띄운 뒤
  BASE=... python3 scripts/e2e_form_v3.py seed-legacy <out-dir>     → <out-dir>/legacy-link.txt
  # 본 시험: 같은 DATA_DIR 로 form-v3 빌드를 띄운 뒤
  BASE=... ADMIN_USER=owner ADMIN_PASS=... python3 scripts/e2e_form_v3.py run <out-dir>
실패가 하나라도 있으면 종료 코드 1.
"""
import os
import sys
from datetime import date, timedelta

from playwright.sync_api import sync_playwright

from confirm_step import admin_proposed, customer_confirm

BASE = os.environ.get("BASE", "http://127.0.0.1:3471")
MODE = sys.argv[1] if len(sys.argv) > 1 else "run"
OUT = sys.argv[2] if len(sys.argv) > 2 else "screenshots/form-v3"
os.makedirs(OUT, exist_ok=True)
LEGACY_FILE = os.path.join(OUT, "legacy-link.txt")

start = date.today() + timedelta(days=4)
end = start + timedelta(days=7)
results = []
# fix/partner-agents: migrate 가 넣는 제휴 부동산 (src/lib/partner-agencies.ts 와 같은 순서)
PARTNER_AGENCIES = ["타이코부동산", "MK부동산", "하우버부동산", "아주르부동산", "민트부동산", "상선부동산", "데자이아부동산"]


def check(name, cond, detail=""):
    results.append((name, bool(cond)))
    print(("PASS " if cond else "FAIL ") + name + (f"  ({detail})" if detail and not cond else ""))


def shot(page, name, full=True):
    page.screenshot(path=os.path.join(OUT, name), full_page=full)


def pick_candidates(page, n, skip=2):
    page.wait_for_selector(".cal-day")
    days = page.locator(".cal-day:not([disabled])")
    for i in range(skip, skip + n):
        days.nth(i).click()


def submit(page):
    # 앞의 오류 표시를 잘못 집지 않게: 보내기 전의 폼에 표시를 달고, 응답 뒤의 새 폼(또는 완료 화면)을 기다린다
    page.evaluate("document.querySelector('form.form')?.setAttribute('data-old', '1')")
    page.click("form button.primary")
    page.wait_for_selector(".done, form.form:not([data-old])")
    return page.locator(".done").count() > 0


def fill_new(page, name, skip=()):
    """새 신청서 (form-v3). skip 에 넣은 칸은 비워 둔다"""
    page.goto(f"{BASE}/apply")
    page.fill("#moveInDate", start.isoformat())
    if "name" not in skip:
        page.fill("#name", name)
    page.fill("#postalCode", "100-0000")  # 시험용 표에 없는 번호 → 못 찾음 (주소는 손으로)
    page.fill("#addressJa", "東京都架空区見本町1-2-3")
    page.fill("#buildingNameJa", "サンプルハイツ")
    page.fill("#roomNumber", "305")
    page.check("input[name=elevator][value=no]", force=True)
    if "autoLock" not in skip:
        page.check("input[name=autoLock][value=yes]", force=True)
    if "realEstate" not in skip:
        page.select_option("#realEstatePick", "__direct__")
    if "kakaoId" not in skip:
        page.fill("#kakaoId", "demo_v3_user")
    page.fill("#phone", "090-0000-0333")
    page.select_option("#entryType", "student")
    page.select_option("#serviceType", "fighting_rental")
    page.check("input[name=bicycle][value=no]", force=True)
    page.check("input[name=wantsDiscount][value=no]", force=True)
    page.check("input[name=wantsUpgrade][value=no]", force=True)
    page.check("input[name=rentalTerm][value='1y']", force=True)
    page.fill("#rangeStart", start.isoformat())
    page.fill("#rangeEnd", end.isoformat())
    pick_candidates(page, 1)
    page.check("input[name=privacyConsent]", force=True)
    page.check("input[name=calendarConsent]", force=True)


def in_view(page, selector):
    return page.evaluate(
        """(sel) => { const el = document.querySelector(sel); if (!el) return false;
        const r = el.getBoundingClientRect(); return r.top >= 0 && r.bottom <= window.innerHeight; }""",
        selector,
    )


def active_in(page, field):
    return page.evaluate("(f) => !!document.activeElement && !!document.activeElement.closest(`[data-field='${f}']`)", field)


def settle(page, timeout_ms=5000):
    """부드러운 스크롤이 멈출 때까지 (신청서가 길어지면 스크롤도 길어진다. 정해진 시간만 기다리지 않는다)"""
    page.wait_for_timeout(300)
    last, waited = None, 0
    while waited < timeout_ms:
        y = page.evaluate("window.scrollY")
        if y == last:
            return
        last = y
        page.wait_for_timeout(200)
        waited += 200


def wait_status(page, text, timeout=5000):
    page.wait_for_function("(t) => (document.getElementById('postalCode-status')?.textContent || '').includes(t)", arg=text, timeout=timeout)


with sync_playwright() as p:
    browser = p.chromium.launch(executable_path="/usr/bin/google-chrome", headless=True)

    def phone(ip):
        return browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, locale="ko-KR", extra_http_headers={"X-Forwarded-For": ip})

    def pc(ip):
        return browser.new_context(viewport={"width": 1280, "height": 900}, locale="ko-KR", extra_http_headers={"X-Forwarded-For": ip})

    if MODE == "seed-legacy":
        # form-v3 전의 화면 (연락처 한 칸·부동산 라디오+이름·기본 가전 1개·오토록 없음)
        c = phone("192.0.2.200").new_page()
        c.goto(f"{BASE}/apply")
        c.fill("#moveInDate", start.isoformat())
        c.fill("#name", "가상 예전고객")
        c.fill("#postalCode", "100-0000")
        c.fill("#addressJa", "東京都架空区旧町4-5-6")
        c.fill("#buildingNameJa", "オールドハイツ")
        c.fill("#roomNumber", "101")
        c.check("input[name=elevator][value=yes]", force=True)
        c.check("input[name=realEstateVia][value=agency]", force=True)
        c.fill("#realEstateAgency", "가상옛부동산")
        c.fill("#contact", "kakao: legacy_demo_01 / 080-0000-0101")
        c.select_option("#entryType", "working_holiday")
        c.select_option("#serviceType", "fighting_rental")
        c.check("input[name=basicAppliances][value=washer]", force=True)
        c.check("input[name=bicycle][value=no]", force=True)
        c.check("input[name=wantsDiscount][value=no]", force=True)
        c.check("input[name=wantsUpgrade][value=no]", force=True)
        c.fill("#rangeStart", start.isoformat())
        c.fill("#rangeEnd", end.isoformat())
        pick_candidates(c, 1)
        c.check("input[name=privacyConsent]", force=True)
        c.check("input[name=calendarConsent]", force=True)
        c.click("form button.primary")
        c.wait_for_selector(".done")
        link = c.input_value(".secret input")
        with open(LEGACY_FILE, "w") as f:
            f.write(link)
        print("seeded legacy application")
        browser.close()
        sys.exit(0)

    USER = os.environ["ADMIN_USER"]
    PASS = os.environ["ADMIN_PASS"]

    # ── 0. 대표가 부동산 목록에 더한다 (fix/partner-agents: 처음엔 제휴 부동산 7곳)
    a = pc("192.0.2.10").new_page()
    a.goto(f"{BASE}/admin/login")
    a.fill("#username", USER)
    a.fill("#password", PASS)
    a.click("button[type=submit]")
    a.wait_for_url(f"{BASE}/admin")
    a.goto(f"{BASE}/admin/agencies")
    check("부동산 목록: 처음엔 제휴 부동산 7곳", a.locator(".agency-list li").count() == len(PARTNER_AGENCIES))
    for nm in ["가상부동산 우메다점", "샘플하우징 신주쿠"]:
        a.fill("#agency-name", nm)
        a.click(".agency-add button.primary")
        a.wait_for_selector(f".agency-list li:has-text('{nm}')")
    a.fill("#agency-name", "샘플하우징 신주쿠")
    a.click(".agency-add button.primary")
    a.wait_for_selector(".banner-error")
    check("부동산 목록: 같은 이름은 다시 넣지 않음", "이미" in (a.locator(".banner-error").text_content() or ""))
    a.fill("#agency-name", "지울 가상부동산")
    a.click(".agency-add button.primary")
    a.wait_for_selector(".agency-list li:has-text('지울 가상부동산')")
    a.click(".agency-list li:has-text('지울 가상부동산') button.danger-quiet")  # 지우기 (fix/partner-agents: 첫 버튼은 제휴 표시)
    a.wait_for_selector(".agency-list li:has-text('지울 가상부동산')", state="detached")
    check("부동산 목록: 지우기", a.locator(".agency-list li").count() == len(PARTNER_AGENCIES) + 2)
    shot(a, "fv3_10_admin_agencies.png")

    # ── 1. 스마트폰: 처음 화면 (드롭다운·오토록·기본 가전)
    c = phone("192.0.2.1").new_page()
    c.goto(f"{BASE}/apply")
    opts = c.eval_on_selector_all("#realEstatePick option", "els => els.map(e => e.value)")
    check("드롭다운: 목록 + 기타 + 직접 신청", opts == ["", *PARTNER_AGENCIES, "가상부동산 우메다점", "샘플하우징 신주쿠", "__other__", "__direct__"], str(opts))
    # fix/faq-prices: 기본 가전은 1~4개 고른다 (4개 고정에서 바뀜). 처음에는 4개 고정이던 때의 4가지가 골라져 있다
    picked = c.eval_on_selector_all("[data-field=basicAppliances] input:checked", "els => els.map(e => e.value)")
    check("기본 가전: 처음에는 세탁기·냉장고·전자레인지·밥솥이 골라져 있다", sorted(picked) == sorted(["washer", "fridge", "microwave", "rice_cooker"]), str(picked))
    c.click("[data-field=basicAppliances] .chip:has(input[value=washer]) span", force=True)
    check("기본 가전: 눌러서 뺄 수 있다", not c.locator("[data-field=basicAppliances] input[value=washer]").is_checked())
    c.click("[data-field=basicAppliances] .chip:has(input[value=washer]) span", force=True)
    check("오토록: 설명과 세 가지 (있어요·없어요·잘 모르겠어요)", c.locator("input[name=autoLock]").count() == 3 and "인터폰" in (c.locator("#autoLock-hint").text_content() or ""))
    c.locator("[data-field=autoLock]").scroll_into_view_if_needed()
    shot(c, "fv3_01_phone_autolock_agency.png", full=False)
    shot(c, "fv3_02_phone_apply_full.png")

    # ── 2. 우편번호 → 주소 (성공·이어 적은 번지는 남김·못 찾음·연결 실패·여러 곳)
    c.goto(f"{BASE}/apply")
    c.fill("#postalCode", "5300001")
    wait_status(c, "주소를 넣었습니다")
    check("우편번호: 7자리를 넣으면 주소가 들어감", c.input_value("#addressJa") == "大阪府大阪市北区梅田", c.input_value("#addressJa"))
    c.fill("#addressJa", "大阪府大阪市北区梅田1-2-3")
    c.fill("#postalCode", "")
    c.fill("#postalCode", "100-0001")
    wait_status(c, "주소를 넣었습니다")
    check("우편번호: 번호를 바꾸면 도·시·동네만 바꾸고 번지는 남김", c.input_value("#addressJa") == "東京都千代田区千代田1-2-3", c.input_value("#addressJa"))
    c.locator("#postalCode").scroll_into_view_if_needed()
    shot(c, "fv3_03_phone_postal_ok.png", full=False)
    c.fill("#postalCode", "")
    c.fill("#postalCode", "123-4567")
    wait_status(c, "찾지 못했습니다")
    check("우편번호: 못 찾으면 안내, 주소는 그대로", c.input_value("#addressJa") == "東京都千代田区千代田1-2-3")
    c.fill("#postalCode", "")
    c.fill("#postalCode", "9999999")
    wait_status(c, "직접 적어 주세요")
    check("우편번호: 연결 실패면 직접 적으라는 안내", "자동으로 찾을 수 없습니다" in (c.locator("#postalCode-status").text_content() or ""))
    shot(c, "fv3_04_phone_postal_fail.png", full=False)
    c.fill("#addressJa", "")
    c.fill("#postalCode", "")
    c.fill("#postalCode", "452-0961")
    wait_status(c, "여러 곳")
    check("우편번호: 동네가 여러 곳이면 고르는 버튼", c.locator(".postal-offer button").count() == 2)
    c.click(".postal-offer button >> nth=1")
    check("우편번호: 고른 동네가 들어감", c.input_value("#addressJa") == "愛知県清須市春日夢の森")
    # 직접 적어 둔 주소는 덮지 않고 버튼만
    c.fill("#addressJa", "手で書いた住所9-9")
    c.fill("#postalCode", "")
    c.fill("#postalCode", "1600023")
    wait_status(c, "넣으려면")
    check("우편번호: 직접 적은 주소는 덮지 않음 (넣기 버튼)", c.input_value("#addressJa") == "手で書いた住所9-9" and c.locator(".postal-offer button").count() == 1)
    # 연결이 실패해도 손으로 적어 신청할 수 있다
    fill_new(c, "가상 실패후직접")
    c.fill("#postalCode", "")
    c.fill("#postalCode", "999-9999")
    wait_status(c, "직접 적어 주세요")
    c.fill("#addressJa", "東京都架空区手入力町7-7")
    check("우편번호: 실패해도 손으로 적은 주소로 신청됨", submit(c))

    # ── 3. 오류: 하나면 그 칸으로, 둘 이상이면 위에 목록 + 가장 위의 칸으로, 목록을 누르면 그 칸으로
    c = phone("192.0.2.2").new_page()
    fill_new(c, "가상 오류1", skip=("kakaoId",))
    ok = submit(c)
    settle(c)
    check("카카오톡 ID: 비우면 저장 안 됨, 칸 아래에 오류", not ok and "카카오톡 ID" in (c.locator("#kakaoId-error").text_content() or ""))
    check("오류 하나: 목록 없이 그 칸으로 이동·포커스", c.locator(".error-summary").count() == 0 and active_in(c, "kakaoId") and in_view(c, "[data-field=kakaoId]"))
    shot(c, "fv3_05_phone_one_error.png", full=False)

    fill_new(c, "가상 오류2", skip=("autoLock", "kakaoId", "realEstate"))
    c.fill("#phone", "12")
    ok = submit(c)
    settle(c)
    items = c.locator(".error-summary .error-jump b").all_text_contents()
    check("오류 여럿: 폼 위에 목록 (화면 순서)", not ok and items == ["오토록", "이용 부동산", "카카오톡 ID", "전화번호"], str(items))
    check("오류 여럿: 가장 위의 칸(오토록)으로 이동", active_in(c, "autoLock") and in_view(c, "[data-field=autoLock]"))
    check("오류 여럿: 칸마다 아래에도 오류", all(c.locator(f"#{k}-error").count() == 1 for k in ["autoLock", "realEstateVia", "kakaoId", "phone"]))
    shot(c, "fv3_06_phone_errors_jumped.png", full=False)
    c.evaluate("window.scrollTo(0, 0)")
    c.wait_for_timeout(300)
    shot(c, "fv3_07_phone_error_summary.png", full=False)
    c.click(".error-jump[data-jump=kakaoId]")
    settle(c)
    check("오류 목록: 누르면 그 칸으로 (카카오톡 ID)", active_in(c, "kakaoId") and in_view(c, "#kakaoId"))

    # PC 도
    d = pc("192.0.2.3").new_page()
    fill_new(d, "가상 오류PC", skip=("autoLock", "kakaoId"))
    submit(d)
    d.wait_for_timeout(700)
    d.evaluate("window.scrollTo(0, 0)")
    d.wait_for_timeout(300)
    check("PC: 오류 목록", d.locator(".error-summary .error-jump").count() == 2)
    shot(d, "fv3_08_pc_error_summary.png", full=False)

    # ── 4. 부동산: 목록 고르기·꾸민 값 거절·기타
    c = phone("192.0.2.4").new_page()
    fill_new(c, "가상 꾸밈", skip=("realEstate",))
    c.evaluate("() => { const s = document.getElementById('realEstatePick'); const o = new Option('없는부동산', '없는부동산'); s.add(o); }")
    c.select_option("#realEstatePick", "없는부동산")
    check("부동산: 목록에 없는 값을 꾸며 보내면 서버가 거절", not submit(c) and c.locator("#realEstateVia-error").count() == 1)
    fill_new(c, "가상 기타", skip=("realEstate",))
    c.select_option("#realEstatePick", "__other__")
    check("부동산: 기타는 이름 칸이 나온다", c.locator("#realEstateAgency").count() == 1)
    check("부동산: 기타인데 이름이 없으면 거절", not submit(c) and c.locator("#realEstateAgency-error").count() == 1)
    c.fill("#realEstateAgency", "가상 기타부동산")
    ok = submit(c)
    check("부동산: 기타 + 이름은 저장", ok, " ".join(c.locator(".error").all_text_contents()))

    # ── 5. 정상 신청 (PC): 목록의 부동산·오토록·카카오톡 ID·전화 → 관리 상세
    d = pc("192.0.2.5").new_page()
    fill_new(d, "가상 새폼고객", skip=("realEstate",))
    d.select_option("#realEstatePick", "가상부동산 우메다점")
    d.fill("#addressJa", "")
    d.fill("#postalCode", "")
    d.fill("#postalCode", "530-0001")
    wait_status(d, "주소를 넣었습니다")
    d.fill("#addressJa", d.input_value("#addressJa") + "9-8-7")
    d.evaluate("window.scrollTo(0, 0)")
    shot(d, "fv3_09_pc_apply_full.png")
    ok = submit(d)
    check("정상 신청 (PC)", ok)
    link = d.input_value(".secret input") if ok else ""

    a.goto(f"{BASE}/admin")
    a.click("table.apps a:text('가상 새폼고객')")
    a.wait_for_selector(".approve")
    sheet = a.locator(".sheet").first.text_content() or ""
    check("관리 상세: 카카오톡 ID·전화·오토록·부동산·자동 주소", all(x in sheet for x in ["demo_v3_user", "090-0000-0333", "오토록", "가상부동산 우메다점", "大阪府大阪市北区梅田9-8-7"]), sheet[:200])
    check("관리 상세: 기본 가전 4가지 모두", "세탁기, 냉장고, 전자레인지 or 오븐, 밥솥 or 토스터" in sheet)
    shot(a, "fv3_11_admin_detail_new.png")

    # ── 6. /my 에서 고치기 (새 신청: 카카오톡 ID 를 지우면 막힘)
    if link:
        m = phone("192.0.2.6").new_page()
        m.goto(link)
        m.click("button:has-text('신청 내용 바꾸기')")
        m.wait_for_selector("#kakaoId")
        check("/my: 드롭다운에 고른 부동산이 그대로", m.input_value("#realEstatePick") == "가상부동산 우메다점")
        check("/my: 오토록·카카오톡 ID 그대로", m.locator("input[name=autoLock][value=yes]").is_checked() and m.input_value("#kakaoId") == "demo_v3_user")
        m.fill("#kakaoId", "")
        m.check("input[name=privacyConsent]", force=True)
        m.check("input[name=calendarConsent]", force=True)
        check("/my: 새 신청은 카카오톡 ID 를 비우면 저장 안 됨", not submit(m) and m.locator("#kakaoId-error").count() == 1)

    # ── 7. 예전 신청 (form-v3 전의 빌드로 만든 것): 관리·/my 가 깨지지 않고, 새 칸 없이 고칠 수 있다
    if os.path.exists(LEGACY_FILE):
        legacy_link = open(LEGACY_FILE).read().strip()
        a.goto(f"{BASE}/admin")
        a.click("table.apps a:text('가상 예전고객')")
        a.wait_for_selector(".approve")
        sheet = a.locator(".sheet").first.text_content() or ""
        check("예전 신청: 관리 상세에 예전 연락처·부동산, 오토록은 '묻지 않음'", "kakao: legacy_demo_01" in sheet and "가상옛부동산" in sheet and "묻지 않음" in sheet, sheet[:200])
        shot(a, "fv3_12_admin_detail_legacy.png")
        m = phone("192.0.2.7").new_page()
        m.goto(legacy_link)
        m.click("button:has-text('신청 내용 바꾸기')")
        m.wait_for_selector("#kakaoId")
        check("예전 신청 /my: 부동산은 '기타' + 예전 이름", m.input_value("#realEstatePick") == "__other__" and m.input_value("#realEstateAgency") == "가상옛부동산")
        check("예전 신청 /my: 예전 연락처를 보여 준다", "legacy_demo_01" in (m.locator(".legacy-contact").text_content() or ""))
        m.fill("#roomNumber", "102")
        m.check("input[name=privacyConsent]", force=True)
        m.check("input[name=calendarConsent]", force=True)
        shot(m, "fv3_13_my_legacy_edit.png")
        m.click("form button.primary")
        m.wait_for_selector(".banner-ok, .banner-error, .error-summary")
        check("예전 신청 /my: 카카오톡 ID·오토록 없이도 저장", m.locator(".banner-ok").count() == 1 and m.locator(".error-summary, .banner-error").count() == 0)
        a.reload()
        a.wait_for_selector(".approve")
        sheet = a.locator(".sheet").first.text_content() or ""
        check("예전 신청: 고친 뒤에도 예전 연락처가 남음", "kakao: legacy_demo_01" in sheet and "102" in sheet)
        # 승인 → 캘린더
        a.locator(".approve .cand-pick button").first.click()
        a.click(".approve button.primary")
        admin_proposed(a)
        customer_confirm(m, legacy_link)
        a.reload()
        a.wait_for_selector(".status-pill.st-approved")
        check("예전 신청: 승인됨 (캘린더 반영)", a.locator(".status-pill.st-approved").count() >= 1)
    else:
        print("SKIP 예전 신청 (seed-legacy 를 먼저 돌리지 않음)")

    browser.close()

failed = [n for n, ok in results if not ok]
print(f"\n{len(results) - len(failed)}/{len(results)} passed")
sys.exit(1 if failed else 0)
