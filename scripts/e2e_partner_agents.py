"""fix/partner-agents 의 e2e: 제휴 부동산 7곳 드롭다운·기타 (직접 입력)·예전 DB 의 목록과 신청이 남는지.
가상 값만 쓴다. 서버는 POSTAL_PROVIDER=fake, ESTIMATE_REQUIRED=off 로 띄운다.

사용:
  # 1) 이 기능 전의 빌드(master)를 띄운 뒤: 대표가 목록에 2곳을 넣고, 한 곳으로 신청한다
  BASE=... ADMIN_USER=... ADMIN_PASS=... python3 scripts/e2e_partner_agents.py seed-old <out-dir>
  # 2) 같은 DATA_DIR 로 이 브랜치의 빌드를 띄운 뒤 (migrate 가 7곳을 넣는다)
  BASE=... ADMIN_USER=... ADMIN_PASS=... python3 scripts/e2e_partner_agents.py run <out-dir>
  # 3) 서버를 다시 시작한 뒤: 행이 늘지 않고, 대표가 지운 이름은 돌아오지 않는다
  BASE=... ADMIN_USER=... ADMIN_PASS=... python3 scripts/e2e_partner_agents.py recheck <out-dir>
실패가 하나라도 있으면 종료 코드 1.
"""
import json
import os
import sys
from datetime import date, timedelta

from playwright.sync_api import sync_playwright

BASE = os.environ.get("BASE", "http://127.0.0.1:3471")
MODE = sys.argv[1] if len(sys.argv) > 1 else "run"
OUT = sys.argv[2] if len(sys.argv) > 2 else "screenshots/partner-agents"
os.makedirs(OUT, exist_ok=True)
STATE = os.path.join(OUT, "state.json")

SEVEN = ["타이코부동산", "MK부동산", "하우버부동산", "아주르부동산", "민트부동산", "상선부동산", "데자이아부동산"]
OLD_OWNER = "가상하우징 우메다점"  # 이 기능 전에 대표가 넣은 이름 (7곳에 없음)
OLD_SAME = "민트부동산"  # 이 기능 전에 대표가 넣은 이름 (7곳과 같음 → 겹치지 않아야)
ADDED_LATER = "가상하우징 난바점"  # 이 브랜치에서 대표가 넣었다가 지우는 이름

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


def fill(page, name, discount="no"):
    """신청서를 채운다 (부동산은 비워 둔다). 이 기능 전의 빌드(form-v3 뒤)도 같은 칸이다. discount: 후기 할인 희망 yes/no"""
    page.goto(f"{BASE}/apply")
    page.fill("#moveInDate", start.isoformat())
    page.fill("#name", name)
    page.fill("#postalCode", "100-0000")
    page.fill("#addressJa", "東京都架空区見本町1-2-3")
    page.fill("#buildingNameJa", "サンプルハイツ")
    page.fill("#roomNumber", "305")
    page.check("input[name=elevator][value=no]", force=True)
    page.check("input[name=autoLock][value=yes]", force=True)
    page.fill("#kakaoId", "demo_pa_user")
    page.select_option("#entryType", "student")
    page.select_option("#serviceType", "fighting_rental")
    page.check("input[name=bicycle][value=no]", force=True)
    page.check(f"input[name=wantsDiscount][value={discount}]", force=True)
    page.check("input[name=wantsUpgrade][value=no]", force=True)
    page.check("input[name=rentalTerm][value='1y']", force=True)
    page.fill("#rangeStart", start.isoformat())
    page.fill("#rangeEnd", end.isoformat())
    page.wait_for_selector(".cal-day")
    page.locator(".cal-day:not([disabled])").nth(2).click()
    page.check("input[name=privacyConsent]", force=True)
    page.check("input[name=calendarConsent]", force=True)


def here(link):
    """앞 단계(다른 포트의 서버)에서 받은 링크를 지금의 BASE 로"""
    return BASE + link[link.index("/my"):]


def agency_names(a):
    a.goto(f"{BASE}/admin/agencies")
    # 이름은 줄의 첫 span (이 기능 전의 빌드에는 .agency-name 이 없다)
    return [t.strip() for t in a.locator(".agency-list li > span:first-child").all_text_contents()]


def agency_partners(a):
    """관리 목록에서 제휴 표시가 있는 이름 (지금 화면에서 읽는다)"""
    return [t.strip() for t in a.locator(".agency-list li[data-partner=yes] .agency-name").all_text_contents()]


def admin_detail(a, name):
    a.goto(f"{BASE}/admin")
    a.click(f"table.apps a:text('{name}')")
    a.wait_for_selector(".sheet")
    return a.locator(".sheet").first.text_content() or ""


def draft_base(a, name):
    """관리 상세의 견적 초안: (기본 요금 종류, 첫 줄의 금액)"""
    admin_detail(a, name)
    a.wait_for_selector(".estimate-panel")
    # ESTIMATE_REQUIRED=off 에서는 '견적 만들기' 를 눌러야 초안이 보인다
    if a.locator("#estimate-tier").count() == 0:
        a.click(".estimate-panel button:has-text('견적 만들기')")
    a.wait_for_selector("#estimate-tier")
    return a.input_value("#estimate-tier"), a.locator(".estimate-rows li > input.amount").first.input_value()


def hint(page):
    return (page.locator(".base-price").text_content() or "") if page.locator(".base-price").count() else ""


with sync_playwright() as p:
    browser = p.chromium.launch(executable_path="/usr/bin/google-chrome", headless=True)

    def ctx(ip, phone=False):
        size = {"width": 390, "height": 844} if phone else {"width": 1280, "height": 900}
        return browser.new_context(viewport=size, locale="ko-KR", extra_http_headers={"X-Forwarded-For": ip})

    a = ctx("192.0.2.10").new_page()
    a.goto(f"{BASE}/admin/login")
    a.fill("#username", os.environ["ADMIN_USER"])
    a.fill("#password", os.environ["ADMIN_PASS"])
    a.click("button[type=submit]")
    a.wait_for_url(f"{BASE}/admin")

    if MODE == "seed-old":
        a.goto(f"{BASE}/admin/agencies")
        for nm in [OLD_OWNER, OLD_SAME]:
            a.fill("#agency-name", nm)
            a.click(".agency-add button.primary")
            a.wait_for_selector(f".agency-list li:has-text('{nm}')")
        check("이전 빌드: 대표의 목록 2곳", agency_names(a) == [OLD_OWNER, OLD_SAME], str(agency_names(a)))
        c = ctx("192.0.2.200", phone=True).new_page()
        fill(c, "가상 예전고객")
        c.select_option("#realEstatePick", OLD_OWNER)
        ok = submit(c)
        check("이전 빌드: 대표의 목록에서 고른 신청", ok, " ".join(c.locator(".error").all_text_contents()))
        link = c.input_value(".secret input") if ok else ""
        c2 = ctx("192.0.2.201", phone=True).new_page()
        fill(c2, "가상 예전기타")
        c2.select_option("#realEstatePick", "__other__")
        c2.fill("#realEstateAgency", "가상옛부동산")
        ok2 = submit(c2)
        check("이전 빌드: 기타로 적은 신청", ok2)
        with open(STATE, "w") as f:
            json.dump({"oldLink": link, "otherLink": c2.input_value(".secret input") if ok2 else ""}, f)

    elif MODE == "run":
        state = json.load(open(STATE)) if os.path.exists(STATE) else {}
        # ── 1. 관리: 7곳이 맨 앞에 이 순서로, 예전 행은 남고, 같은 이름은 하나
        names = agency_names(a)
        check("관리 목록: 7곳이 맨 앞에 순서대로", names[:7] == SEVEN, str(names))
        check("관리 목록: 예전에 넣은 다른 이름은 남는다", OLD_OWNER in names if state else True, str(names))
        check("관리 목록: 같은 이름(민트부동산)은 하나", names.count(OLD_SAME) == 1, str(names))
        check("관리 목록: 행 수 = 7 + 예전의 다른 이름", len(names) == (8 if state else 7), str(names))
        shot(a, "pa_01_admin_agencies.png")

        # ── 2. 신청서 드롭다운: 골라 주세요 · 7곳 · (예전 이름) · 기타 (직접 입력) · 직접 신청 (맨 끝)
        c = ctx("192.0.2.1", phone=True).new_page()
        c.goto(f"{BASE}/apply")
        vals = c.eval_on_selector_all("#realEstatePick option", "els => els.map(e => e.value)")
        labels = c.eval_on_selector_all("#realEstatePick option", "els => els.map(e => e.textContent)")
        check("드롭다운: 7곳 → 기타 → 직접 신청 순서", vals == ["", *names, "__other__", "__direct__"], str(vals))
        check("드롭다운: '기타 (직접 입력)' 이름", labels[-2] == "기타 (직접 입력)", str(labels))
        grp = lambda label: c.eval_on_selector_all(f"#realEstatePick optgroup[label='{label}'] option", "els => els.map(e => e.value)")
        check("드롭다운: '제휴 부동산' 묶음은 7곳", grp("제휴 부동산") == SEVEN, str(grp("제휴 부동산")))
        check("드롭다운: 제휴 표시가 없는 예전 이름은 '그 밖의 부동산'", grp("그 밖의 부동산") == ([OLD_OWNER] if state else []), str(grp("그 밖의 부동산")))
        # 기본 요금 안내 (견적 초안과 같은 값: 가격 설정 1년 비제휴 45,000·제휴 40,000·제휴+후기 38,000)
        check("요금 안내: 고르기 전에는 세 종류", "비제휴 45,000엔, 제휴 부동산 40,000엔, 제휴 부동산＋후기 38,000엔" in hint(c), hint(c))
        c.select_option("#realEstatePick", SEVEN[0])
        c.check("input[name=wantsDiscount][value=no]", force=True)
        check("요금 안내: 제휴 부동산 → 40,000엔", "제휴 부동산 40,000엔" in hint(c), hint(c))
        c.check("input[name=wantsDiscount][value=yes]", force=True)
        check("요금 안내: 제휴 + 후기 → 38,000엔", "제휴 부동산＋후기 38,000엔" in hint(c), hint(c))
        c.locator(".base-price").scroll_into_view_if_needed()
        shot(c, "pa_05_phone_price_partner.png", full=False)
        c.select_option("#realEstatePick", "__direct__")
        check("요금 안내: 직접 + 후기 희망 → 비제휴 45,000엔과 후기 할인 없음", "비제휴 45,000엔" in hint(c) and "후기 할인이 적용되지 않습니다" in hint(c), hint(c))
        c.check("input[name=rentalTerm][value='2y']", force=True)
        c.select_option("#realEstatePick", SEVEN[1])
        c.check("input[name=wantsDiscount][value=no]", force=True)
        check("요금 안내: 2년은 2년 값 (제휴)", "(2년, 세금 별도)" in hint(c) and "제휴 부동산 " in hint(c), hint(c))
        c.goto(f"{BASE}/apply")
        check("기타가 아니면 이름 칸이 없다", c.locator("#realEstateAgency").count() == 0)
        c.select_option("#realEstatePick", "__other__")
        check("기타를 고르면 이름 칸이 나오고 필수", c.locator("#realEstateAgency[required]").count() == 1)
        c.locator("[data-field=realEstateVia]").scroll_into_view_if_needed()
        shot(c, "pa_02_phone_other.png", full=False)
        c.select_option("#realEstatePick", SEVEN[0])
        check("다른 것을 고르면 이름 칸이 사라진다", c.locator("#realEstateAgency").count() == 0)

        # ── 3. 7곳을 하나씩 골라 신청 → 관리 상세에 그 이름
        links = {}
        for i, nm in enumerate(SEVEN):
            disc = "yes" if i % 2 else "no"
            d = ctx(f"192.0.2.{30 + i}").new_page()
            fill(d, f"가상 제휴고객{i + 1}", discount=disc)
            d.select_option("#realEstatePick", nm)
            ok = submit(d)
            check(f"신청: {nm}", ok, " ".join(d.locator(".error").all_text_contents()))
            if ok:
                links[nm] = d.input_value(".secret input")
                sheet = admin_detail(a, f"가상 제휴고객{i + 1}")
                check(f"관리 상세: {nm}", nm in sheet, sheet[:200])
                want = ("affiliate_review", "38000") if disc == "yes" else ("affiliate", "40000")
                got = draft_base(a, f"가상 제휴고객{i + 1}")
                check(f"견적 초안: {nm} · 후기 {disc} → {want[0]} {want[1]}", got == want, str(got))
            d.close()

        # ── 4. 기타: 비면 거절 (브라우저 검사를 끄고 서버의 검사를 본다) → 이름을 적으면 저장
        e = ctx("192.0.2.50", phone=True).new_page()
        fill(e, "가상 기타고객")
        e.select_option("#realEstatePick", "__other__")
        e.evaluate("document.querySelector('form.form').noValidate = true")
        check("기타 + 빈 이름: 서버가 거절, 그 칸에 오류", not submit(e) and "이름을 적어 주세요" in (e.locator("#realEstateAgency-error").text_content() or ""))
        shot(e, "pa_03_phone_other_empty.png", full=False)
        e.fill("#realEstateAgency", "   ")
        e.evaluate("document.querySelector('form.form').noValidate = true")
        e.check("input[name=privacyConsent]", force=True)
        e.check("input[name=calendarConsent]", force=True)
        check("기타 + 빈칸만: 거절", not submit(e) and e.locator("#realEstateAgency-error").count() == 1)
        e.fill("#realEstateAgency", "가상 기타부동산")
        e.check("input[name=privacyConsent]", force=True)
        e.check("input[name=calendarConsent]", force=True)
        ok = submit(e)
        check("기타 + 이름: 저장", ok, " ".join(e.locator(".error").all_text_contents()))
        if ok:
            check("관리 상세: 기타로 적은 이름", "가상 기타부동산" in admin_detail(a, "가상 기타고객"))

        # ── 5. 직접 신청은 그대로 된다
        f = ctx("192.0.2.51", phone=True).new_page()
        fill(f, "가상 직접고객", discount="yes")
        f.select_option("#realEstatePick", "__direct__")
        check("부동산 없이 직접 신청: 저장", submit(f))
        check("견적 초안: 직접 + 후기 희망 → 비제휴 45,000", draft_base(a, "가상 직접고객") == ("non_affiliate", "45000"), str(draft_base(a, "가상 직접고객")))
        g = ctx("192.0.2.52", phone=True).new_page()
        fill(g, "가상 기타후기고객", discount="yes")
        g.select_option("#realEstatePick", "__other__")
        g.fill("#realEstateAgency", "가상 기타부동산2")
        check("기타 + 후기 희망: 저장", submit(g))
        check("견적 초안: 기타 + 후기 희망 → 비제휴 45,000", draft_base(a, "가상 기타후기고객") == ("non_affiliate", "45000"), str(draft_base(a, "가상 기타후기고객")))
        check("견적 초안: 기타 + 후기 없음 → 비제휴 45,000", draft_base(a, "가상 기타고객") == ("non_affiliate", "45000"), str(draft_base(a, "가상 기타고객")))
        shot(a, "pa_06_admin_draft_other.png", full=False)

        # ── 6. /my: 고른 제휴 부동산이 드롭다운에 그대로
        if SEVEN[2] in links:
            m = ctx("192.0.2.60", phone=True).new_page()
            m.goto(links[SEVEN[2]])
            m.click("button:has-text('신청 내용 바꾸기')")
            m.wait_for_selector("#realEstatePick")
            check("/my: 고른 제휴 부동산 그대로", m.input_value("#realEstatePick") == SEVEN[2])

        # ── 7. 예전 DB 의 신청: 관리·/my 에서 이름이 그대로
        if state:
            sheet = admin_detail(a, "가상 예전고객")
            check("예전 신청(대표 목록의 이름): 관리 상세 그대로", OLD_OWNER in sheet, sheet[:200])
            sheet = admin_detail(a, "가상 예전기타")
            check("예전 신청(기타 이름): 관리 상세 그대로", "가상옛부동산" in sheet, sheet[:200])
            a.goto(f"{BASE}/admin")
            check("관리 목록 표: 예전 이름 둘 다 보인다", all(x in (a.locator("table.apps").text_content() or "") for x in [OLD_OWNER, "가상옛부동산"]))
            m = ctx("192.0.2.61", phone=True).new_page()
            m.goto(here(state["otherLink"]))
            m.click("button:has-text('신청 내용 바꾸기')")
            m.wait_for_selector("#realEstatePick")
            check("예전 신청 /my: 기타 + 예전 이름", m.input_value("#realEstatePick") == "__other__" and m.input_value("#realEstateAgency") == "가상옛부동산")
            shot(m, "pa_04_my_legacy_other.png", full=False)
            m = ctx("192.0.2.62", phone=True).new_page()  # # 만 다른 링크는 같은 페이지에서 다시 읽지 않는다
            m.goto(here(state["oldLink"]))
            m.click("button:has-text('신청 내용 바꾸기')")
            m.wait_for_selector("#realEstatePick")
            check("예전 신청 /my: 대표 목록의 이름이 그대로 골라져 있다", m.input_value("#realEstatePick") == OLD_OWNER)

        # ── 7b. 관리: 제휴 표시 (7곳 = 제휴, 예전에 넣은 다른 이름 = 비제휴) → 대표가 바꾸면 아직 보내지 않은 초안이 바뀐다
        agency_names(a)
        check("관리: 제휴 표시는 7곳 (같은 이름의 예전 행 포함)", agency_partners(a) == SEVEN, str(agency_partners(a)))
        if state:
            check("관리: 예전에 넣은 다른 이름은 비제휴", a.locator(f".agency-list li[data-partner=no]:has-text('{OLD_OWNER}')").count() == 1)
            check("예전 신청(비제휴 부동산)의 초안: 비제휴 45,000", draft_base(a, "가상 예전고객") == ("non_affiliate", "45000"), str(draft_base(a, "가상 예전고객")))
            agency_names(a)
            a.click(f".agency-list li:has-text('{OLD_OWNER}') .agency-partner-form button")
            a.wait_for_selector(f".agency-list li[data-partner=yes]:has-text('{OLD_OWNER}')")
            check("관리: 대표가 제휴로 바꿀 수 있다", OLD_OWNER in agency_partners(a))
            shot(a, "pa_07_admin_partner_toggle.png")
            check("예전 신청의 초안: 제휴로 바꾼 뒤 제휴 40,000", draft_base(a, "가상 예전고객") == ("affiliate", "40000"), str(draft_base(a, "가상 예전고객")))
            c = ctx("192.0.2.2", phone=True).new_page()
            c.goto(f"{BASE}/apply")
            grp2 = c.eval_on_selector_all("#realEstatePick optgroup[label='제휴 부동산'] option", "els => els.map(e => e.value)")
            check("드롭다운: 제휴로 바꾼 이름은 '제휴 부동산' 묶음에", grp2 == [*SEVEN, OLD_OWNER], str(grp2))
            agency_names(a)
            a.click(f".agency-list li:has-text('{OLD_OWNER}') .agency-partner-form button")
            a.wait_for_selector(f".agency-list li[data-partner=no]:has-text('{OLD_OWNER}')")
            check("관리: 다시 비제휴로", OLD_OWNER not in agency_partners(a))

        # ── 8. 대표가 지우기·넣기 (다음 단계에서 다시 시작한 뒤 본다)
        a.goto(f"{BASE}/admin/agencies")
        a.click(f".agency-list li:has-text('{SEVEN[-1]}') button.danger-quiet")  # 지우기 (첫 버튼은 제휴 표시 바꾸기)
        a.wait_for_selector(f".agency-list li:has-text('{SEVEN[-1]}')", state="detached")
        a.fill("#agency-name", ADDED_LATER)
        a.click(".agency-add button.primary")
        a.wait_for_selector(f".agency-list li:has-text('{ADDED_LATER}')")
        check("관리: 7곳 중 하나를 지우고 새 이름을 넣을 수 있다", agency_names(a) == [*SEVEN[:-1], *([OLD_OWNER] if state else []), ADDED_LATER], str(agency_names(a)))

    elif MODE == "recheck":
        state = json.load(open(STATE)) if os.path.exists(STATE) else {}
        names = agency_names(a)
        want = [*SEVEN[:-1], *([OLD_OWNER] if state else []), ADDED_LATER]
        check("다시 시작한 뒤: 행이 늘지 않고, 지운 이름은 돌아오지 않는다", names == want, str(names))
        check("다시 시작한 뒤: 제휴 표시도 그대로 (지운 곳 빼고 6곳)", agency_partners(a) == SEVEN[:-1], str(agency_partners(a)))

    browser.close()

failed = [n for n, ok in results if not ok]
print(f"\n{len(results) - len(failed)}/{len(results)} passed")
sys.exit(1 if failed else 0)
