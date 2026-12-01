"""① 개인정보 동의 문구(Google 스프레드시트를 더한 판)가 /apply 와 /my 에 나오는지 확인하고 찍는다. 가상 값만 쓴다.

사용: 서버를 새 DATA_DIR 로 띄운 뒤 (TRUSTED_PROXY_HOPS=1)
  BASE=http://127.0.0.1:3471 python3 scripts/consent_shots.py screenshots/consent-sheet
"""
import os
import sys
from datetime import date, timedelta

from playwright.sync_api import sync_playwright

BASE = os.environ.get("BASE", "http://127.0.0.1:3471")
OUT = sys.argv[1] if len(sys.argv) > 1 else "screenshots/consent-sheet"
os.makedirs(OUT, exist_ok=True)
start = date.today() + timedelta(days=5)
results = []
SHEET_LINE = "Google LLC(미국)의 Google 스프레드시트"
SHARE_LINE = "대표와 신청 관리 프로그램(서비스 계정)에만 공유"
KAKAO_LINE = "카카오 채널 식별값(상담 연결용)"


def check(name, cond, detail=""):
    results.append((name, bool(cond)))
    print(("PASS " if cond else "FAIL ") + name + (f"  ({detail})" if detail and not cond else ""))


def open_privacy(page):
    det = page.locator("details.consent-doc").first
    det.locator("summary").click()
    sec = det.locator("section", has_text="4. 보관·처리하는 곳")
    sec.scroll_into_view_if_needed()
    page.evaluate("window.scrollBy(0, -140)")
    return det.text_content() or ""


with sync_playwright() as p:
    browser = p.chromium.launch(executable_path="/usr/bin/google-chrome", headless=True)
    phone = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, locale="ko-KR", extra_http_headers={"X-Forwarded-For": "203.0.113.5"})
    pc = browser.new_context(viewport={"width": 1280, "height": 900}, locale="ko-KR", extra_http_headers={"X-Forwarded-For": "203.0.113.6"})

    # /apply (스마트폰·PC)
    c = phone.new_page()
    c.goto(f"{BASE}/apply")
    body = open_privacy(c)
    check("/apply: ① 에 Google 스프레드시트", SHEET_LINE in body and SHARE_LINE in body, body[:200])
    check("/apply: ① 의 판은 v3 (feat/kakao-flow)", c.input_value("input[name=consentPrivacyVersion]").startswith("privacy-v3-"))
    check("/apply: ① 에 카카오 채널 식별값(상담 연결용)", KAKAO_LINE in (c.locator("details.consent-doc").first.text_content() or ""))
    c.screenshot(path=os.path.join(OUT, "c1_apply_privacy_sheet_phone.png"))
    w = pc.new_page()
    w.goto(f"{BASE}/apply")
    open_privacy(w)
    w.screenshot(path=os.path.join(OUT, "c2_apply_privacy_sheet_pc.png"))

    # 신청 하나 → /my 의 고치기 화면에서도 같은 문구 (동의는 고칠 때마다 다시 받는다)
    c.goto(f"{BASE}/apply")
    c.fill("#moveInDate", start.isoformat())
    c.fill("#name", "가상 동의고객")
    c.fill("#postalCode", "100-0000")
    c.fill("#addressJa", "東京都架空区見本町7-8-9")
    c.fill("#buildingNameJa", "サンプルコート")
    c.fill("#roomNumber", "101")
    c.check("input[name=elevator][value=no]", force=True)
    c.check("input[name=autoLock][value=yes]", force=True)
    c.select_option("#realEstatePick", "__direct__")
    c.fill("#kakaoId", "demo_user_88")
    c.select_option("#entryType", "working_holiday")
    c.select_option("#serviceType", "fighting_rental")
    c.check("input[name=bicycle][value=no]", force=True)
    c.check("input[name=wantsDiscount][value=no]", force=True)
    c.check("input[name=wantsUpgrade][value=no]", force=True)
    c.check("input[name=rentalTerm][value='1y']", force=True)
    c.fill("#rangeStart", start.isoformat())
    c.fill("#rangeEnd", (start + timedelta(days=7)).isoformat())
    c.wait_for_selector(".cal-day")
    c.locator(".cal-day:not([disabled])").nth(1).click()
    c.check("input[name=privacyConsent]", force=True)
    c.check("input[name=calendarConsent]", force=True)
    c.click("form button.primary")
    c.wait_for_selector(".done")
    link = c.input_value(".secret input")
    c.goto(link)
    c.wait_for_selector(".status-card")
    c.click("button:has-text('신청 내용 바꾸기')")
    c.wait_for_selector("details.consent-doc")
    body = open_privacy(c)
    check("/my 고치기: ① 에 Google 스프레드시트", SHEET_LINE in body and SHARE_LINE in body, body[:200])
    check("/my 고치기: ① 에 카카오 채널 식별값", KAKAO_LINE in body)
    check("/my 고치기: 동의 체크는 비어 있음 (다시 받음)", not c.is_checked("input[name=privacyConsent]"))
    c.screenshot(path=os.path.join(OUT, "c3_my_edit_privacy_sheet_phone.png"))

    browser.close()

failed = [n for n, ok in results if not ok]
print(f"\n{len(results) - len(failed)}/{len(results)} passed")
sys.exit(1 if failed else 0)
