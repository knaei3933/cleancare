# NAS(UGREEN)에서 돌리기

앱과 DB를 대표님 NAS의 Docker에서 돌립니다. 지금은 **사내 전용**입니다: 사무실 LAN에서 `http://10.10.10.3:3330` 으로만 씁니다. 공개 도메인은 쓰지 않고, 공유기의 포트 포워딩도 하지 않습니다.

- NAS: UGREEN NASync DXP4800 Plus (UGOS, Intel x86 = `linux/amd64`), 사내 주소 `10.10.10.3`
- 컨테이너: `cleancare-app` · `cleancare-postgres` · `cleancare-backup` (공개할 때만 `cleancare-cloudflared`)
- 네트워크: `cleancare-db`(밖으로 못 나감) · `cleancare-edge` / 볼륨: `cleancare-pgdata`
- 백업 위치: 클린케어 전용 공유 폴더 `\\10.10.10.3\CleanCareClaening` (다른 공유 폴더에는 두지 않습니다)

> **주의: 공개 도메인이 없으면 손님이 카카오톡에서 신청서 링크를 열 수 없습니다.**
> `http://10.10.10.3:3330/...` 은 사무실 LAN 안에서만 열리는 주소라, 손님의 휴대폰(LTE·집 Wi-Fi)에서는 열 수 없습니다.
> 손님에게 링크를 보내려면 나중에 4장(공개할 때)을 해야 합니다. 그때까지는 대표님이 사무실에서 대신 입력합니다.

> **`.env`를 바꾼 뒤에는 꼭 컨테이너를 새로 만듭니다**: NAS에 SSH로 들어가 `cd <저장소>/deploy/nas && docker compose up -d`.
> `docker start`·`docker restart`·`docker compose restart`로는 새 값이 들어가지 않습니다 (옛 값 그대로 돕니다).
> UGREEN 화면에서 어느 버튼이 "새로 만들기"인지는 확인하지 못했습니다. 확실한 것은 위 명령입니다.

## 1. 이미지 만들기 (작업 PC)

1. DXP4800 Plus 는 Intel x86 이므로 `linux/amd64` 로 만듭니다 (compose 에도 `platform: linux/amd64` 가 적혀 있습니다).
2. 저장소 폴더에서: `docker buildx build --platform linux/amd64 -t cleancare-intake-app:local --output type=docker,dest=cleancare-app.tar .`
3. `cleancare-app.tar`를 NAS로 복사합니다 (예: `\\10.10.10.3\CleanCareClaening` 에 잠깐 두고, 가져온 뒤 지웁니다).
4. NAS에서 직접 만들어도 됩니다 (`docker compose build`). 다만 시간이 걸립니다.

## 2. NAS에 올리기 (UGREEN Container Manager)

1. 저장소 폴더 전체를 NAS에 복사합니다. (`.env`·키 파일은 빼고)
2. Container Manager → 이미지 → 가져오기 → `cleancare-app.tar`.
3. `deploy/nas/.env.example`을 같은 폴더의 `.env`로 복사합니다.
4. `.env`에 값을 채웁니다: `POSTGRES_PASSWORD`(긴 무작위), `ADMIN_USERNAME`, `ADMIN_PASSWORD_HASH`(`pnpm run hash-password`), `BACKUP_DIR`(6장 1단. **꼭 적습니다**: 비어 있으면 compose 가 시작하지 않습니다), `BACKUP_UID`·`BACKUP_GID`(SSH에서 `id -u`·`id -g`).
5. `APP_BASE_URL` 은 비워 두면 `http://10.10.10.3:3330` 입니다. `CLOUDFLARE_TUNNEL_TOKEN` 은 지금은 비워 둡니다 (공개하지 않는 지금은 필요 없음).
6. Container Manager → 프로젝트 → 만들기 → 경로를 `deploy/nas`로, `docker-compose.yml`을 고릅니다. (또는 SSH에서 `cd <저장소>/deploy/nas && docker compose up -d`)
7. 시작합니다. 세 컨테이너가 모두 "실행 중"이면 됩니다 (`cleancare-app`은 "healthy").
8. 앱은 NAS의 사내 주소 `10.10.10.3` 의 3330 번에만 열립니다. 공유기의 포트 포워딩은 하지 않습니다.
9. NAS의 사내 주소가 바뀌면 `docker-compose.yml` 의 `10.10.10.3:3330:3330` 과 `.env` 의 `APP_BASE_URL` 을 같이 바꿉니다. 공유기에서 NAS 에 늘 `10.10.10.3` 을 주도록 "DHCP 고정(예약)" 해 두면 바뀌지 않습니다.

**관리 화면 쿠키 (`ADMIN_COOKIE_SECURE`)**
- 사내의 `http://` 에서는 secure 쿠키가 브라우저에 저장되지 않아 로그인할 수 없으므로, 사내 http 일 때만 `ADMIN_COOKIE_SECURE=false` 로 둡니다 (`docker-compose.yml` 에 적혀 있습니다).
- 4장(공개)을 한 뒤에도 그대로 `false` 입니다: 관리 화면은 밖에서 열리지 않고(404), 사내 http 에서만 쓰기 때문입니다. 밖에서 열리는 손님 화면은 로그인 쿠키를 쓰지 않습니다.
- `true`·`false` 밖의 값이면 앱이 시작하지 않습니다. `false` 이면 시작할 때 로그에 경고가 한 줄 나옵니다.

## 3. 사내에서 확인 (처음 한 번)

1. 사무실 PC의 브라우저에서 `http://10.10.10.3:3330/apply` 가 열리는지 봅니다.
2. `http://10.10.10.3:3330/admin/login` 에서 로그인되는지 봅니다 (안 되면 위의 `ADMIN_COOKIE_SECURE` 를 확인).
3. 기기 구분 확인 ①: 사무실 PC A에서 일부러 비밀번호를 5번 틀립니다. 6번째에 맞는 비밀번호를 넣으면 "잠시 로그인할 수 없습니다"가 나와야 합니다.
4. 기기 구분 확인 ②: 바로 다른 PC B(또는 사무실 Wi-Fi의 휴대폰)에서 맞는 비밀번호로 로그인이 되어야 합니다.
5. ②에서도 잠기면 모든 기기가 한 곳으로 세어지고 있는 것입니다 (Docker 가 손님 주소를 바꿔 넘기는 경우. 확인하지 못함). 작업자에게 알립니다.
6. PC A의 잠금은 1분 뒤에 풀립니다.

## 4. 나중에 공개할 때 (지금은 하지 않음: Cloudflare Tunnel)

밖(손님의 휴대폰·카카오)에서 열리는 것은 **손님의 길만**입니다: `/apply` · `/my` · `/api/kakao/skill`. 관리 화면(`/admin`)은 밖에서 404 이고, 지금처럼 사내 `http://10.10.10.3:3330/admin` 에서만 씁니다. 공유기의 포트 포워딩은 하지 않습니다.

대표님이 할 일 (하나씩):

1. Cloudflare 계정을 만듭니다 (무료). 도메인이 하나 필요합니다 (예: `example.jp`). 도메인을 Cloudflare 에 추가하고, 도메인을 산 곳에서 네임서버를 Cloudflare 가 알려 주는 두 개로 바꿉니다. "Active" 가 될 때까지 기다립니다 (몇 분~하루).
2. 공개 주소의 이름을 정합니다. 예: `apply.example.jp`.
3. Cloudflare 대시보드 → Zero Trust → Networks → Tunnels → Create a tunnel → `Cloudflared` → 이름 `cleancare-intake` → 설치 방법에서 Docker 를 고르고, 나온 명령의 `--token` 뒤 값만 복사합니다. (명령 자체는 실행하지 않습니다)
4. 같은 터널에 Public hostname(공개 경로)을 **하나만** 추가합니다:
   - Subdomain `apply`, Domain `example.jp` (2단의 이름)
   - Path: 아래 한 줄을 그대로 붙여 넣습니다 (손님의 길만 통과)
     `^/((apply|my|api/kakao/skill)|_next/static/(chunks/[A-Za-z0-9_~-][A-Za-z0-9_~.-]*|chunks/app/(apply|my|_not-found)(/[A-Za-z0-9_~-][A-Za-z0-9_~.-]*)+|chunks/app/(layout|page)-[A-Za-z0-9_~-][A-Za-z0-9_~.-]*|(css|media)(/[A-Za-z0-9_~-][A-Za-z0-9_~.-]*)+|[A-Za-z0-9_~-][A-Za-z0-9_~.-]*/_(build|ssg)Manifest\.js))?$`
   - Service: `HTTP` · `cleancare-app:3331` (3330 이 아닙니다)
   - 다른 경로는 터널이 404 로 돌려줍니다. 원본은 `deploy/nas/cloudflared/ingress.yml` 입니다.
5. NAS 의 `deploy/nas/.env` 에 두 줄을 적습니다 (토큰은 `.env` 에만. 메신저·메일로 보내지 않습니다):
   - `CLOUDFLARE_TUNNEL_TOKEN=<3단의 값>`
   - `PUBLIC_HOSTNAME=apply.example.jp` (`https://` 없이 이름만)
   - `APP_BASE_URL` 은 그대로 둡니다 (관리 화면 링크는 사내 주소이기 때문).
6. 먼저 NAS 의 SSH 에서 `docker version --format '{{.Server.Version}}'` 이 28 이상인지 봅니다. 28 보다 낮으면 여기서 멈추고 작업자에게 알립니다 (옛 Docker 는 사무실 PC 가 공개 입구 3331 에 바로 닿을 수 있습니다). 그다음 NAS 에서: `cd <저장소>/deploy/nas && docker compose -f docker-compose.yml -f compose.public.yml up -d`
   - 이 뒤로는 `docker compose` 를 쓸 때마다 두 파일(`-f docker-compose.yml -f compose.public.yml`)을 같이 적습니다 (11장의 `docker compose up -d` 도).
7. 확인: 대시보드에서 터널이 "Healthy" 인지, 휴대폰(LTE)에서 `https://apply.example.jp/apply` 가 열리고 `https://apply.example.jp/admin` 은 404 인지 봅니다. 사무실 PC 에서 `http://10.10.10.3:3330/admin` 에 지금처럼 로그인되는지 봅니다. 어느 하나라도 다르면 공개를 멈추고(6단의 명령 대신 `docker compose -f docker-compose.yml -f compose.public.yml stop cloudflared`) 작업자에게 알립니다.
   - 손님마다 따로 세는지 (`PUBLIC_PROXY_HOPS` 확인, 처음 한 번): 휴대폰 두 대(둘 다 Wi-Fi 를 끄고 LTE)를 씁니다. 휴대폰 A 로 `https://apply.example.jp/apply` 에서 시험 신청을 6번 보내면 6번째에 "짧은 시간에 신청이 너무 많습니다" 가 나와야 하고, 바로 휴대폰 B 로 보낸 1번은 되어야 합니다. A 가 6번째에도 되거나, B 도 막히면 공개를 멈추고(위의 `stop cloudflared`) 작업자에게 알립니다. 시험 신청은 관리 화면에서 거절해 둡니다 (A 는 10분 뒤에 다시 보낼 수 있습니다).
8. 카카오 오픈빌더의 스킬 URL 은 `https://apply.example.jp/api/kakao/skill` 입니다 (11장 3단에 넣습니다).
9. 토큰이 새면: 대시보드에서 터널의 토큰을 새로 만들고 `.env` 를 바꾼 뒤 6단의 명령을 다시 합니다.

## 5. 보관 기간

1. 배송 완료된 신청: 배송일부터 5년(1825일) 뒤에 자동으로 지웁니다.
2. 거절·취소된 신청: 그날부터 5년(1825일) 뒤에 자동으로 지웁니다.
3. 바꾸려면 `.env`의 `RETENTION_DAYS_DONE` / `RETENTION_DAYS_CLOSED`에 일수를 적고 `docker compose up -d`.
4. 기간을 바꾸면 동의 문구의 판이 바뀝니다 (그 뒤 신청부터 새 문구).

## 6. 백업과 되돌리기

1. 백업은 클린케어 전용 공유 폴더 `\\10.10.10.3\CleanCareClaening` 안에 둡니다. 다른 공유 폴더에는 두지 않습니다.
   - Windows 탐색기에서 `\\10.10.10.3\CleanCareClaening\intake-backups` 폴더를 만듭니다.
   - NAS 안의 경로를 SSH에서 확인합니다: `ls -d /volume*/CleanCareClaening` (예: `/volume1/CleanCareClaening`. 확인하지 못함)
   - `.env` 의 `BACKUP_DIR` 에 그 경로 + `/intake-backups` 를 적습니다 (예: `BACKUP_DIR=/volume1/CleanCareClaening/intake-backups`).
   - `BACKUP_DIR` 를 비워 두면 `docker compose up -d` 가 "BACKUP_DIR 를 .env 에 …" 라고 나오며 멈춥니다. 위의 경로를 적고 다시 합니다.
   - 이 공유 폴더에 들어갈 수 있는 사람만 백업(개인정보가 들어 있음)을 볼 수 있게, 공유 폴더의 권한을 대표님 계정만으로 해 둡니다.
2. 매일 03:30(일본 시간) 뒤에 `BACKUP_DIR`에 `intake-날짜-시각.dump`가 생깁니다. 14일치를 남깁니다.
3. 이 폴더를 NAS 밖(다른 디스크·클라우드)으로도 복사해 둡니다.
4. 지금 바로 한 번: `docker exec cleancare-backup sh /backup.sh once` → `\\10.10.10.3\CleanCareClaening\intake-backups` 에 파일이 생겼는지 봅니다.
5. 되돌리기 ① 앱과 백업을 멈춥니다: `docker stop cleancare-app cleancare-backup`
6. 되돌리기 ② 복원: `docker exec -i cleancare-postgres pg_restore -U intake -d intake --clean --if-exists --no-owner < <백업 폴더>/intake-YYYYMMDD-HHMMSS.dump`
7. 되돌리기 ③ 다시 시작: `docker start cleancare-app cleancare-backup`
8. 되돌린 뒤 관리 화면에서 신청 목록을 확인합니다.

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

## 10. 대표님 PC 의 AI 연결 (AI 답변 초안)

관리 화면 `/admin/reply-draft` 에 손님 메시지를 붙여 넣으면, 대표님 PC(RTX 3090)의 AI 가 답변 초안을 씁니다. 손님 글과 초안은 저장하지 않습니다.
AI 는 `content/ai/faq-ko.md` 에 적힌 것만 답합니다. 예약 확정·할인·환불 약속, FAQ 에 없는 금액은 "담당자가 직접 답변드리겠습니다" 로 바뀝니다.

> **AI 의 포트(11434·1234)는 인터넷에 열지 않습니다.** 공유기의 포트 포워딩·Cloudflare Tunnel 에 넣지 않습니다. 같은 집·사무실의 LAN 안에서 NAS 만 들어오게 합니다.

**PC 주소 정하기**
1. PC 에서 `ipconfig` → "IPv4 주소" 를 적어 둡니다 (예: `192.168.0.20`).
2. 공유기 설정에서 이 PC 에 같은 주소를 늘 주도록 "DHCP 고정(예약)" 을 합니다.

**Ollama 를 쓸 때** (포트 11434)
1. Windows 설정 → 시스템 → 정보 → 고급 시스템 설정 → 환경 변수 → 사용자 변수 "새로 만들기": 이름 `OLLAMA_HOST`, 값 `0.0.0.0`.
2. 작업 표시줄의 Ollama 를 끝내고 다시 켭니다.
3. 모델을 받습니다: `ollama pull <모델 이름>` (받은 이름은 `ollama list` 로 확인).
4. NAS 의 `.env` 에 쓸 값: `LLM_BASE_URL=http://192.168.0.20:11434/v1` · `LLM_MODEL=<ollama list 의 이름>`.

**LM Studio 를 쓸 때** (포트 1234)
1. LM Studio → Developer(개발자) 탭 → 모델을 고릅니다.
2. Settings 에서 "Serve on Local Network" 를 켭니다.
3. "Start Server" 를 누릅니다 (Status: Running).
4. NAS 의 `.env` 에 쓸 값: `LLM_BASE_URL=http://192.168.0.20:1234/v1` · `LLM_MODEL=<화면에 보이는 모델 이름>`.

**llama.cpp (llama-server) 를 쓸 때** (포트 8080)
1. 서버를 `llama-server -m <모델 파일> --host 0.0.0.0 --port 8080 --reasoning off` 처럼 띄웁니다 (생각 끄기는 서버 쪽. 판에 따라 `--reasoning-budget 0`). 8080 은 NAS 주소만 받게 막습니다 (Linux 면 예: `sudo ufw allow from <NAS 주소> to any port 8080 proto tcp`).
2. NAS 의 `.env`: `LLM_BASE_URL=http://10.10.10.8:8080/v1` · `LLM_MODEL=<모델 이름>`. 앱이 보내는 `reasoning_effort` 를 서버가 거절하면, 앱이 그 항목을 빼고 한 번 더 묻습니다.

**Windows 방화벽: NAS 주소만 통과**
1. 시작 → "PowerShell" 을 오른쪽 클릭 → 관리자로 실행.
2. Ollama 면: `New-NetFirewallRule -DisplayName "cleancare-llm" -Direction Inbound -Protocol TCP -LocalPort 11434 -RemoteAddress <NAS 주소> -Action Allow`
3. LM Studio 면 같은 명령에서 `11434` 를 `1234` 로 바꿉니다.
4. 처음 켤 때 Windows 가 "액세스 허용" 창을 띄우면 "개인 네트워크" 만 고릅니다 ("공용" 은 끕니다).
5. Windows 방화벽 → 고급 설정 → 인바운드 규칙에서, Ollama·LM Studio 이름으로 "모든 주소 허용" 규칙이 따로 생겼으면 그 규칙을 끕니다 (위의 `cleancare-llm` 만 남깁니다).

**NAS 에 넣기**
1. NAS 의 `deploy/nas/.env` 에 `LLM_BASE_URL`·`LLM_MODEL` 을 적습니다 (`LLM_API_KEY` 는 비워 둡니다).
2. `cd <저장소>/deploy/nas && docker compose up -d` (컨테이너를 새로 만들어야 값이 들어갑니다).
3. 연결 확인: `docker exec cleancare-app node -e "fetch(process.env.LLM_BASE_URL+'/models').then(r=>console.log(r.status),e=>console.log('연결 안 됨'))"` → `200` 이면 됩니다.
4. 관리 화면 → "AI 답변 초안" 에서 "요금이 얼마예요?" 를 넣어 봅니다.
5. 답이 늦으면 `.env` 에 `LLM_TIMEOUT_MS=40000` (40초) 처럼 늘립니다.
6. Qwen3 처럼 "생각"하는 모델은 `LLM_REASONING=off`(기본, 비워 두면 off)로 생각을 끕니다. "생각에 글자 수를 다 써서…" 가 나오면 `LLM_MAX_TOKENS=2000` 처럼 늘립니다.

**FAQ 고치기**
1. NAS 의 `<저장소>/content/ai/faq-ko.md` 를 엽니다.
2. "(여기에 적어 주세요)" 를 실제 요금·서비스·신청서 링크·답변 시간으로 바꿉니다. 금액은 숫자와 단위를 함께 (예: `15,000엔`).
3. 저장하면 다음 질문부터 바로 반영됩니다 (다시 시작하지 않아도 됩니다).

**안 될 때** — 화면의 빨간 글에 이유가 나옵니다.
- "연결하지 못했습니다": PC 가 꺼졌거나 잠자기, Ollama·LM Studio 가 꺼짐, 방화벽, PC 주소가 바뀜.
- "HTTP 404": `LLM_MODEL` 이 PC 에 받은 모델 이름과 다름.
- "초 안에 답하지 않았습니다": 모델이 크거나 PC 가 바쁨 → 더 작은 모델, 또는 `LLM_TIMEOUT_MS` 를 늘림.
- "생각(추론)에 글자 수를 다 써서": `LLM_REASONING` 이 `on` 이면 `off` 로, 그래도 나오면 `LLM_MAX_TOKENS` 를 늘림.

## 11. 카카오 오픈빌더 연결 (비즈니스 인증을 받은 뒤에만)

지금은 꺼져 있습니다 (`/api/kakao/skill` 은 404). 비즈니스 인증 채널·비즈앱이 준비되고, 4장(공개)을 한 뒤에만 켭니다 (카카오는 사내 주소에 들어올 수 없습니다).

1. 긴 무작위 값을 만듭니다 (16자 이상): `node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))"`.
2. `.env` 에 `KAKAO_SKILL_ENABLED=true` · `KAKAO_SKILL_SECRET=<1의 값>` 을 적고 `docker compose up -d`.
3. 오픈빌더 → 스킬 → 새 스킬: URL `https://<PUBLIC_HOSTNAME>/api/kakao/skill` (예 `https://apply.example.jp/api/kakao/skill`).
4. 같은 화면의 헤더 값에 이름 `x-cleancare-skill-secret`, 값 `<1의 값>` 을 넣습니다.
5. 폴백 블록에서 이 스킬을 쓰고, 더보기 → Callback 설정을 켭니다 (기다리는 동안의 글을 적습니다).
   - 카카오의 자동 답은 `faq-only` 뿐입니다. AI 는 FAQ 항목의 번호만 고르고, 손님에게는 FAQ 의 문장이 그대로 갑니다 (맞는 것이 없으면 "담당자가 직접…").
   - `KAKAO_REPLY_MODE` 는 비워 두거나 `faq-only` 로 둡니다. `llm` 을 적으면 앱이 시작하지 않습니다 (로그에 이유가 나옵니다).
   - `faq-only` 에서는 FAQ 의 한 줄이 그대로 답이 되므로, FAQ 를 "기본 청소는 15,000엔입니다." 처럼 완성된 문장으로 적습니다.
   - 관리 화면의 "AI 답변 초안" 은 이 설정과 상관없이 AI 가 쓴 초안을 보여 줍니다 (대표님이 읽고 보냅니다).
6. 손님이 "상담원 연결"·"사람" 이라고 하면 AI 를 부르지 않고 담당자 글을 냅니다. 상담 연결 버튼(플러그인)도 함께 달아 둡니다.
7. 답이 4초 안에 나오면 바로, 늦으면 콜백으로 보냅니다. 콜백 주소의 호스트는 `KAKAO_CALLBACK_HOSTS`(기본 `bot-api.kakao.com`)와 같아야 합니다.
8. 처음 연결한 날, 카카오톡에서 답이 늦을 만한 질문을 하나 보내고 로그를 봅니다: `docker logs cleancare-app 2>&1 | grep "kakao skill:"`.
   - `callback sent to <호스트>` → 잘 됩니다.
   - `callback not allowed: https://<호스트>` → 그 `<호스트>` 를 `.env` 의 `KAKAO_CALLBACK_HOSTS` 에 적고 `docker compose up -d`. (`http://` 로 나오면 카카오 쪽 설정을 확인합니다. https 만 받습니다.)
   - `no callbackUrl` → 오픈빌더의 블록에서 Callback 설정이 꺼져 있습니다 (5단).
   - `callback to <호스트> failed` → 콜백 주소의 5분이 지났거나 카카오 쪽이 거절했습니다. 다시 해 봅니다.
   - 로그에는 호스트만 남고, 콜백 주소의 나머지(토큰)·손님 글은 남지 않습니다.
