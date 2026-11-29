# NAS(UGREEN)에서 돌리기

앱과 DB를 대표님 NAS의 Docker에서 돌립니다. 밖에서는 Cloudflare Tunnel로만 들어옵니다. NAS의 포트는 열지 않습니다.

컨테이너: `cleancare-app` · `cleancare-postgres` · `cleancare-backup` · `cleancare-cloudflared`
네트워크: `cleancare-db`(밖으로 못 나감) · `cleancare-edge` / 볼륨: `cleancare-pgdata`

> **`.env`를 바꾼 뒤에는 꼭 컨테이너를 새로 만듭니다**: NAS에 SSH로 들어가 `cd <저장소>/deploy/nas && docker compose up -d`.
> `docker start`·`docker restart`·`docker compose restart`로는 새 값이 들어가지 않습니다 (옛 값 그대로 돕니다).
> UGREEN 화면에서 어느 버튼이 "새로 만들기"인지는 확인하지 못했습니다. 확실한 것은 위 명령입니다.

## 1. 이미지 만들기 (작업 PC)

1. NAS의 CPU를 확인합니다: Intel/AMD면 `linux/amd64`, ARM이면 `linux/arm64`.
2. 저장소 폴더에서: `docker buildx build --platform linux/amd64 -t cleancare-intake-app:local --output type=docker,dest=cleancare-app.tar .` (ARM이면 `linux/arm64`)
3. `cleancare-app.tar`를 NAS의 공유 폴더로 복사합니다.
4. NAS에서 직접 만들어도 됩니다 (`docker compose build`). 다만 메모리가 적으면 오래 걸립니다.

## 2. Cloudflare Tunnel 토큰 만들기 (NAS에 올리기 전에)

토큰이 없으면 3장의 시작에서 컨테이너가 하나도 뜨지 않습니다. 먼저 만듭니다.

1. Cloudflare에 도메인을 등록해 둡니다.
2. Cloudflare 대시보드 → Zero Trust → Networks → Tunnels → Create a tunnel → `Cloudflared`.
3. 이름: `cleancare-intake`. 설치 방법에서 Docker를 고르고, 나온 명령의 `--token` 뒤 값만 복사해 둡니다.
4. Public Hostname 추가: 주소는 예 `apply.<도메인>`, Service는 `HTTP` · `cleancare-app:3330`.

## 3. NAS에 올리기 (UGREEN Container Manager)

1. 저장소 폴더 전체를 NAS 공유 폴더(예: `docker/cleancare`)에 복사합니다. (`.env`·키 파일은 빼고)
2. Container Manager → 이미지 → 가져오기 → `cleancare-app.tar`.
3. `deploy/nas/.env.example`을 같은 폴더의 `.env`로 복사합니다.
4. `.env`에 값을 채웁니다: `CLOUDFLARE_TUNNEL_TOKEN`(2장 3단), `APP_BASE_URL`(`https://apply.<도메인>`), `POSTGRES_PASSWORD`(긴 무작위), `ADMIN_USERNAME`, `ADMIN_PASSWORD_HASH`(`pnpm run hash-password`), `BACKUP_DIR`(NAS 공유 폴더 경로).
5. `BACKUP_UID`·`BACKUP_GID`는 SSH에서 `id -u`·`id -g`로 확인한 값.
6. Container Manager → 프로젝트 → 만들기 → 경로를 `deploy/nas`로, `docker-compose.yml`을 고릅니다. (또는 SSH에서 `cd <저장소>/deploy/nas && docker compose up -d`)
7. 시작합니다. 네 컨테이너가 모두 "실행 중"이면 됩니다 (`cleancare-app`은 "healthy").
8. 포트 설정은 하지 않습니다. 공유기의 포트 포워딩도 하지 않습니다.

## 4. 공개 확인 (처음 한 번)

1. Cloudflare의 터널 상태가 "Healthy"인지 봅니다.
2. `https://apply.<도메인>/apply`가 열리는지 봅니다.
3. 손님 구분 확인 ①: 휴대폰을 Wi-Fi에서 끊고(LTE) `https://apply.<도메인>/admin/login`에서 일부러 비밀번호를 5번 틀립니다.
4. 손님 구분 확인 ②: 휴대폰에서 6번째에 맞는 비밀번호를 넣으면 "잠시 로그인할 수 없습니다"가 나와야 합니다.
5. 손님 구분 확인 ③: 바로 집 Wi-Fi의 PC에서 맞는 비밀번호로 로그인이 되어야 합니다.
6. ③에서도 잠기면 손님이 모두 한 곳으로 세어지고 있는 것입니다 (`TRUSTED_PROXY_HOPS`가 틀림). 공개를 멈추고 작업자에게 알립니다.
7. ②에서 잠기지 않고 들어가 버려도 손님 구분이 틀린 것입니다. 마찬가지로 공개를 멈추고 작업자에게 알립니다.
8. 휴대폰의 잠금은 1분 뒤에 풀립니다.
9. 토큰이 새면: 대시보드에서 터널의 토큰을 새로 만들고 `.env`를 바꾼 뒤 `docker compose up -d`.

## 5. 보관 기간

1. 배송 완료된 신청: 배송일부터 5년(1825일) 뒤에 자동으로 지웁니다.
2. 거절·취소된 신청: 그날부터 5년(1825일) 뒤에 자동으로 지웁니다.
3. 바꾸려면 `.env`의 `RETENTION_DAYS_DONE` / `RETENTION_DAYS_CLOSED`에 일수를 적고 `docker compose up -d`.
4. 기간을 바꾸면 동의 문구의 판이 바뀝니다 (그 뒤 신청부터 새 문구).

## 6. 백업과 되돌리기

1. 매일 03:30(일본 시간) 뒤에 `BACKUP_DIR`에 `intake-날짜-시각.dump`가 생깁니다. 14일치를 남깁니다.
2. 이 폴더를 NAS 밖(다른 디스크·클라우드)으로도 복사해 둡니다.
3. 지금 바로 한 번: `docker exec cleancare-backup sh /backup.sh once`
4. 되돌리기 ① 앱과 백업을 멈춥니다: `docker stop cleancare-app cleancare-backup`
5. 되돌리기 ② 복원: `docker exec -i cleancare-postgres pg_restore -U intake -d intake --clean --if-exists --no-owner < <백업 폴더>/intake-YYYYMMDD-HHMMSS.dump`
6. 되돌리기 ③ 다시 시작: `docker start cleancare-app cleancare-backup`
7. 되돌린 뒤 관리 화면에서 신청 목록을 확인합니다.

## 7. Supabase로 옮길 때

1. 앱을 멈춥니다: `docker stop cleancare-app cleancare-backup` (덤프 뒤에 들어오는 신청이 없게)
2. 덤프: `docker exec cleancare-postgres pg_dump -U intake -d intake -Fc --no-owner --no-acl > move.dump`
3. Supabase 프로젝트를 만들고, Connect에서 접속 주소(직접 연결, 포트 5432)를 확인합니다. NAS에 IPv6가 없으면 "Session pooler" 주소를 씁니다.
4. 복원 (NAS에 pg_restore가 없으므로 컨테이너로): `docker run --rm -it -v "$PWD":/w postgres:17-alpine pg_restore --no-owner --no-acl -d "postgresql://postgres@db.<프로젝트>.supabase.co:5432/postgres?sslmode=require" /w/move.dump` (비밀번호는 물어볼 때 입력. Session pooler면 사용자 이름이 `postgres.<프로젝트>`)
5. `.env`에 `DATABASE_URL=postgresql://postgres@db.<프로젝트>.supabase.co:5432/postgres?sslmode=require`와 `DATABASE_PASSWORD=`(Supabase DB 비밀번호)를 넣습니다.
   - Supabase는 암호화 연결이 필요하므로 `?sslmode=require`를 꼭 붙입니다.
   - ⚠ 확인하지 못함: 앱의 `pg`는 `sslmode=require`를 "인증서까지 검사"로 다룹니다. Supabase의 인증서를 믿지 못해 `self-signed certificate in certificate chain`으로 실패할 수 있습니다.
   - 그래서 옮기기 전에 작업자가 실제 Supabase로 한 번 시험합니다 (필요하면 Supabase의 CA 인증서를 넣는 설정을 더함). 시험 전에는 이 장을 하지 않습니다.
6. `docker compose up -d` (app이 새 `DATABASE_URL`로 새로 만들어집니다). 관리 화면에서 신청 목록이 그대로인지 봅니다.
7. 확인: `docker exec cleancare-app printenv DATABASE_URL`이 Supabase 주소인지 봅니다.
8. 잘 되면 `docker compose stop postgres backup` (백업은 Supabase 쪽에서). `move.dump`는 개인정보가 들어 있으니 `rm -- move.dump`.
9. 문제가 있으면 `.env`의 `DATABASE_URL`·`DATABASE_PASSWORD`를 비우고 `docker compose up -d` 하면 NAS의 DB로 돌아갑니다 (옮긴 뒤에 들어온 신청은 Supabase에만 있습니다).

## 8. 지우기 (필요할 때만)

1. 프로젝트 멈춤: Container Manager → 프로젝트 → 중지.
2. 데이터까지 지우려면 볼륨 `cleancare-pgdata`만 이름으로 지웁니다. (다른 볼륨은 건드리지 않습니다)

## 9. 로그인이 잠겼을 때

1. "모든 기기"라고 나오면 15분 기다리거나, SSH에서 `docker exec cleancare-postgres psql -U intake -d intake -c "delete from login_account_failures"` 로 바로 풉니다.
