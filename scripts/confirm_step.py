"""feat/confirm-flow: e2e 공용 — 대표가 배송일을 고른 뒤, 고객이 /my 에서 조건에 동의하고 확정한다 (가상 값만)."""


def admin_proposed(a):
    """대표가 '이 날로 고객에게 확정 요청' 을 누른 뒤: 고객 확정 대기 표시를 기다린다"""
    a.wait_for_selector(".status-pill.st-proposed")


def customer_confirm(page, link):
    """고객의 /my (원래 링크 #t= 또는 보기 링크 #v=) 에서 조건 체크 → '이 일정으로 확정합니다'"""
    page.goto(link)
    page.reload()
    page.wait_for_selector(".confirm-card")
    if page.locator("input[name=confirmCalendarConsent]").count():
        page.check("input[name=confirmCalendarConsent]", force=True)
    page.check("input[name=confirmTermsAgree]", force=True)
    page.click(".confirm-go")
    page.wait_for_selector(".confirm-card", state="detached")
