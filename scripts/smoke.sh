#!/usr/bin/env bash
# 띄운 서버에 대해: 로그인 없이 대표 화면은 로그인 화면으로 보내는지, 고객 화면은 열리는지 확인
set -u
B=${BASE:-http://127.0.0.1:3471}
fail=0
for u in /admin /admin/calendar /admin/00000000-0000-0000-0000-000000000000; do
  r=$(curl -s -o /dev/null -w "%{http_code} %{redirect_url}" "$B$u")
  echo "GET $u (no login) -> $r"
  [[ "$r" == 307*"/admin/login" ]] || fail=1
done
r=$(curl -s -o /dev/null -w "%{http_code} %{redirect_url}" -H "Cookie: cc_admin=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" "$B/admin")
echo "GET /admin (fake session) -> $r"; [[ "$r" == 307*"/admin/login" ]] || fail=1
for u in /apply /my /admin/login; do
  r=$(curl -s -o /dev/null -w "%{http_code}" "$B$u"); echo "GET $u -> $r"; [[ "$r" == 200 ]] || fail=1
done
echo "smoke exit=$fail"; exit $fail
