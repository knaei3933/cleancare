# Cloudflare Tunnel 로 손님의 입구만 공개하기

밖(손님의 휴대폰·카카오)에서 열리는 것은 **손님의 길만**입니다: `/apply`(신청서와 보내기) · `/my` · `/api/kakao/skill` · 그 화면의 정적 파일. 관리 화면(`/admin`)은 밖에서 **404** 이고, 지금처럼 사내 `http://10.10.10.3:3330/admin` 에서만 씁니다.
공유기의 포트 포워딩은 하지 않습니다. NAS 는 Cloudflare 쪽으로 나가는 연결만 만듭니다.
평소(켜기 전)에는 cloudflared 가 뜨지 않고, 앱도 지금과 똑같이 동작합니다.

## 대표님이 할 일 (두 가지)

### 1. 토큰 파일을 NAS 에 둔다

작업자에게서 받은 터널 `cleancare` 의 토큰을 파일 하나로 둡니다 (`.env` 에는 적지 않습니다. 메신저·메일로 다시 보내지 않습니다). NAS 의 SSH 에서 하나씩:

1. `cd <저장소>/deploy/nas`
2. `mkdir -p secrets-tunnel && chmod 700 secrets-tunnel`
3. `cat > secrets-tunnel/cloudflared-token` → 토큰을 붙여 넣고 Enter → Ctrl+D
4. `sudo chown 65532:65532 secrets-tunnel/cloudflared-token` (cloudflared 컨테이너의 사용자)
5. `sudo chmod 400 secrets-tunnel/cloudflared-token`
6. 작업자에게 "놓았다" 고만 알립니다 (토큰 값은 보내지 않습니다. `cat` 으로 다시 띄우지 않습니다).

- `secrets/`(앱이 읽는 폴더)에는 두지 않습니다. 앱은 이 토큰을 볼 필요가 없습니다.
- `.env` 에 `CLOUDFLARE_TUNNEL_TOKEN=` 이라는 옛 줄이 보여도 **비워 둡니다** (쓰이지 않는 옛 이름. 토큰은 이 파일에만).
- 이미 도는 다른 터널의 컨테이너 `nas-chatbot-cloudflared-existing` 과 그 파일에는 손대지 않습니다 (이 앱의 것은 `cleancare-cloudflared`).

### 2. 카카오 오픈빌더를 설정한다 (비즈니스 인증을 받은 뒤, 작업자가 공개를 켠 뒤)

1. `.env` 에 `KAKAO_SKILL_ENABLED=true` · `KAKAO_SKILL_SECRET=<32자 이상의 무작위 값>` (공개했을 때 32자보다 짧으면 스킬이 503 으로 답하지 않습니다) 이 들어갔는지 확인합니다 (README-ko 11장 1단으로 만든 값).
2. 오픈빌더 → 스킬 → 새 스킬: URL `https://<공개 주소>/api/kakao/skill` (예 `https://apply.example.jp/api/kakao/skill`).
3. 같은 화면의 헤더: 이름 `x-cleancare-skill-secret`, 값은 `KAKAO_SKILL_SECRET` 과 같은 값.
4. 폴백 블록에서 이 스킬을 쓰고, 더보기 → Callback 설정을 켭니다.
5. (선택) 봇 ID 를 `.env` 의 `KAKAO_BOT_ID` 에 넣습니다: 그 봇에서 온 요청만 답합니다. 오픈빌더 화면의 ID(24자리)를 그대로 넣으면 됩니다 (카카오가 보내는 `bot.id` 끝의 `!`·앞뒤 공백은 앱이 떼고 비교합니다). 맞지 않으면 403 이고, 로그에 `kakao skill: rejected bot_id_mismatch status=403 (bot.id len=… last=…)` 한 줄이 남습니다 (카카오가 보낸 bot.id 의 길이·끝 글자의 종류만. 값·설정의 ID 는 남기지 않고, 1분에 한 줄까지). `!` 만 적는 등 맞춘 뒤에 비는 값은 설정의 잘못으로 보아 모두 403 입니다 (`bot_id_config_invalid`).
6. 카카오톡에서 질문을 하나 보내 답이 오는지 봅니다. 자세한 것은 `deploy/nas/README-ko.md` 11장.

## 작업자가 할 일 (참고: 대표님은 하지 않아도 됩니다)

Cloudflare 계정·도메인은 이미 있습니다. 터널 `cleancare` 의 작성과 DNS 등록은 작업자가 합니다.

1. 터널 `cleancare` 를 만들고, Public hostname 을 **하나만**: 공개 이름(예 `apply.example.jp`), Service `HTTP` · `cleancare-app:3331` (3330 이 아닙니다), Path 는 아래 한 줄 그대로 (손님의 길만 통과. 원본 `deploy/nas/cloudflared/ingress.yml`)
   `^/((apply|my|api/kakao/(skill|account))|_next/static/(chunks/[A-Za-z0-9_~-][A-Za-z0-9_~.-]*|chunks/app/(apply|my|_not-found)(/[A-Za-z0-9_~-][A-Za-z0-9_~.-]*)+|chunks/app/(layout|page)-[A-Za-z0-9_~-][A-Za-z0-9_~.-]*|(css|media)(/[A-Za-z0-9_~-][A-Za-z0-9_~.-]*)+|[A-Za-z0-9_~-][A-Za-z0-9_~.-]*/_(build|ssg)Manifest\.js))?$`
2. 토큰을 대표님께 전하고, 위 "1. 토큰 파일" 을 해 받습니다.
3. NAS 의 SSH 에서 `docker version --format '{{.Server.Version}}'` 이 **28 이상**인지 봅니다 (옛 Docker 는 사무실 PC 가 공개 입구 3331 에 바로 닿을 수 있습니다). 낮으면 멈춥니다.
4. `deploy/nas/.env` 에 `PUBLIC_BASE_URL=https://<공개 이름>` (https 만, 경로 없이) 과 `COMPOSE_PROFILES=tunnel`. `APP_BASE_URL` 은 그대로 (관리 화면 링크는 사내 주소).
5. `cd <저장소>/deploy/nas && docker compose --profile tunnel up -d`
   - 바로 `docker logs cleancare-cloudflared 2>&1 | grep -c "Registered tunnel connection"` 이 1 이상인지 봅니다 (토큰은 로그에 나오지 않습니다). 0 이고 `token` 이나 `permission denied` 가 보이면 토큰 파일의 주인(65532)·권한(400)·`PUBLIC_BASE_URL` 을 확인합니다.
   - `PUBLIC_BASE_URL` 이 비어 있으면 cloudflared 는 토큰 파일을 찾지 못해 연결하지 않습니다 (일부러. 앱도 그때는 Cloudflare 헤더로 온 요청을 모두 404).
6. 확인 (하나라도 다르면 `docker compose stop cloudflared`):
   - 터널이 "Healthy". 휴대폰(Wi-Fi 끄고 LTE)에서 `/apply` 가 열리고 `/admin` 은 404. 사무실 PC 에서 `http://10.10.10.3:3330/admin` 에 로그인됨.
   - 손님마다 따로 세는지 (`PUBLIC_PROXY_HOPS` 확인, 처음 한 번): 휴대폰 두 대(둘 다 LTE). A 로 시험 신청을 6번 보내면 6번째에 "짧은 시간에 신청이 너무 많습니다", 바로 B 로 보낸 1번은 됩니다. 시험 신청은 관리 화면에서 거절해 둡니다.

## 터널의 설정을 지키는 사람 (작업자)

- 이 터널(`cleancare`)의 Public hostname 은 **위의 하나만**, Service 는 **`cleancare-app:3331` 만**. 다른 hostname · 다른 Service · Private network(WARP) 를 더하지 않습니다.
  cloudflared 는 NAS 의 LAN(사무실 PC·AI 의 PC 등)에도 닿을 수 있어서, 대시보드에서 hostname 을 하나 더하면 그 서비스가 밖에 나갑니다.
- 그래서 Cloudflare 계정은 2단계 인증을 켜고, 대시보드에 들어갈 수 있는 사람을 작업자로 줄입니다. 바꿀 때는 이 문서의 Path 한 줄과 같은지 다시 봅니다.

## 멈출 때 · 토큰이 샐 때

- 공개만 멈추기: `docker compose stop cloudflared` (사내 3330 은 그대로). 다시 켜지 않으려면 `.env` 의 `COMPOSE_PROFILES=tunnel` 을 지웁니다.
- 토큰이 새면: 작업자가 터널의 토큰을 새로 만들고, 대표님이 "1. 토큰 파일" 을 다시 한 뒤 `docker compose up -d --force-recreate cloudflared`.

## 앱이 지키는 것 (참고)

- 관리 화면·그 API 는 공개 입구에서 404 (터널의 Path 규칙 · 앱의 공개 입구 3331 · middleware 의 세 겹).
- 사내 입구 3330 에 `Cf-Connecting-Ip` 같은 Cloudflare 헤더나 공개 이름으로 온 요청도 손님의 길만 (헤더를 꾸며도 관리 화면이 열리지 않고, 더 좁아질 뿐).
- 보내기 횟수 제한: 신청서는 같은 곳(IP)에서 10분 5번(기본), 카카오는 손님 1명 1분 6번 · 모두 합쳐 1분 60번 · 비밀이 틀린 요청은 같은 곳에서 10분 10번(넘으면 429). `.env` 의 `SUBMIT_LIMIT_*` · `KAKAO_RATE_*` · `KAKAO_AUTH_FAIL_PER_10_MINUTES` 로 바꿉니다.
