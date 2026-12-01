"""feat/confirm-flow e2e: 대표가 배송일을 고른다 → 고객이 /my 에서 조건에 동의하고 확정해야 확정 (캘린더·입금 안내). 가상 값만 쓴다.

  1) 고른 뒤 고객 확정 전: 확정이 아니다 (캘린더에 없음, 입금 안내 없음, 안내 문구는 '배송일 확인 요청' 한 통)
  2) 동의 체크 없이는 버튼이 꺼져 있고, 막음을 걷어 보내도 서버가 거절
  3) 확정 → 입금 대기 · 캘린더 [미입금] · 드라이버용 설명 · 안내 문구 한 통 (배송일·국내·해외)
  4) 후보 밖의 날 표시 → 고객이 다른 날 요청 → 대표가 다시 고름 → 확정
  5) 확정 뒤 대표가 날을 바꾸면 다시 고객 확정 (그때까지 일정은 그대로)
  6) 확정 후 취소 → 취소 승인 칸에 동의한 20,000엔 → 취소 수수료 20,000엔
  7) 설정: 조건의 수수료·문구를 바꿀 수 있다
  8) 예전 신청 (이 브랜치 전의 빌드로 승인·입금·납품한 것): 그대로 확정 (고객 확정 요구 없음), 취소 수수료는 대표가 정한다

사용:
  (선택) 예전 신청: 이 브랜치 전의 빌드(fix/faq-prices 00bc530)를 새 DATA_DIR 로 띄워
    BASE=... ADMIN_USER=... ADMIN_PASS=... python3 scripts/e2e_confirm_flow.py seed-legacy <out-dir>   → <out-dir>/legacy.json
  이 브랜치의 빌드를 같은 DATA_DIR · ESTIMATE_REQUIRED=on · CALENDAR_PROVIDER=fake · POSTAL_PROVIDER=fake · TRUSTED_PROXY_HOPS=1 로 띄운 뒤
    BASE=... ADMIN_USER=... ADMIN_PASS=... python3 scripts/e2e_confirm_flow.py <out-dir>
실패가 하나라도 있으면 종료 코드 1.
"""
import json
import os
import sys
from datetime import date, timedelta

from playwright.sync_api import sync_playwright

BASE = os.environ.get("BASE", "http://127.0.0.1:3471")
USER = os.environ["ADMIN_USER"]
PASS = os.environ["ADMIN_PASS"]
MODE = "seed-legacy" if len(sys.argv) > 1 and sys.argv[1] == "seed-legacy" else "run"
ARGS = sys.argv[2:] if MODE == "seed-legacy" else sys.argv[1:]
OUT = ARGS[0] if ARGS else "screenshots/confirm-flow"
os.makedirs(OUT, exist_ok=True)
LEGACY_FILE = os.path.join(OUT, "legacy.json")

start = date.today() + timedelta(days=4)
end = start + timedelta(days=9)
results = []


def check(name, cond, detail=""):
    results.append((name, bool(cond)))
    print(("PASS " if cond else "FAIL ") + name + (f"  ({detail})" if detail and not cond else ""))


def shot(page, name, full=True):
    page.screenshot(path=os.path.join(OUT, name), full_page=full)


def save_text(name, text):
    with open(os.path.join(OUT, name), "w") as f:
        f.write(text)


def no_overflow(page):
    return page.evaluate("() => document.documentElement.scrollWidth <= window.innerWidth + 1")


SITE = {"floor": "３", "doorCode": "4321#", "parking": "paid_nearby", "parkingNote": "건물 앞 10분 OK (가상)"}


def apply(page, name, kakao, phone_no="090-0000-0000", site=None):
    """후보는 기간의 3번째 날 하나 (오전·오후). site = 배송 현장 정보 (층·현관 비밀번호·주차, 2차)"""
    page.goto(f"{BASE}/apply")
    page.fill("#moveInDate", start.isoformat())
    page.fill("#name", name)
    page.fill("#postalCode", "100-0000")
    page.fill("#addressJa", "東京都架空区見本町1-2-3")
    page.fill("#buildingNameJa", "サンプルハイツ")
    page.fill("#roomNumber", "402")
    page.check("input[name=elevator][value=yes]", force=True)
    page.check("input[name=autoLock][value=yes]", force=True)
    if site:
        page.fill("#floor", site["floor"])
        page.select_option("#parking", site["parking"])
        page.fill("#parkingNote", site["parkingNote"])
        page.fill("#doorCode", site["doorCode"])
    page.select_option("#realEstatePick", "__direct__")
    page.fill("#kakaoId", kakao)
    page.fill("#phone", phone_no)
    page.select_option("#entryType", "working_holiday")
    page.select_option("#serviceType", "fighting_rental")
    page.check("input[name=bicycle][value=no]", force=True)
    page.check("input[name=wantsDiscount][value=no]", force=True)
    page.check("input[name=wantsUpgrade][value=no]", force=True)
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


def open_admin(a, name, wait=".estimate-panel"):
    a.goto(f"{BASE}/admin")
    a.click(f"table.apps a:text('{name}')")
    a.wait_for_selector(wait)


def send_estimate(a, name):
    open_admin(a, name)
    while a.locator(".estimate-rows .check-flag input").count():
        a.locator(".estimate-rows .check-flag input").first.click()
    a.click(".estimate-form button.primary")
    a.wait_for_selector(".estimate-panel .banner-ok")


def agree(page, link):
    page.goto(link)
    page.reload()
    page.wait_for_selector("text=이 견적에 동의합니다")
    page.click("text=이 견적에 동의합니다")
    page.wait_for_selector(".estimate-agreed")


def notices(a):
    return a.eval_on_selector_all(".notices textarea", "els => els.map(e => e.value)")


def cal_text(a):
    a.goto(f"{BASE}/admin/calendar")
    return a.locator("main").text_content() or ""


with sync_playwright() as p:
    browser = p.chromium.launch(executable_path="/usr/bin/google-chrome", headless=True)

    def phone(ip, w=390):
        return browser.new_context(viewport={"width": w, "height": 844}, device_scale_factor=2, locale="ko-KR", extra_http_headers={"X-Forwarded-For": ip})

    def pc(ip):
        return browser.new_context(viewport={"width": 1280, "height": 900}, locale="ko-KR", extra_http_headers={"X-Forwarded-For": ip})

    a = pc("192.0.2.200").new_page()
    a.goto(f"{BASE}/admin/login")
    a.fill("#username", USER)
    a.fill("#password", PASS)
    a.click("button[type=submit]")
    a.wait_for_url(f"{BASE}/admin")

    if MODE == "seed-legacy":
        # 이 브랜치 전의 빌드: 대표의 승인 = 확정. 하나는 입금 대기, 하나는 입금 확인·납품까지
        out = {}
        for i, (name, kakao) in enumerate([("가상 예전확정", "legacy_confirm_1"), ("가상 예전납품", "legacy_confirm_2")]):
            c = phone(f"192.0.2.{210 + i}").new_page()
            link = apply(c, name, kakao)
            send_estimate(a, name)
            agree(c, link)
            open_admin(a, name, ".approve")
            a.locator(".approve .cand-pick button:not([disabled])").first.click()
            a.click(".approve button.primary")
            a.wait_for_selector(".flow")
            if i == 1:
                a.fill("#pay-amount", a.input_value("#pay-amount"))
                a.click(".pay-form button.primary")
                a.wait_for_selector(".flow button:has-text('납품 완료')")
                a.click(".flow button:has-text('납품 완료')")
                a.wait_for_selector(".flow button:has-text('거래 완료')")
            out[name] = link
        with open(LEGACY_FILE, "w") as f:
            json.dump(out, f, ensure_ascii=False)
        check("예전 신청을 만들었다 (승인 → 입금 대기 / 납품 완료)", len(out) == 2)
        browser.close()
        failed = [n for n, ok in results if not ok]
        print(f"\n{len(results) - len(failed)}/{len(results)} passed")
        sys.exit(1 if failed else 0)

    # ── 1. 신청 → 견적 → 동의 → 대표가 후보를 골라 '확정 요청'
    c = phone("192.0.2.201").new_page()
    link = apply(c, "가상 확정손님", "confirm_demo_1", site=SITE)
    shot(c, "cf_00_apply_site_info_phone.png")
    send_estimate(a, "가상 확정손님")
    agree(c, link)
    open_admin(a, "가상 확정손님", ".approve")
    check("고르기 칸: 버튼 이름 '이 날로 고객에게 확정 요청'", "이 날로 고객에게 확정 요청" in (a.locator(".approve button.primary").text_content() or ""))
    a.locator(".approve .cand-pick button:not([disabled])").first.click()
    a.click(".approve button.primary")
    a.wait_for_selector(".status-pill.st-proposed")
    check("고른 뒤: 상태 '고객 확정 대기', 캘린더 '일정 없음'", a.locator(".status-pill.st-proposed").count() == 1 and a.locator(".cal.cal-none").count() == 1)
    check("고른 뒤: '고객 확정 대기' 띠", "고객 확정 대기" in (a.locator(".proposal-state").text_content() or ""))
    nts = notices(a)
    check("고른 뒤: 안내 문구는 '배송일 확인 요청' 한 통 (계좌 없음, 수수료 한 줄)", len(nts) == 1 and "[이 일정으로 확정합니다]" in nts[0] and "취소 수수료 20,000엔 (세금 별도)" in nts[0] and "계좌" not in nts[0], str(nts)[:200])
    check("2차: 카톡 문구에 현관 비밀번호가 없다", all("4321#" not in t for t in nts))
    save_text("notice_date_proposal.txt", nts[0] if nts else "")
    check("고른 뒤: 입금 칸(입금 확인 버튼) 없음", a.locator(".pay-form").count() == 0)
    cal0 = cal_text(a)
    check("고객 확정 전: 캘린더에 들어가지 않는다", "가상 확정손님" not in cal0 and "confirm_demo_1" not in cal0, cal0[:200])

    # ── 2. 고객 /my (스마트폰): 조건을 읽고 체크해야 누를 수 있다
    c.goto(link)
    c.reload()
    c.wait_for_selector(".confirm-card")
    card = c.locator(".confirm-card").text_content() or ""
    check("/my: '배송일 확인 요청' · 날짜 · 조건 첫 줄 20,000엔 (세금 별도)", "배송일 확인 요청" in (c.locator(".status-card").text_content() or "") and "확정 후 고객 사정으로 취소: 취소 수수료 20,000엔 (세금 별도)" in card)
    check("2차: 입금 후 취소의 환불 문구가 조건에 보인다", "입금하신 금액에서 취소 수수료(세금 포함)를 뺀 나머지를 돌려 드립니다" in card)
    check("/my: 동의 체크 전에는 버튼이 꺼져 있다", c.locator(".confirm-go").is_disabled())
    check("/my(390px): 옆으로 밀리지 않는다", no_overflow(c))
    c.locator(".confirm-card").scroll_into_view_if_needed()
    shot(c, "cf_01_my_confirm_phone.png")
    # 막음을 걷어 체크 없이 눌러도 서버가 거절 (server action 에 agreed=false)
    c.evaluate("() => { const b = document.querySelector('.confirm-go'); b.disabled = false; }")
    c.evaluate("() => document.querySelector('.confirm-go').click()")
    c.wait_for_timeout(1500)
    c.reload()
    c.wait_for_selector(".status-card")
    check("체크 없이 보낸 확정은 서버가 거절 (여전히 확인 요청)", c.locator(".confirm-card").count() == 1 and "배송일 확인 요청" in (c.locator(".status-card").text_content() or ""))
    c.check("input[name=confirmTermsAgree]", force=True)
    check("/my: 체크하면 버튼이 켜진다", not c.locator(".confirm-go").is_disabled())
    shot(c, "cf_02_my_confirm_checked_phone.png", full=False)
    c.click(".confirm-go")
    c.wait_for_selector(".confirm-card", state="detached")
    c.wait_for_selector(".pay-card")
    check("확정 → /my: 입금 대기 · 확정한 날", "입금 대기" in (c.locator(".status-card").text_content() or ""))
    check("확정 → /my: 동의한 조건을 다시 볼 수 있다", c.locator(".agreed-terms").count() == 1)
    shot(c, "cf_03_my_confirmed_phone.png")

    # ── 3. 대표: 입금 대기 · 캘린더 · 안내 문구 한 통 · 기록
    open_admin(a, "가상 확정손님", ".flow")
    check("확정 → 관리: 입금 대기 · 캘린더 등록됨", "입금 대기" in (a.locator(".detail-head").text_content() or "") and a.locator(".cal.cal-ok").count() == 1)
    main = a.locator("main").text_content() or ""
    check("관리: 기록에 '고른 날 → 고객 확정 (조건 동의)'", "대표가 배송일을 골라 고객에게 확정 요청" in main and "고객이 배송일을 확정 (취소·변경 조건 동의)" in main)
    check("관리: ③ 취소·변경 조건 (확정) 의 판·문구", "terms-v1-" in main and "취소 수수료 20,000엔" in main)
    nts = notices(a)
    check("안내 문구: '배송일 확정·입금 안내' 한 통 (입금·일본 은행 소제목)", len(nts) == 1 and "■ 입금" in nts[0] and "■ 일본의 은행에서" in nts[0], str(nts)[:200])
    save_text("notice_payment_request.txt", nts[0] if nts else "")
    cal = cal_text(a)
    title = a.locator(".cal-list li:has-text('가상 확정손님') .cal-title").first.text_content() or ""
    check("2차: 캘린더 제목에 이름·지역", title.startswith("[미입금] 입주 배송 #") and title.endswith(" · 가상 확정손님 · 架空区") and len(title) <= 80, title)
    save_text("calendar_title.txt", title)
    for s in ["층: 3", "현관 비밀번호: 4321#", "주차: 근처 유료 주차장 · 건물 앞 10분 OK (가상)"]:
        check(f"2차 캘린더 설명: {s}", s in cal, cal[:300])
    for s in ["[미입금]", "이름: 가상 확정손님", "전화: 090-0000-0000", "카카오톡 ID: confirm_demo_1", "東京都架空区見本町1-2-3", "サンプルハイツ 402", "엘리베이터: 있음", "오토록: 있음", "■ 회수 예정:", "입금: 대기", "■ 신청 CC", "/admin/"]:
        check(f"캘린더 설명: {s}", s in cal, cal[:300])
    desc = a.locator(".cal-list li:has-text('가상 확정손님') .cal-desc").first.text_content() or ""
    save_text("calendar_description.txt", desc)
    shot(a, "cf_04_admin_calendar_pc.png")

    # 계좌·해외 송금(가상)을 넣으면 한 통에 소제목으로
    a.goto(f"{BASE}/admin/settings")
    for k, v in {"bankName": "가상은행", "branch": "본점", "accountType": "普通", "accountNumber": "7654321", "holder": "カソウ",
                 "bankNameEn": "SAMPLE BANK, LTD.", "swift": "SMPLJPJT", "branchCode": "999", "holderEn": "SAMPLE CO., LTD."}.items():
        a.fill(f"#bank-{k}", v)
    a.click(".bank-form button.primary")
    a.wait_for_selector(".bank-form .banner-ok")
    open_admin(a, "가상 확정손님", ".flow")
    nts = notices(a)
    check("안내 문구(해외 송금 있음): 여전히 한 통, 해외 소제목이 같은 통에", len(nts) == 1 and "■ 해외(한국 등)의 은행에서" in nts[0] and "SWIFT (BIC): SMPLJPJT" in nts[0] and len(nts[0]) <= 1000, str(len(nts[0]) if nts else 0))
    save_text("notice_payment_request_overseas.txt", nts[0] if nts else "")
    a.locator(".notices").scroll_into_view_if_needed()
    shot(a, "cf_05_admin_notice_one_pc.png", full=False)

    # ── 4. 후보 밖의 날 → 고객이 다른 날 요청 → 대표가 다시 고름 → 확정
    c2 = phone("192.0.2.202").new_page()
    link2 = apply(c2, "가상 후보밖손님", "confirm_demo_2", phone_no="")
    send_estimate(a, "가상 후보밖손님")
    agree(c2, link2)
    open_admin(a, "가상 후보밖손님", ".approve")
    outside = (start + timedelta(days=6)).isoformat()
    a.fill("#deliveryDate", outside)
    a.check("input[name=timeSlotId][value=pm]", force=True)
    a.wait_for_selector(".fit-note")
    check("관리: 후보 밖의 날이면 표시", "후보일이 아닌 날" in (a.locator(".fit-note").text_content() or ""))
    shot(a, "cf_06_admin_outside_pc.png")
    a.click(".approve button.primary")
    a.wait_for_selector(".status-pill.st-proposed")
    check("관리 띠: '고객의 후보일이 아닌 날'", "고객의 후보일이 아닌 날" in (a.locator(".proposal-state").text_content() or ""))
    nts = notices(a)
    check("안내 문구: '고르신 후보일이 아닌 날입니다'", len(nts) == 1 and "고르신 후보일이 아닌 날입니다" in nts[0])
    c2.goto(link2)
    c2.reload()
    c2.wait_for_selector(".confirm-card")
    check("/my: 후보 밖의 날 표시", "고르신 후보일이 아닌 날입니다" in (c2.locator(".confirm-card").text_content() or ""))
    shot(c2, "cf_07_my_outside_phone.png")
    c2.click("text=이 날은 어려워요 (다른 날 요청)")
    check("다른 날 요청: 글이 비면 보낼 수 없다", c2.locator(".decline-box button").is_disabled())
    c2.fill("#decline-msg", "그날은 학교가 있어요. 주말 오후면 좋겠습니다 (가상)")
    shot(c2, "cf_08_my_decline_phone.png", full=False)
    c2.click(".decline-box button")
    c2.wait_for_selector("text=다른 날을 요청하셨습니다")
    check("/my: '다른 날 조정 중'", "다른 날 조정 중" in (c2.locator(".status-card").text_content() or ""))
    open_admin(a, "가상 후보밖손님", ".approve")
    check("관리: '고객이 다른 날 희망' · 고객의 글", a.locator(".status-pill.st-declined").count() == 1 and "주말 오후면" in (a.locator(".proposal-state").text_content() or ""))
    check("관리: 다른 날 요청 뒤에는 안내 문구가 없다", len(notices(a)) == 0)
    shot(a, "cf_09_admin_declined_pc.png")
    a.locator(".approve .cand-pick button:not([disabled])").last.click()
    a.click(".approve button.primary")
    a.wait_for_selector(".status-pill.st-proposed")
    c2.goto(link2)
    c2.reload()
    c2.wait_for_selector(".confirm-card")
    check("다시 고른 날: 후보 그대로라 표시 없음, 확정 칸 다시", c2.locator(".fit-note").count() == 0 and c2.locator(".confirm-go").count() == 1)
    c2.check("input[name=confirmTermsAgree]", force=True)
    c2.click(".confirm-go")
    c2.wait_for_selector(".pay-card")
    check("다시 고른 날 확정 → 입금 대기", "입금 대기" in (c2.locator(".status-card").text_content() or ""))

    # ── 5. 확정 뒤 대표가 날을 바꾸면 다시 고객 확정
    open_admin(a, "가상 확정손님", ".flow")
    before = cal_text(a)
    open_admin(a, "가상 확정손님", ".flow")
    a.click(".reschedule-box summary")
    new_day = (start + timedelta(days=5)).isoformat()
    a.fill(".reschedule-box #deliveryDate", new_day)
    a.check(".reschedule-box input[name=timeSlotId][value=am]", force=True)
    a.click(".reschedule-box button.primary")
    a.wait_for_selector(".proposal-state")
    check("날 바꾸기: 상태는 그대로 입금 대기 · '고객 확정 대기' 띠", "입금 대기" in (a.locator(".detail-head").text_content() or "") and new_day in (a.locator(".proposal-state").text_content() or ""))
    nts = notices(a)
    check("날 바꾸기: 안내 문구는 '배송일 확인 요청' (지금 날은 그대로)", len(nts) == 1 and "바꾸고 싶습니다" in nts[0] and "그대로입니다" in nts[0])
    cal = cal_text(a)
    check("날 바꾸기: 고객 확정 전에는 캘린더 날짜 그대로 · 설명에 '제안 중'", f"※ 날짜 변경을 고객에게 제안 중: {new_day}" in cal)
    c.goto(link)
    c.reload()
    c.wait_for_selector(".confirm-card")
    check("/my: '바뀐 배송일 확인' + 지금 날 그대로 안내", "바뀐 배송일 확인" in (c.locator(".confirm-card").text_content() or "") and "그대로입니다" in (c.locator(".confirm-card").text_content() or ""))
    shot(c, "cf_10_my_reschedule_phone.png")
    c.check("input[name=confirmTermsAgree]", force=True)
    c.click(".confirm-go")
    c.wait_for_selector(".confirm-card", state="detached")
    cal = cal_text(a)
    check("다시 확정 → 캘린더가 새 날로, '제안 중' 걷힘", new_day in cal and "제안 중" not in cal)

    # ── 6. 확정 후 취소 → 20,000엔
    c.goto(link)
    c.reload()
    c.wait_for_selector(".status-card")
    c.click("text=취소 요청하기")
    check("취소 요청 확인: 동의한 20,000엔 안내", "20,000엔" in (c.locator(".confirm").text_content() or ""))
    shot(c, "cf_11_my_cancel_fee_phone.png", full=False)
    c.click("text=네, 취소를 요청합니다")
    c.wait_for_selector("text=취소 요청 확인 중")
    open_admin(a, "가상 확정손님", ".cancel-req")
    check("취소 승인 칸: 동의한 20,000엔 (세금 별도) → 세금 포함 22,000 이 들어 있다", a.input_value("#feeAmount") == "22000" and "20,000엔 (세금 별도)" in (a.locator(".cancel-req").text_content() or ""), a.input_value("#feeAmount"))
    shot(a, "cf_12_admin_cancel_fee_pc.png")
    a.click(".cancel-req button.danger")
    a.wait_for_selector(".status-pill.st-cancelled")
    nts = notices(a)
    check("취소 확정: 안내 문구에 '취소 수수료: 22,000엔' (세금 포함)", len(nts) == 1 and "취소 수수료: 22,000엔" in nts[0])

    # ── 7. 설정: 조건의 수수료·문구
    a.goto(f"{BASE}/admin/settings")
    check("설정: 수수료 칸 20000 · 지금의 조건이 보인다", a.input_value("#cancelFeeYen") == "20000" and "확정 후 고객 사정으로 취소: 취소 수수료 20,000엔" in (a.locator(".terms-preview").text_content() or ""))
    a.fill("#cancelFeeYen", "abc")
    # 브라우저 쪽 막음(pattern)을 걷어 서버의 검사를 본다
    a.evaluate("() => document.querySelector('#cancelFeeYen').removeAttribute('pattern')")
    a.click(".terms-form button.primary")
    a.wait_for_selector(".terms-form .banner-error")
    check("설정: 숫자가 아니면 저장 안 됨", "정수" in (a.locator(".terms-form .banner-error").text_content() or ""))
    a.fill("#cancelFeeYen", "20,000")
    a.fill("#termsLines", a.input_value("#termsLines") + "\n가상 조건: 시험으로 더한 줄")
    a.click(".terms-form button.primary")
    a.wait_for_selector(".terms-form .banner-ok")
    a.reload()
    check("설정: 더한 줄이 지금의 조건에", "가상 조건: 시험으로 더한 줄" in (a.locator(".terms-preview").text_content() or ""))
    shot(a, "cf_13_admin_terms_settings_pc.png")

    # ── 7b. 2차: 배송 현장 정보 (/my 수정·관리 상세), 현관 비밀번호는 기록에 값이 없다, 회수일
    # 회수일 (확정된 신청에서)
    open_admin(a, "가상 후보밖손님", ".pickup-panel")
    est = a.locator(".pickup-panel .hint").first.text_content() or ""
    check("2차 회수일: 넣기 전에는 어림이 보인다 (또는 확정 전 안내)", "어림" in est or "확정되면" in est, est)
    pick_day = (start + timedelta(days=370)).isoformat()
    a.fill("#pickupDate", pick_day)
    a.click(".pickup-panel button.primary")
    a.wait_for_selector(".pickup-panel .banner-ok, .pickup-panel .banner-error")
    check("2차 회수일 저장", a.locator(".pickup-panel .banner-ok").count() == 1, a.locator(".pickup-panel").text_content() or "")
    cal = cal_text(a)
    check("2차 회수일: 캘린더 설명에 '■ 회수일: …'", f"■ 회수일: {pick_day}" in cal , cal[:300])
    c2.goto(link2)
    c2.reload()
    c2.wait_for_selector(".status-card")
    check("2차 회수일: /my 에 보인다 (확정된 신청)", pick_day in (c2.locator(".status-card").text_content() or ""))
    shot(c2, "cf_16_my_pickup_phone.png", full=False)
    c2.goto(link2)
    c2.reload()
    c2.wait_for_selector(".status-card")
    c2.click("button:has-text('신청 내용 바꾸기')")
    c2.wait_for_selector("#floor")
    check("2차 /my 수정: 층·주차·현관 비밀번호 칸 (예전 값은 비어 있음)", c2.input_value("#floor") == "" and c2.input_value("#doorCode") == "" and c2.locator("#parking").count() == 1)
    c2.fill("#floor", "B1")
    c2.fill("#doorCode", "7777*")
    c2.select_option("#parking", "no")
    c2.check("input[name=privacyConsent]", force=True)
    c2.check("input[name=calendarConsent]", force=True)
    c2.locator(".site-info").scroll_into_view_if_needed()
    shot(c2, "cf_14_my_edit_site_info_phone.png", full=False)
    c2.click("button.primary >> text=바꾼 내용 저장")
    c2.wait_for_selector(".banner-ok")
    open_admin(a, "가상 후보밖손님", ".sheet")
    main = a.locator("main").text_content() or ""
    check("2차 관리 상세: 층 B1 · 현관 비밀번호 · 주차", "B1" in main and "7777*" in (a.locator(".door-code").text_content() or "") and "세울 곳 없음" in main)
    check("2차 관리 기록: 현관 비밀번호의 값은 남지 않는다 (*** 만)", "7777*" not in (a.locator(".history").text_content() or ""))
    check("2차 관리: 카톡 문구에 현관 비밀번호가 없다", all("7777*" not in t for t in notices(a)))
    shot(a, "cf_15_admin_site_info_pc.png")

    # ── 8. 예전 신청
    if os.path.exists(LEGACY_FILE):
        legacy = json.load(open(LEGACY_FILE))
        open_admin(a, "가상 예전확정", ".flow")
        check("예전 신청(승인됨): 그대로 입금 대기 · 고객 확정 띠 없음", "입금 대기" in (a.locator(".detail-head").text_content() or "") and a.locator(".proposal-state").count() == 0)
        check("예전 신청: ③ 은 '대표가 승인한 신청: 확정으로 봅니다'", "확정으로 봅니다" in (a.locator("main").text_content() or ""))
        titles = a.eval_on_selector_all(".cal-list .cal-title", "els => els.map(e => e.textContent)") if a.url.endswith("/admin/calendar") else []
        if not titles:
            cal_text(a)
            titles = a.eval_on_selector_all(".cal-list .cal-title", "els => els.map(e => e.textContent)")
        plain = [t for t in titles if " · " not in t]
        check("2차 예전 신청(② v1): 캘린더 제목에 이름·지역이 없다", len(plain) >= 1 and all("가상 예전" not in t for t in titles), str(titles))
        m = phone("192.0.2.215").new_page()
        m.goto(legacy["가상 예전확정"])
        m.wait_for_selector(".status-card")
        check("예전 신청 /my: 확정 칸 없이 입금 대기", m.locator(".confirm-card").count() == 0 and "입금 대기" in (m.locator(".status-card").text_content() or ""))
        m.click("text=취소 요청하기")
        check("예전 신청 취소: 금액은 대표가 연락 (동의한 금액 없음)", "대표가 따로 연락" in (m.locator(".confirm").text_content() or ""))
        m.click("text=네, 취소를 요청합니다")
        m.wait_for_selector("text=취소 요청 확인 중")
        open_admin(a, "가상 예전확정", ".cancel-req")
        check("예전 신청 취소 승인 칸: 수수료는 비어 있다 (대표가 정한다)", a.input_value("#feeAmount") == "")
        open_admin(a, "가상 예전납품", ".flow")
        check("예전 신청(납품 완료): 그대로", "납품 완료" in (a.locator(".detail-head").text_content() or ""))
        a.click(".flow button:has-text('거래 완료')")
        a.wait_for_selector(".status-pill:text('거래 완료')")
        check("예전 신청(납품 완료) → 거래 완료로 할 수 있다", a.locator(".status-pill:text('거래 완료')").count() == 1)
    else:
        print("SKIP 예전 신청 (seed-legacy 를 먼저 돌리지 않음)")

    browser.close()

failed = [n for n, ok in results if not ok]
print(f"\n{len(results) - len(failed)}/{len(results)} passed")
sys.exit(1 if failed else 0)
