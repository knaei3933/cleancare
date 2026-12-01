"""feat/kakao-flow 의 e2e: 카카오 '신청하기' → 신청서 → 견적 → 카카오에서 동의 → 배송일 확정 → 입금 대기 → 입금 확인 → 납품 완료 → 거래 완료.
관리 화면은 스마트폰 폭(375px)으로 연다 (옆으로 밀리지 않는지, 누르기 쉬운지, 복사 버튼). 가상 값만 쓴다.

사용:
  이 브랜치의 빌드를 새 DATA_DIR 로, ESTIMATE_REQUIRED=on · CALENDAR_PROVIDER=fake · POSTAL_PROVIDER=fake · TRUSTED_PROXY_HOPS=1 ·
  KAKAO_SKILL_ENABLED=true · KAKAO_SKILL_SECRET · KAKAO_LINK_KEY · APP_BASE_URL=https://apply.example.jp 로 띄운 뒤
  BASE=... ADMIN_USER=owner ADMIN_PASS=... SKILL_SECRET=... python3 scripts/e2e_kakao_flow.py <out-dir>
  (선택) 예전 신청 (① 동의 v2, 카카오 채널 식별값 전): v3 전의 빌드(feat/term-capup cb714c7)를 같은 DATA_DIR 로 띄워
  BASE=... python3 scripts/e2e_kakao_flow.py seed-legacy <out-dir>  → <out-dir>/legacy-link.txt  (본 시험이 그 신청으로 '새 판에 동의한 뒤 잇기'를 본다)
  (APP_BASE_URL 의 https://apply.example.jp 는 카드·문구의 링크에만 쓰이고, 시험은 그 뒤를 BASE 로 바꿔 연다)
실패가 하나라도 있으면 종료 코드 1.
"""
import json
import os
import re
import sys
import urllib.request
from datetime import date, timedelta

from playwright.sync_api import sync_playwright

from confirm_step import admin_proposed, customer_confirm

BASE = os.environ.get("BASE", "http://127.0.0.1:3471")
USER = os.environ.get("ADMIN_USER", "")
PASS = os.environ.get("ADMIN_PASS", "")
SECRET = os.environ.get("SKILL_SECRET", "")
MODE = "seed-legacy" if len(sys.argv) > 1 and sys.argv[1] == "seed-legacy" else "run"
ARGS = sys.argv[2:] if MODE == "seed-legacy" else sys.argv[1:]
OUT = ARGS[0] if ARGS else "screenshots/kakao-flow"
os.makedirs(OUT, exist_ok=True)
LEGACY_FILE = os.path.join(OUT, "legacy-link.txt")
FAKE_ORIGIN = "https://apply.example.jp"

start = date.today() + timedelta(days=5)
end = start + timedelta(days=7)
results = []


def check(name, cond, detail=""):
    results.append((name, bool(cond)))
    print(("PASS " if cond else "FAIL ") + name + (f"  ({detail})" if detail and not cond else ""))


def shot(page, name, full=True):
    page.screenshot(path=os.path.join(OUT, name), full_page=full)


def skill(path, user, extra=None, params=None, utterance=""):
    """카카오 오픈빌더의 스킬 호출 흉내 (合言葉 헤더 + 몸). 가상의 사용자 키"""
    body = {
        "bot": {"id": "e2e-bot"},
        "userRequest": {"utterance": utterance, "user": {"id": user, "properties": {"plusfriendUserKey": "pf-" + user}}},
        "action": {"params": params or {}, "clientExtra": extra or {}},
    }
    req = urllib.request.Request(BASE + path, data=json.dumps(body).encode(), method="POST",
                                 headers={"content-type": "application/json", "x-cleancare-skill-secret": SECRET, "x-forwarded-for": "198.51.100.9"})
    with urllib.request.urlopen(req, timeout=15) as r:
        return r.status, json.loads(r.read().decode())


def local(url):
    return url.replace(FAKE_ORIGIN, BASE)


def no_overflow(page):
    return page.evaluate("() => document.documentElement.scrollWidth <= window.innerWidth + 1")


def fill(page, name):
    page.fill("#moveInDate", start.isoformat())
    page.fill("#name", name)
    page.fill("#postalCode", "100-0000")
    page.fill("#addressJa", "東京都架空区見本町7-8-9")
    page.fill("#buildingNameJa", "サンプルコーポ")
    page.fill("#roomNumber", "301")
    page.check("input[name=elevator][value=yes]", force=True)
    page.check("input[name=autoLock][value=unknown]", force=True)
    page.select_option("#realEstatePick", "__direct__")
    page.fill("#kakaoId", "flow_demo_user")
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
    page.check("input[name=privacyConsent]", force=True)
    page.check("input[name=calendarConsent]", force=True)


def texts(j):
    return json.dumps(j, ensure_ascii=False)


with sync_playwright() as p:
    browser = p.chromium.launch(executable_path="/usr/bin/google-chrome", headless=True)

    def phone(ip, w=390):
        ctx = browser.new_context(viewport={"width": w, "height": 812}, device_scale_factor=2, locale="ko-KR", extra_http_headers={"X-Forwarded-For": ip}, has_touch=True, is_mobile=True)
        ctx.grant_permissions(["clipboard-read", "clipboard-write"], origin=BASE)
        return ctx

    if MODE == "seed-legacy":
        s0 = phone("192.0.2.80").new_page()
        s0.goto(f"{BASE}/apply")
        fill(s0, "가상 예전동의손님")
        s0.click("form button.primary")
        s0.wait_for_selector(".done")
        with open(LEGACY_FILE, "w") as f:
            f.write(s0.input_value(".secret input"))
        print("seeded legacy application")
        browser.close()
        sys.exit(0)

    # ── 0. 카카오: 아직 이어진 신청 없음 → '신청하기' 카드 (한 번용 신청서 링크)
    st, j = skill("/api/kakao/account?op=my", "e2e-user-A")
    check("카카오 [내 신청]: 이어진 신청이 없으면 안내 + [신청하기]·[신청 연결]", st == 200 and "이어진 신청이 없습니다" in texts(j) and "신청 연결" in texts(j))
    st, j = skill("/api/kakao/account?op=apply", "e2e-user-A")
    url = j["template"]["outputs"][0]["textCard"]["buttons"][0]["webLinkUrl"]
    check("카카오 [신청하기]: 신청서 링크 (#k=, 43자)", re.match(r"^https://apply\.example\.jp/apply#k=[A-Za-z0-9_-]{43}$", url) is not None, url[:40])

    # ── 1. 고객: 그 링크로 신청 (스마트폰)
    c = phone("192.0.2.71").new_page()
    c.goto(local(url))
    fill(c, "가상 흐름손님")
    c.click("form button.primary")
    c.wait_for_selector(".done")
    done = c.locator(".done").text_content() or ""
    ref = re.search(r"CC[0-9A-Z]{6}", done)
    ref = ref.group(0) if ref else ""
    check("신청 완료: 신청 번호(CC+6자)와 '카카오톡과 이었습니다'", ref != "" and "카카오톡과 이었습니다" in done, done[:200])
    my_link = c.input_value(".secret input")
    shot(c, "kf_01_phone_apply_done.png")
    # 같은 링크로 한 번 더 → 잇지 않는다
    c2 = phone("192.0.2.72").new_page()
    c2.goto(local(url))
    fill(c2, "가상 두번째손님")
    c2.click("form button.primary")
    c2.wait_for_selector(".done")
    check("같은 신청서 링크로 두 번째 신청은 잇지 않는다 (한 번만)", "카카오톡과 이었습니다" not in (c2.locator(".done").text_content() or ""))

    st, j = skill("/api/kakao/account?op=my", "e2e-user-A")
    check("카카오 [내 신청]: 번호 · '견적 준비 중' (두 번째 신청은 없음)", ref in texts(j) and "견적 준비 중" in texts(j) and "가상 두번째손님" not in texts(j))
    st, j = skill("/api/kakao/account?op=my", "e2e-user-B")
    check("다른 카카오 사용자에게는 보이지 않는다", ref not in texts(j))

    # ── 2. 대표 (스마트폰 375px): 로그인 → 목록 → 상세 → 견적 보내기
    a = phone("192.0.2.70", w=375).new_page()
    a.goto(f"{BASE}/admin/login")
    a.fill("#username", USER)
    a.fill("#password", PASS)
    a.click("button[type=submit]")
    a.wait_for_url(f"{BASE}/admin")
    check("관리 목록(375px): 옆으로 밀리지 않는다", no_overflow(a))
    check("관리 목록: 신청 번호가 보인다", ref in (a.locator("table.apps").text_content() or ""))
    a.fill("#q", ref.lower())
    a.click(".search-row button")
    a.wait_for_load_state("networkidle")
    check("관리 목록: 번호로 찾기 (소문자도)", a.locator("table.apps tbody tr").count() == 1)
    shot(a, "kf_02_admin_list_phone.png")
    a.click("table.apps a:text('가상 흐름손님')")
    a.wait_for_selector(".estimate-panel")
    check("관리 상세(375px): 옆으로 밀리지 않는다", no_overflow(a))
    check("관리 상세: 번호 · 카카오 연결됨", ref in (a.locator(".detail-head").text_content() or "") and "카카오 연결됨" in (a.locator(".detail-head").text_content() or ""))
    while a.locator(".estimate-rows .check-flag input").count():
        a.locator(".estimate-rows .check-flag input").first.click()
    a.click(".estimate-form button.primary")
    a.wait_for_selector(".estimate-panel .banner-ok")
    check("견적을 보내면 '카톡 안내 문구를 복사' 라고 안내", "카톡 안내 문구" in (a.locator(".estimate-panel .banner-ok").text_content() or ""))
    a.reload()
    a.wait_for_selector(".notices")
    nt = a.locator(".notices textarea").first.input_value()
    check("안내 문구 '견적 발행': 번호 · 이름 첫 글자만 · 보기 링크(#v=)", nt.startswith(f"[클린케어] 신청 {ref} (가○○ 님)") and "가상 흐름손님" not in nt and "/my#v=" in nt and "#t=" not in nt, nt[:120])
    btn = a.locator(".notices .copy-btn").first.bounding_box()
    check("복사 버튼은 손가락 크기 (높이 44px 이상)", btn and btn["height"] >= 44, str(btn))
    a.locator(".notices .copy-btn").first.tap()
    a.wait_for_selector(".notices .copy-btn:has-text('복사했어요')")
    clip = a.evaluate("() => navigator.clipboard.readText()")
    check("복사 1번으로 클립보드에 문구", clip == nt, clip[:60])
    a.locator(".notices").scroll_into_view_if_needed()
    shot(a, "kf_03_admin_notice_estimate_phone.png", full=False)

    # ── 3. 카카오에서 견적 확인 → 동의 (가짜·옛 판은 거절)
    st, j = skill("/api/kakao/account?op=estimate", "e2e-user-A")
    qr = [q for q in j["template"].get("quickReplies", []) if q["label"] == "동의합니다"]
    check("카카오 [견적 확인]: 견적 카드 + [동의합니다] (extra: 번호·판)", len(qr) == 1 and qr[0].get("extra", {}).get("ref") == ref and "합계" in texts(j))
    extra = qr[0]["extra"] if qr else {}
    st, j = skill("/api/kakao/account?op=agree", "e2e-user-B", extra=extra)
    check("다른 사람이 같은 extra 로 동의 → 거절", "동의하셨습니다" not in texts(j))
    st, j = skill("/api/kakao/account?op=agree", "e2e-user-A", extra={"ref": ref, "ev": 99})
    check("옛(없는) 판으로 동의 → 거절", "견적이 바뀌었거나" in texts(j))
    st, j = skill("/api/kakao/account?op=agree", "e2e-user-A", utterance="동의합니다")
    check("버튼 없이 글로 '동의합니다' → 동의하지 않고 버튼을 다시", "버튼을 눌러" in texts(j))
    st, j = skill("/api/kakao/account?op=agree", "e2e-user-A", extra=extra)
    check("카카오에서 동의", "동의하셨습니다" in texts(j))

    # ── 4. 대표: 승인 (배송일 확정) → 입금 대기, 캘린더 [미입금]
    a.reload()
    a.wait_for_selector(".approve")
    check("동의 뒤 승인 버튼이 켜진다", not a.locator(".approve button.primary").is_disabled() or a.locator(".approve .cand-pick button").count() > 0)
    a.locator(".approve .cand-pick button:not([disabled])").first.tap()
    a.locator(".approve button.primary").tap()
    admin_proposed(a)
    nts = a.eval_on_selector_all(".notices textarea", "els => els.map(e => e.value)")
    check("고른 뒤: 안내 문구는 '배송일 확인 요청' 한 통 (보기 링크)", len(nts) == 1 and "[이 일정으로 확정합니다]" in nts[0] and "/my#v=" in nts[0], str(nts)[:200])
    customer_confirm(phone("192.0.2.79").new_page(), local(re.search(r"https?://\S+/my#v=\S+", nts[0]).group(0)) if nts else my_link)
    a.reload()
    a.wait_for_selector(".flow")
    check("승인 → 입금 대기 (입금·납품 칸)", "입금 대기" in (a.locator(".detail-head").text_content() or ""))
    check("입금 확인 전에는 '납품 완료' 버튼이 없다 (선불)", a.locator(".flow button:has-text('납품 완료')").count() == 0)
    nts = a.eval_on_selector_all(".notices textarea", "els => els.map(e => e.value)")
    check("안내 문구 '배송일 확정·입금 안내': 계좌가 비면 '계좌는 별도 안내', 입금자명 번호", any("계좌는 별도 안내" in t and f"입금자명: {ref} 성함" in t for t in nts))
    shot(a, "kf_04_admin_awaiting_phone.png")
    pc = browser.new_context(viewport={"width": 1280, "height": 900}, locale="ko-KR", storage_state=a.context.storage_state()).new_page()
    pc.goto(f"{BASE}/admin/calendar")
    check("캘린더 제목에 [미입금]", "[미입금]" in (pc.locator("main").text_content() or ""))

    # 계좌 넣기 (가상) → /my 에 계좌
    a.goto(f"{BASE}/admin/settings")
    check("설정(375px): 옆으로 밀리지 않는다", no_overflow(a))
    a.fill("#bank-bankName", "가상은행")
    a.fill("#bank-branch", "본점")
    a.fill("#bank-accountType", "普通")
    a.fill("#bank-accountNumber", "0000000")
    a.fill("#bank-holder", "カソウ")
    a.locator(".bank-form button").tap()
    a.wait_for_selector(".bank-form .banner-ok")
    shot(a, "kf_05_admin_bank_phone.png")

    m = phone("192.0.2.73").new_page()
    m.goto(my_link)
    m.wait_for_selector(".pay-card")
    pay = m.locator(".pay-card").text_content() or ""
    check("/my: 입금 대기 · 금액 · 기한 · 가상 계좌 · 입금자명", "입금 대기" in (m.locator(".status-card").text_content() or "") and "가상은행" in pay and ref in pay and "기한" in pay, pay[:200])
    check("/my(390px): 옆으로 밀리지 않는다", no_overflow(m))
    shot(m, "kf_06_my_awaiting.png")

    # ── 5. 입금 확인 (차액이면 메모 필수) → [미입금] 걷힘 → /my 잠김
    a.goto(f"{BASE}/admin?q={ref}")
    a.click("table.apps a:text('가상 흐름손님')")
    a.wait_for_selector(".pay-form")
    billed = a.input_value("#pay-amount")
    a.fill("#pay-amount", str(int(billed) - 500))
    check("차액이 있으면 화면에 차액과 '메모 필수'", "차액" in (a.locator(".pay-form").text_content() or ""))
    a.fill("#pay-note", "")
    a.evaluate("document.querySelector('#pay-note').removeAttribute('required')")
    a.locator(".pay-form button.primary").tap()
    a.wait_for_selector(".flow .banner-error")
    check("서버: 차액인데 메모가 없으면 거절", "메모" in (a.locator(".flow .banner-error").text_content() or ""))
    a.fill("#pay-amount", billed)
    a.locator(".pay-form button.primary").tap()
    a.wait_for_selector(".flow .banner-ok")
    a.reload()
    a.wait_for_selector(".flow")
    check("입금 확인 → '입금 확인 · 배송 대기', 납품 완료 버튼", "입금 확인" in (a.locator(".detail-head").text_content() or "") and a.locator(".flow button:has-text('납품 완료')").count() == 1)
    pc.goto(f"{BASE}/admin/calendar")
    check("캘린더의 [미입금] 이 걷혔다", "[미입금]" not in (pc.locator("main").text_content() or ""))
    shot(a, "kf_07_admin_paid_phone.png")
    m.reload()
    m.wait_for_selector(".status-card")
    check("/my: 입금 확인 뒤에는 '신청 내용 바꾸기' 가 없고 카톡 상담 안내", m.locator("button:has-text('신청 내용 바꾸기')").count() == 0 and "카카오톡 상담" in (m.locator("main").text_content() or ""))
    shot(m, "kf_08_my_paid_locked.png")

    # ── 6. 카카오 [내 신청] 의 보기 링크 (보기·동의만), AI 답에 붙는 상태
    st, j = skill("/api/kakao/account?op=my", "e2e-user-A")
    view = j["template"]["outputs"][0]["textCard"]["buttons"][0]["webLinkUrl"]
    check("카카오 [내 신청]: '입금 확인' + 보기 링크(#v=)", "입금 확인" in texts(j) and "/my#v=" in view)
    v = phone("192.0.2.74").new_page()
    v.goto(local(view))
    v.wait_for_selector(".status-card")
    check("보기 링크: 상태는 보이고 변경·취소 버튼은 없다", "입금 확인" in (v.locator(".status-card").text_content() or "") and v.locator("button:has-text('취소')").count() == 0 and v.locator("button:has-text('바꾸기')").count() == 0)
    check("보기 링크: 신청서의 값(주소)은 받지 않는다", "見本町" not in (v.content()))
    shot(v, "kf_09_my_view_link.png")
    bad = local(view)[:-3] + ("AAA" if not local(view).endswith("AAA") else "BBB")
    v2 = phone("192.0.2.75").new_page()
    v2.goto(bad)
    v2.wait_for_selector("section.done")
    check("서명을 고친 보기 링크는 열리지 않는다", "찾을 수 없습니다" in (v2.locator("section.done").text_content() or ""))
    st, j = skill("/api/kakao/skill", "e2e-user-A", utterance="안녕하세요")
    check("AI 답(폴백)에 이어진 신청의 상태 카드 + [내 신청]", st == 200 and f"내 신청 {ref}" in texts(j) and any(q["label"] == "내 신청" for q in j["template"].get("quickReplies", [])), texts(j)[:200])
    st, j = skill("/api/kakao/skill", "e2e-user-B", utterance="안녕하세요")
    check("이어지지 않은 사람의 AI 답에는 붙지 않는다", st == 200 and "내 신청 CC" not in texts(j))

    # ── 7. 납품 완료 → 거래 완료
    a.locator(".flow button:has-text('납품 완료')").tap()
    a.wait_for_selector(".flow button:has-text('거래 완료')")
    a.locator(".flow button:has-text('거래 완료')").tap()
    a.wait_for_selector(".status-pill:has-text('거래 완료')")
    nt = a.locator(".notices textarea").first.input_value()
    check("거래 완료 → 문구 '거래 완료'", "거래가 모두 끝났습니다" in nt)
    check("관리 상세(375px, 끝): 옆으로 밀리지 않는다", no_overflow(a))
    shot(a, "kf_10_admin_completed_phone.png")
    m.reload()
    m.wait_for_selector(".status-card")
    check("/my: 거래 완료", "거래 완료" in (m.locator(".status-card").text_content() or ""))

    # ── 8. 6자리 연결 코드 (다른 신청: 카카오 밖에서 쓴 것)
    m2 = phone("192.0.2.76").new_page()
    m2.goto(c2.input_value(".secret input"))
    m2.wait_for_selector(".kakao-link")
    m2.click(".kakao-link button:has-text('연결 코드 받기')")
    m2.wait_for_selector(".link-code")
    code = (m2.locator(".link-code").text_content() or "").strip()
    check("/my: 6자리 연결 코드", re.fullmatch(r"\d{6}", code) is not None, code)
    shot(m2, "kf_11_my_link_code.png", full=False)
    st, j = skill("/api/kakao/account?op=link", "e2e-user-C", utterance=code)
    check("카카오 [신청 연결] 에 코드 → 이어짐", "연결되었습니다" in texts(j))
    st, j = skill("/api/kakao/account?op=link", "e2e-user-D", utterance=code)
    check("같은 코드를 다시 쓰면 거절", "연결되었습니다" not in texts(j))

    # ── 9. 예전 신청 (① 동의 v2): 잇기 전에 새 판(카카오 채널 식별값)에 동의 → 그 뒤 잇는다. 신청 자체는 그대로 열린다
    if os.path.exists(LEGACY_FILE):
        legacy = BASE + "/my" + open(LEGACY_FILE).read().strip().split("/my", 1)[1]
        L = phone("192.0.2.81").new_page()
        L.goto(legacy)
        L.wait_for_selector(".kakao-link")
        check("예전 신청 /my: 그대로 열린다 (상태·번호)", "신청 번호 CC" in (L.locator(".status-card").text_content() or ""))
        box = L.locator(".kakao-consent")
        check("예전 신청: '카카오톡 연결' 에 바뀐 동의 문구와 체크", box.count() == 1 and "카카오 채널 식별값" in (box.text_content() or ""))
        btn = L.locator(".kakao-link button:has-text('연결 코드 받기')")
        check("예전 신청: 체크 전에는 코드를 받을 수 없다", btn.is_disabled())
        L.locator(".kakao-consent summary").click()
        check("예전 신청: 전문에 '카카오 채널 식별값(상담 연결용)'", "카카오 채널 식별값(상담 연결용)" in (L.locator(".kakao-consent details").text_content() or ""))
        L.locator(".kakao-consent").scroll_into_view_if_needed()
        shot(L, "kf_13_my_legacy_consent.png", full=False)
        L.check("input[name=kakaoPrivacyConsent]", force=True)
        btn.click()
        L.wait_for_selector(".link-code")
        code = (L.locator(".link-code").text_content() or "").strip()
        check("예전 신청: 동의하면 6자리", re.fullmatch(r"\d{6}", code) is not None, code)
        st, j = skill("/api/kakao/account?op=link", "e2e-user-L", utterance=code)
        check("예전 신청: 새 판에 동의한 뒤에는 카카오와 이어진다", "연결되었습니다" in texts(j))
        L.reload()
        L.wait_for_selector(".kakao-link")
        check("예전 신청: /my 에 '연결됨', 동의 상자는 더 나오지 않는다", "연결됨" in (L.locator(".kakao-link").text_content() or "") and L.locator(".kakao-consent").count() == 0)
        a.goto(f"{BASE}/admin")
        a.click("table.apps a:text('가상 예전동의손님')")
        a.wait_for_selector(".detail-head")
        hist = a.locator(".history").text_content() or ""
        check("예전 신청 관리: 기록에 '개인정보 동의를 새 판으로'·'카카오톡과 연결'", "새 판" in hist and "카카오톡과 연결" in hist, hist[-200:])
    else:
        print("SKIP 예전 신청 (seed-legacy 를 먼저 돌리지 않음)")

    # 375px 의 목록 (마지막 모습)
    a.goto(f"{BASE}/admin")
    check("관리 목록(375px, 끝): 옆으로 밀리지 않는다", no_overflow(a))
    shot(a, "kf_12_admin_list_phone_end.png")

    browser.close()

failed = [n for n, ok in results if not ok]
print(f"\n{len(results) - len(failed)}/{len(results)} passed")
sys.exit(1 if failed else 0)
