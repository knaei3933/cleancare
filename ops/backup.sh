#!/bin/sh
# Postgres 백업 (backup 컨테이너 안에서 돈다).
#   loop : 매일 BACKUP_AT(일본 시간, 기본 03:30) 이후 그날 백업이 없으면 pg_dump 를 한 번 뜬다. 5분마다 확인.
#   once : 지금 한 번 뜬다.
# 파일: /backups/intake-YYYYMMDD-HHMMSS.dump (pg_dump -Fc, 권한 600)
# BACKUP_KEEP_DAYS(기본 14) 일보다 오래된 파일은 지운다. 서버 밖으로 옮기는 것은 따로 (README).
set -eu
DIR=/backups
KEEP="${BACKUP_KEEP_DAYS:-14}"
AT="${BACKUP_AT:-03:30}"
case "$KEEP" in ''|*[!0-9]*|0) echo "BACKUP_KEEP_DAYS 는 1 이상의 정수" >&2; exit 1 ;; esac
case "$AT" in [0-2][0-9]:[0-5][0-9]) ;; *) echo "BACKUP_AT 는 HH:MM" >&2; exit 1 ;; esac
OWNER="${BACKUP_UID:-1000}:${BACKUP_GID:-1000}"
case "$OWNER" in *[!0-9:]*|:*|*:) echo "BACKUP_UID/BACKUP_GID 는 숫자" >&2; exit 1 ;; esac
umask 077

# 앱의 마이그레이션이 끝나 신청 표가 생겼는지 (그 전의 dump 는 비어 있어 쓸모가 없다)
ready() {
  [ "$(psql -Atqc "select to_regclass('public.applications') is not null" 2>/dev/null)" = t ]
}

once() {
  f="$DIR/intake-$(date +%Y%m%d-%H%M%S).dump"
  if ! ready; then
    echo "backup skipped: database not ready (applications table missing)" >&2
    return 1
  fi
  if pg_dump -Fc --no-owner -f "$f.tmp"; then
    chown "$OWNER" "$f.tmp"
    mv "$f.tmp" "$f"
    echo "backup ok: $(basename "$f")"
  else
    rm -f -- "$f.tmp"
    echo "backup FAILED" >&2
    return 1
  fi
  # 나이가 KEEP 일 이상인 백업을 지운다 (매일 하나씩이면 KEEP 개가 남는다)
  find "$DIR" -maxdepth 1 -type f -name 'intake-*.dump' -mtime +"$((KEEP - 1))" -print -delete | sed 's#^#pruned: #'
}

case "${1:-loop}" in
  once) once ;;
  loop)
    echo "backup loop: daily at $AT ($TZ), keep $KEEP days"
    while :; do
      today=$(date +%Y%m%d)
      now=$(date +%H:%M)
      if [ "$(expr "$now" \>= "$AT")" = 1 ] && ! ls "$DIR"/intake-"$today"-*.dump >/dev/null 2>&1; then
        once || true
      fi
      sleep 300
    done
    ;;
  *) echo "usage: backup.sh once|loop" >&2; exit 2 ;;
esac
