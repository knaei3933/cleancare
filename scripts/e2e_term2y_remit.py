"""fix/term2y-remit 의 e2e: 견적 고치기에서 신청의 렌탈 기간(1년/2년)에 맞는 요금을 고른다 · 예전 신청은 기간을 고른다 ·
입금 안내의 '해외 송금 시' (한국의 은행 → 일본 계좌). 관리 화면은 스마트폰 폭(375px). 가상 값만 쓴다.

사용:
  이 브랜치의 빌드를 새 DATA_DIR · ESTIMATE_REQUIRED=on · CALENDAR_PROVIDER=fake · POSTAL_PROVIDER=fake · TRUSTED_PROXY_HOPS=1 로 띄운 뒤
  (선택) 예전 신청: BASE=... python3 scripts/e2e_term2y_remit.py seed-legacy <out-dir>  → <out-dir>/legacy-link.txt
         서버를 멈추고 그 신청의 data 에서 rentalTerm 키를 지운 뒤(기간 칸이 생기기 전의 신청과 같은 모양) 다시 띄운다
  BASE=... ADMIN_USER=owner ADMIN_PASS=... python3 scripts/e2e_term2y_remit.py run <out-dir>
실패가 하나라도 있으면 종료 코드 1.
"""
import os
import sys
from datetime import date, timedelta

from playwright.sync_api import sync_playwright

from confirm_step import admin_proposed, customer_confirm

BASE = os.environ.get("BASE", "http://127.0.0.1:3471")
USER = os.environ.get("ADMIN_USER", "")
PASS = os.environ.get("ADMIN_PASS", "")
MODE = sys.argv[1] if len(sys.argv) > 1 else "run"
OUT = sys.argv[2] if len(sys.argv) > 2 else "screenshots/term2y-remit"
os.makedirs(OUT, exist_ok=True)
LEGACY_FILE = os.path.join(OUT, "legacy-link.txt")
# seed-legacy 의 이름 (e2e_term_capup 의 예전 신청 '가상 기간없음손님' 도 이것으로 만들 수 있다)
LEGACY_NAME = os.environ.get("LEGACY_NAME", "가상 예전기간손님")

start = date.today() + timedelta(days=4)
end = start + timedelta(days=7)
results = []

# 가짜 계좌 (실제 은행·계좌가 아님)
FAKE = {
    "bankName": "가상은행",
    "branch": "본점",
    "accountType": "普通",
    "accountNumber": "7654321",
    "holder": "カ）サンプル",
}
FAKE_OVERSEAS = {
    "bankNameEn": "SAMPLE BANK, LTD.",
    "swift": "SMPLJPJT",
    "bankAddress": "1-2-3 SAMPLE, CHIYODA-KU, TOKYO 100-0000, JAPAN",
    "branchCode": "999",
    "holderEn": "SAMPLE CO., LTD.",
    "holderAddress": "4-5-6 TEST, OSAKA 500-0000, JAPAN",
    "holderPhone": "+81-6-0000-0000",
}


def check(name, cond, detail=""):
    results.append((name, bool(cond)))
    print(("PASS " if cond else "FAIL ") + name + (f"  ({detail})" if detail and not cond else ""))


def shot(page, name, full=True):
    page.screenshot(path=os.path.join(OUT, name), full_page=full)


def no_overflow(page):
    return page.evaluate("() => document.documentElement.scrollWidth <= window.innerWidth + 1")


def fill(page, name, term, upgrade=False, discount=False):
    page.goto(f"{BASE}/apply")
    page.fill("#moveInDate", start.isoformat())
    page.fill("#name", name)
    page.fill("#postalCode", "100-0000")
    page.fill("#addressJa", "東京都架空区見本町7-8-9")
    page.fill("#buildingNameJa", "サンプルコーポ")
    page.fill("#roomNumber", "401")
    page.check("input[name=elevator][value=yes]", force=True)
    page.check("input[name=autoLock][value=unknown]", force=True)
    # fix/partner-agents: 제휴＋후기는 제휴 부동산을 고른 신청만 (대표 12/02). 할인 희망이면 제휴 부동산(migrate 가 넣는 첫 곳)을 고른다
    page.select_option("#realEstatePick", "타이코부동산" if discount else "__direct__")
    page.fill("#kakaoId", "remit_demo_user")
    page.select_option("#entryType", "working_holiday")
    page.select_option("#serviceType", "fighting_rental")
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
    page.click("form button.primary")
    page.wait_for_selector(".done")
    return page.input_value(".secret input")


with sync_playwright() as p:
    browser = p.chromium.launch(executable_path="/usr/bin/google-chrome", headless=True)

    def phone(ip, w=390):
        return browser.new_context(viewport={"width": w, "height": 812}, device_scale_factor=2, locale="ko-KR", extra_http_headers={"X-Forwarded-For": ip}, has_touch=True, is_mobile=True)

    if MODE == "seed-legacy":
        link = fill(phone("192.0.2.120").new_page(), LEGACY_NAME, "1y", upgrade=True)
        with open(LEGACY_FILE, "w") as f:
            f.write(link)
        print("seeded legacy application (strip rentalTerm next)")
        browser.close()
        sys.exit(0)

    # ── 1. 신청 2건 (2년 · 1년)
    link2y = fill(phone("192.0.2.121").new_page(), "가상 이년견적손님", "2y", upgrade=True, discount=True)
    link1y = fill(phone("192.0.2.122").new_page(), "가상 일년견적손님", "1y", upgrade=False)

    # ── 2. 대표 (375px) 로그인
    a = phone("192.0.2.130", w=375).new_page()
    a.goto(f"{BASE}/admin/login")
    a.fill("#username", USER)
    a.fill("#password", PASS)
    a.click("button[type=submit]")
    a.wait_for_url(f"{BASE}/admin")

    def open_admin(name):
        a.goto(f"{BASE}/admin")
        a.click(f"table.apps a:text('{name}')")
        a.wait_for_selector(".estimate-panel")

    def tier_options():
        return a.eval_on_selector_all("#estimate-tier option", "els => els.map(e => e.textContent)")

    def rows():
        out = []
        for li in a.locator(".estimate-rows li").all():
            out.append((li.locator("input").nth(0).input_value(), li.locator("input").nth(1).input_value(), li.locator(".check-flag").count() > 0))
        return out

    # 2년 신청: 기본 요금 목록은 2년만
    open_admin("가상 이년견적손님")
    opts = tier_options()
    check("2년 신청: 기본 요금 목록이 모두 2년", len(opts) == 3 and all("2년" in o for o in opts) and not any("1년" in o for o in opts), str(opts))
    check("2년 신청: 제휴 2년 60,000엔이 보인다", any("제휴 부동산 2년 · 60,000엔" in o for o in opts), str(opts))
    check("2년 신청: 제휴＋후기 2년 57,000엔 (1년 38,000 × 1.5, 대표 12/02)", any("＋후기 2년 · 57,000엔" in o for o in opts), str(opts))
    check("2년 신청: 기간은 고를 수 없고 '2년'으로 보인다", a.locator("#estimate-term").count() == 0 and "2년" in (a.locator(".estimate-term-fixed").text_content() or ""))
    r = rows()
    check("2년 신청 초안: 첫 줄은 2년 제휴＋후기 57,000 (확인 필요 없음)", "2년 (제휴 부동산＋후기)" in r[0][0] and r[0][1] == "57000" and not r[0][2], str(r[:1]))
    a.select_option("#estimate-tier", "affiliate")
    r = rows()
    check("2년 신청: 제휴를 고르면 첫 줄이 2년 제휴 60,000 (확인 필요 없음)", "2년 (제휴 부동산)" in r[0][0] and r[0][1] == "60000" and not r[0][2], str(r[:1]))
    a.select_option("#estimate-tier", "affiliate_review")
    # 대표가 금액을 손으로 고친 줄 (계산한 57,000 과 다른 값)
    a.locator(".estimate-rows li").first.locator("input").nth(1).fill("56000")
    check("관리 견적(375px): 옆으로 밀리지 않는다", no_overflow(a))
    a.locator("#estimate-tier").scroll_into_view_if_needed()
    shot(a, "tr_01_admin_estimate_2y_phone.png", full=False)
    shot(a, "tr_01b_admin_estimate_2y_phone_full.png")
    while a.locator(".estimate-rows .check-flag input").count():
        a.locator(".estimate-rows li:has(.check-flag) input").nth(1).fill("9000")
        a.locator(".estimate-rows .check-flag input").first.click()
    a.click(".estimate-form button.primary")
    a.wait_for_selector(".estimate-panel .banner-ok")
    check("2년 신청: 2년 제휴＋후기의 금액을 고쳐 견적을 보낼 수 있다", "보냈습니다" in (a.locator(".estimate-panel .banner-ok").text_content() or ""))
    # 수정: 보낸 뒤 고치기 → 목록은 여전히 2년
    a.reload()
    a.wait_for_selector(".estimate-panel")
    a.click(".estimate-panel button:has-text('견적 고치기')")
    a.wait_for_selector("#estimate-tier")
    opts = tier_options()
    check("2년 신청 수정: 목록은 2년만", all("2년" in o for o in opts), str(opts))
    check("2년 신청 수정: 보낸 종류(제휴＋후기)가 골라져 있다", a.input_value("#estimate-tier") == "affiliate_review")
    a.select_option("#estimate-tier", "affiliate")
    r = rows()
    check("2년 신청 수정: 손댄 금액의 줄은 종류만 바꿔도 그대로 (덮어쓰지 않음)", r[0][1] == "56000", str(r[:1]))
    a.click(".estimate-panel button:has-text('그만두기')")

    # 1년 신청: 2년 줄이 섞이지 않는다 · 용량 업 줄 더하기
    open_admin("가상 일년견적손님")
    opts = tier_options()
    check("1년 신청: 기본 요금 목록에 2년이 없다", len(opts) == 3 and all("1년" in o for o in opts) and not any("2년" in o for o in opts), str(opts))
    check("1년 신청: 용량 업을 희망하지 않아도 '용량 업 줄 더하기' 버튼", a.locator(".estimate-add button:has-text('용량 업 세탁기')").count() == 1)
    a.click(".estimate-add button:has-text('용량 업 세탁기')")
    r = rows()
    check("1년 신청: 용량 업 세탁기 (1년) 7,000 줄이 더해진다", any(x[0] == "용량 업 (유료): 세탁기 6~7kg (1년)" and x[1] == "7000" and not x[2] for x in r), str(r))
    check("1년 신청: 더한 뒤 같은 버튼은 사라진다", a.locator(".estimate-add button:has-text('용량 업 세탁기')").count() == 0)
    shot(a, "tr_02_admin_estimate_1y_phone.png")

    # 예전 신청 (기간 기록 없음): 기간을 고른다 (처음은 1년)
    if os.path.exists(LEGACY_FILE):
        open_admin("가상 예전기간손님")
        check("예전 신청: 렌탈 기간을 고르는 칸이 있다 (1년·2년)", a.eval_on_selector_all("#estimate-term option", "els => els.map(e => e.value)") == ["1y", "2y"])
        check("예전 신청: 처음 값은 1년", a.input_value("#estimate-term") == "1y")
        r = rows()
        check("예전 신청: 1년 초안은 '예전 신청' + 확인 필요", "예전 신청" in r[0][0] and r[0][1] == "45000" and r[0][2], str(r[:1]))
        a.select_option("#estimate-term", "2y")
        opts = tier_options()
        r = rows()
        check("예전 신청: 2년을 고르면 기본 요금 목록이 2년", all("2년" in o for o in opts), str(opts))
        check("예전 신청: 2년을 고르면 첫 줄이 2년 비제휴 67,500 (확인 끝)", "2년 (비제휴)" in r[0][0] and r[0][1] == "67500" and not r[0][2], str(r[:1]))
        ups = [x for x in r if x[0].startswith("용량 업")]
        check("예전 신청: 용량 업 줄도 2년 (1년 7,000 × 1.5 = 10,500, 대표 12/02)", len(ups) == 2 and all(x[0].endswith("(2년)") and x[1] == "10500" and not x[2] for x in ups), str(ups))
        a.locator("#estimate-term").scroll_into_view_if_needed()
        shot(a, "tr_03_admin_estimate_legacy_phone.png", full=False)
        while a.locator(".estimate-rows .check-flag input").count():
            a.locator(".estimate-rows li:has(.check-flag) input").nth(1).fill("8000")
            a.locator(".estimate-rows .check-flag input").first.click()
        a.click(".estimate-form button.primary")
        a.wait_for_selector(".estimate-panel .banner-ok")
        a.reload()
        a.wait_for_selector(".estimate-panel")
        a.click(".estimate-panel button:has-text('견적 고치기')")
        a.wait_for_selector("#estimate-term")
        check("예전 신청 수정: 보낸 견적의 기간(2년)이 골라져 있다", a.input_value("#estimate-term") == "2y")
        check("예전 신청: 관리 상세는 여전히 '기록 없음 (예전 신청)'", "기록 없음 (예전 신청)" in (a.locator(".sheet").first.text_content() or ""))
        a.click(".estimate-panel button:has-text('그만두기')")
    else:
        print("SKIP 예전 신청 (seed-legacy 를 먼저 돌리지 않음)")

    # ── 3. 가격 화면: 2년 칸의 안내
    a.goto(f"{BASE}/admin/prices")
    check("가격 화면: 2년의 칸은 없고 「1년 값 × 1.5」 로 계산한다는 안내가 보인다 (대표 12/02)", a.locator("[id^='price-term.2y.']").count() == 0 and "1년 값 × 1.5" in (a.locator("main").text_content() or ""))

    # ── 4. 2년 신청을 입금 대기까지 (고객 동의 → 승인)
    m = phone("192.0.2.140").new_page()
    m.goto(link2y)
    m.wait_for_selector("text=이 견적에 동의합니다")
    m.click("text=이 견적에 동의합니다")
    m.wait_for_selector(".estimate-agreed")
    open_admin("가상 이년견적손님")
    a.wait_for_selector(".approve")
    a.locator(".approve .cand-pick button:not([disabled])").first.tap()
    a.locator(".approve button.primary").tap()
    admin_proposed(a)
    customer_confirm(m, link2y)
    a.reload()
    a.wait_for_selector(".flow")
    check("2년 신청: 승인 → 입금 대기", "입금 대기" in (a.locator(".detail-head").text_content() or ""))

    # ── 5. 계좌: 해외 송금 칸이 비어 있으면 안내가 없다
    a.goto(f"{BASE}/admin/settings")
    for k, v in FAKE.items():
        a.fill(f"#bank-{k}", v)
    for k in FAKE_OVERSEAS:
        a.fill(f"#bank-{k}", "")
    a.locator(".bank-form button.primary").tap()
    a.wait_for_selector(".bank-form .banner-ok")
    check("설정: 해외 송금 '안내하지 않음'", "해외 송금: 안내하지 않음" in (a.locator("main").text_content() or ""))
    open_admin("가상 이년견적손님")
    titles = a.eval_on_selector_all(".notices .notice-head b", "els => els.map(e => e.textContent)")
    nts = a.eval_on_selector_all(".notices textarea", "els => els.map(e => e.value)")
    check("해외 칸이 비면: 해외 송금 소제목이 없다 (한 통)", len(titles) == 1 and all("■ 해외" not in t for t in nts), str(titles))
    check("해외 칸이 비면: 입금 안내에 '해외'·SWIFT 가 없다 (예전 그대로)", all("해외" not in t and "SWIFT" not in t for t in nts) and any("가상은행 본점 普通 7654321" in t for t in nts))
    my = phone("192.0.2.141").new_page()
    my.goto(link2y)
    my.wait_for_selector(".pay-card")
    check("해외 칸이 비면: /my 입금 카드에 '해외 송금 시'가 없다", my.locator(".remit").count() == 0 and "가상은행" in (my.locator(".pay-card").text_content() or ""))

    # 틀린 값은 저장하지 않는다
    a.goto(f"{BASE}/admin/settings")
    a.fill("#bank-bankNameEn", FAKE_OVERSEAS["bankNameEn"])
    a.fill("#bank-swift", "SMPL-JP")
    a.fill("#bank-branchCode", "999")
    a.locator(".bank-form button.primary").tap()
    a.wait_for_selector(".bank-form .banner-error")
    check("설정: SWIFT 모양이 틀리면 저장하지 않는다", "SWIFT" in (a.locator(".bank-form .banner-error").text_content() or ""))

    # ── 6. 해외 송금 칸을 넣으면 나온다
    a.goto(f"{BASE}/admin/settings")
    for k, v in {**FAKE, **FAKE_OVERSEAS}.items():
        a.fill(f"#bank-{k}", v)
    a.locator(".bank-form button.primary").tap()
    a.wait_for_selector(".bank-form .banner-ok")
    main = a.locator("main").text_content() or ""
    check("설정: 해외 송금 요약 (계좌 번호는 지점 번호 + 7자리)", "SAMPLE BANK, LTD. · SMPLJPJT · 계좌 번호 9997654321" in main, main[:400])
    check("설정(375px): 옆으로 밀리지 않는다", no_overflow(a))
    shot(a, "tr_04_admin_bank_phone.png")

    open_admin("가상 이년견적손님")
    titles = a.eval_on_selector_all(".notices .notice-head b", "els => els.map(e => e.textContent)")
    nts = a.eval_on_selector_all(".notices textarea", "els => els.map(e => e.value)")
    # feat/confirm-flow: 배송일 확정·국내 이체·해외 송금을 한 통에 (복사 1번). 해외는 소제목으로
    check("안내 문구: '배송일 확정·입금 안내' 한 통", titles == ["배송일 확정·입금 안내"], str(titles))
    ov = nts[0] if nts else ""
    for s in ["■ 해외(한국 등)의 은행에서", "SWIFT (BIC): SMPLJPJT", "은행 (영문): SAMPLE BANK, LTD.", "계좌 번호: 9997654321", "지점 번호 999 + 계좌 번호 7654321", "받는 사람: SAMPLE CO., LTD.", "송금 목적: 렌탈 이용료", "받는 사람 이름은 통장 명의와 똑같이", "송금 수수료는 고객님 부담"]:
        check(f"해외 송금 소제목에 '{s}'", s in ov, ov[:200])
    check("한 통: 카카오 말풍선 1000자 안", len(ov) <= 1000, str(len(ov)))
    check("한 통: 국내 계좌 줄도 같은 통에", "■ 일본의 은행에서" in ov and "· 계좌: 가상은행 본점 普通 7654321" in ov)
    with open(os.path.join(OUT, "tr_05_notice_texts.txt"), "w") as f:
        f.write("\n\n────────\n\n".join(nts))
    a.locator(".notices textarea").nth(0).scroll_into_view_if_needed()
    shot(a, "tr_05_admin_notice_overseas_phone.png", full=False)

    my.reload()
    my.wait_for_selector(".pay-card .remit")
    pay = my.locator(".pay-card").text_content() or ""
    for s in ["해외 송금 시", "SAMPLE BANK, LTD.", "SMPLJPJT", "9997654321", "지점 번호 999 + 계좌 번호 7654321", "SAMPLE CO., LTD.", "+81-6-0000-0000", "렌탈 이용료", "통장 명의와 똑같이"]:
        check(f"/my 입금 카드에 '{s}'", s in pay, pay[:200])
    check("/my 입금 카드: 일본 안 이체도 그대로", "가상은행 본점 普通 7654321" in pay)
    check("/my(390px): 옆으로 밀리지 않는다", no_overflow(my))
    shot(my, "tr_06_my_pay_card_overseas.png")

    # 1년 신청의 /my 는 입금 대기가 아니므로 계좌가 보이지 않는다
    m1 = phone("192.0.2.142").new_page()
    m1.goto(link1y)
    m1.wait_for_selector(".status-card")
    check("입금 대기가 아닌 신청의 /my 에는 계좌·해외 송금이 없다", m1.locator(".remit").count() == 0 and "SMPLJPJT" not in (m1.locator("main").text_content() or ""))

    browser.close()

failed = [n for n, ok in results if not ok]
print(f"\n{len(results) - len(failed)}/{len(results)} passed")
sys.exit(1 if failed else 0)
