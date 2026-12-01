# 클린케어 입주 신청 (move-in-intake)

고객이 웹 폼으로 입주 물품과 **배송 희망 기간**을 보내고, 대표가 확인해 **승인할 때만** 캘린더에 배송 일정이 들어가는 작은 앱.
고객은 신청마다 받는 비밀 링크로 언제든 내용을 확인·변경·취소할 수 있다.

- 기술: Next.js 15 (App Router) + TypeScript + DB 는 둘 중 하나: `DATABASE_URL` 이 있으면 **Postgres**(`pg`), 없으면 **PGlite**(프로젝트 폴더 안에서 도는 Postgres, 기본). 같은 마이그레이션·같은 테스트가 둘 다에서 돈다.
- 캘린더: `CalendarGateway` 인터페이스. 기본은 개발용 가짜(`DevDbCalendar`, DB 표에 저장). `CALENDAR_PROVIDER=google` 로 Google Calendar API 구현(`GoogleCalendarGateway`)으로 바꾼다 (아래 "Google 캘린더에 연결하기"). 실제 Google 에는 아직 연결해 본 적이 없다.
- 화면 언어: 고객·대표 모두 한국어. 주소·맨션 이름 칸은 일본어로 입력.

## 로컬에서 띄우기

```sh
pnpm install --frozen-lockfile --ignore-scripts   # .npmrc 에도 ignore-scripts=true
npm run hash-password            # 비밀번호를 두 번 입력 → 해시 한 줄이 나온다
# 아래 두 값을 셸 환경 변수나 .env.local 에 넣는다 (.env.local 은 git 에 올리지 않음)
#   ADMIN_USERNAME=owner
#   ADMIN_PASSWORD_HASH=scrypt:32768:8:1:....
npm run build && npm start       # http://127.0.0.1:3471  (커스텀 서버 server.mjs)
npm run dev                      # 개발용 (같은 server.mjs, 핫 리로드)
```

- 고객 폼: `http://127.0.0.1:3471/apply` (대표가 카카오톡으로 이 링크를 보낸다)
  - 렌탈 신청은 이 폼 하나로 받는다 (예전의 `/rental` 링크로 와도 `/apply` 로 보낸다. 사내에서만: 공개 입구·cloudflared 는 `/apply`·`/my` 만 연다). 카카오 채널 메뉴 등 저장소 밖의 신청 링크는 `/apply` 로 바꿔 둔다.
  - 공개 주소의 `/rental` 이 404 인 것은 일부러다: 공개 입구는 손님 길(`/apply`·`/my`)만 열고, 옛 링크를 위해 ingress 를 넓히지 않는다 (밖에 도는 링크는 `/apply` 로 바꾼다).
  - 필수 항목에 **우편번호**(`123-4567` 또는 `1234567` 만, 전각 숫자·전각 하이픈은 반각으로 바꿈)·**이용 부동산(부동산 이름 또는 "부동산 없이 직접 신청")**·**배송 후보일(1~10일, 날마다 오전 8–13시 / 오후 13–19시, 둘 다 가능)** 가 있다. 이 칸들이 생기기 전의 신청은 DB 의 값을 바꾸지 않고, 화면에서 비어 있는 것으로 보인다 (이용 부동산은 전처럼 이름 또는 `-`). 그런 신청을 고객이 고칠 때는 새 칸을 비워 둬도 저장된다 (채우면 검사한다). DB 의 신청 표는 그대로다 (`data` jsonb 에 키를 더할 뿐).
  - **form-v3** (`feat/form-v3`):
    - 우편번호 7자리를 넣으면 주소(도도부현·시구정촌·동네)가 자동으로 들어간다. 서버가 zipcloud(일본 우편 데이터, 무료)에 **숫자 7자리만** 묻는다 (고객의 IP·다른 입력값은 보내지 않는다). 같은 곳(IP)에서 10분에 30번까지, 결과는 하루 기억. 실패해도 주소를 직접 적을 수 있고, 들어간 주소는 고칠 수 있다. `POSTAL_PROVIDER=zipcloud`(기본) · `fake`(밖에 묻지 않는 시험용) · `off`.
    - **오토록(공동현관 자동 잠금)** 있음/없음/잘 모름 (필수, 한국어 설명을 붙임).
    - **이용 부동산**은 드롭다운: 대표가 `/admin/agencies` 에서 더하고 지우는 목록 + `기타 (목록에 없는 부동산)`(이름을 적음) + `부동산 없이 직접 신청`. 신청에는 이름을 그대로 저장한다 (목록에서 지워도 남는다). 처음 목록은 비어 있다.
    - 연락처는 **카카오톡 ID(필수)** 와 **전화번호(선택)** 로 나눴다. 예전의 한 칸 연락처는 그대로 남고 관리 화면에 "연락처 (예전)" 으로 보인다.
    - **기본 가전은 4가지 모두** 늘 골라진 채 (뺄 수 없다). 서버도 보낸 값과 상관없이 설정의 전부로 저장한다 (`basicAppliances.min/max` 는 이제 쓰지 않는다).
    - 고칠 곳이 있으면 가장 위의 칸으로 자동으로 옮기고, 둘 이상이면 폼 위에 "어느 칸의 무엇" 목록이 나온다 (누르면 그 칸으로). 칸 아래에도 오류가 나온다.
    - 예전 신청을 고칠 때 새 칸(카카오톡 ID·오토록)은 비워 둬도 저장된다 (채우면 검사한다).
    - 스프레드시트는 **열을 늘리지 않았다**: "연락처" 칸에 `카카오톡 ID: … / 전화: …`, "엘리베이터" 칸에 `있음, 오토록 있음` 처럼 함께 쓴다 (본번 시트의 머리글을 바꾸지 않아도 된다).
  - 예전의 "희망 시간대(오전/오후/상관없음)" 는 이제 묻지 않는다 (후보일마다 고르므로). 예전 신청의 값은 그대로 남고 관리 화면에 보인다.
  - 글자 칸의 제어 문자는 저장 전에 뺀다 (여러 줄 칸 — 추가 가전·렌탈 가구·기타·대표 메모·거절 이유 — 은 줄바꿈만 남긴다).
- 대표 화면: `http://127.0.0.1:3471/admin` (로그인 필요)
- 데이터: `data/pglite/` (git 제외). 다른 곳에 두려면 `DATA_DIR=/경로`. Postgres 를 쓰려면 `DATABASE_URL=postgres://…` (그러면 `DATA_DIR` 은 안 씀).
- 듣는 주소·포트: `HOST`(기본 127.0.0.1)·`PORT`(기본 3471).
- **`next start` 를 직접 쓰지 말고 `npm start`(server.mjs)** 를 쓴다. server.mjs 가 요청을 보낸 곳(IP)을 정해 앱에 넘긴다. `next start`·`next dev` 로 직접 띄우면 앱은 보낸 곳을 모두 하나("direct")로 센다 (안전하지만, 한 사람이 잠기면 모두 잠긴다).
- 서버를 띄울 때 예전 시간대 id(직전 버전의 `pm1`·`pm2`·`eve`)가 남은 신청은 자동으로 옮긴다: 시작이 13시 전 → 오전(am), 13시부터 → 오후(pm), 모르는 id → 시간대 없음(종일). 옮긴 신청은 목록 위로 올라오고(확인 표시), 기록에 `time_slot_migrated`(전/후)가 남고, 캘린더가 다시 맞춰진다. 대표는 그 신청을 열어 시간대를 확인한다. 가능하면 대표의 시험은 새 `DATA_DIR` 로 한다.

## 흐름

**고객**
1. `/apply` 에서 항목과 배송 희망 기간(시작일·마지막 날)을 입력 → 그 기간의 날이 달력으로 나온다 → 받을 수 있는 날을 눌러 고르고(처음엔 오전·오후 둘 다) 날마다 시간대를 끄고 켠다 → `신청 보내기`
2. 화면에 **내 신청 링크**(`/my#t=…`)가 한 번 나온다. 저장해 두라고 안내.
3. 링크를 열면 상태(확인 중 / 배송일 확정 / 변경 확인 중 / 취소 요청 확인 중 / 취소됨 / 접수 불가), 확정된 배송일·시간대가 보인다. 거절되었으면 대표의 코멘트가 보인다.
4. `신청 내용 바꾸기` → 폼을 고쳐 저장. 승인 후에 바꾸면 "변경 확인 중"으로 돌아간다.
5. 취소 (오너 결정: 대표가 한 번 승인한 것은 고객 혼자 취소할 수 없다. 이것으로 수수료가 붙고 안 붙고를 나눈다)
   - 승인 전: `취소하기` → **바로 취소** (수수료 없음, 캘린더에는 아무것도 없음).
   - 승인 후 (승인 뒤 바꿔서 재승인 대기인 것도): `취소 요청하기` → **취소 요청**만 된다. 대표가 확인(취소 승인)해야 취소가 확정되고 일정이 지워진다. 요청에는 "수수료 있음" 표시가 남고, 화면에 "이미 승인한 신청이라 취소 수수료가 붙습니다. 금액은 대표가 따로 연락" 이 나온다 (금액은 정하지 않음). 요청한 뒤에는 내용을 바꿀 수 없다.
   - 대표가 처리하기 전이면 `취소 요청 거두기` 로 요청을 거둘 수 있다 (일정은 승인된 그대로 남고, 요청·수수료 표시만 없어진다).

**대표**
1. `/admin/login` 에서 로그인 (12시간 유지. 같은 기기·같은 곳에서 여러 번 틀리면 그 곳만 잠시 잠김)
2. `/admin` 목록: 새 신청·변경·취소 요청은 위로 올라오고 빨간 점이 붙는다.
3. 상세 화면에 고객의 후보일·시간대가 나온다. 후보 버튼을 누르면 배송일·시간대 칸에 들어간다 (후보 밖의 날도 희망 기간 안이면 고를 수 있다). 배송일(고객 희망 기간 안, 입주일 이후)·**시간대(오전 8시~오후 1시 / 오후 1시~7시 중 필수)**·할인 적용·용량 업 적용·메모를 정하고 `승인하고 캘린더에 넣기`.
4. 고객이 승인 후 바꾸면 바뀐 항목(전→후)이 나오고, 다시 승인하면 일정이 새 내용으로 바뀐다.
5. 고객이 (승인 후에) 취소를 요청하면 `고객의 취소 요청` 칸과 수수료 안내가 나온다 → `취소 승인` 으로 취소 확정·일정 삭제. 금액은 대표가 고객에게 따로 연락한다.
6. 받을 수 없는 신청은 `이 신청 거절하기` → **이유(필수)** 를 적어 거절. 고객의 링크 화면에 이유가 보인다 (자동 발송은 없음). 일정이 있었으면 지운다.
7. 고객이 링크를 잃어버리면 `링크 다시 만들기` (예전 링크는 바로 무효).
8. `/admin/calendar` (개발용): 가짜 캘린더에 들어간 일정을 본다.

## 규칙 (설정 `config/intake-options.json`)

| 키 | 지금 값 | 뜻 |
|---|---|---|
| `delivery.minRangeDays` | 7 | 희망 기간은 **양끝 포함 7일 이상** (예: 12/5~12/11 은 통과, 12/5~12/10 은 거절) |
| `delivery.minStartOffsetDays` | 1 | 시작일은 **오늘(일본 시간) + 1일 이후** = 내일부터 |
| `delivery.maxRangeDays` | 60 | 희망 기간은 60일 이내 |
| `delivery.maxFutureDays` | 730 | 시작일은 오늘부터 2년 안 |
| `delivery.maxCandidates` | 10 | 배송 후보일은 1~10일 (날마다 시간대 1~2개). 후보를 바꾸지 않은 수정은 "내일 이후" 검사를 다시 하지 않는다 |
| `moveIn.maxPastDays` / `maxFutureDays` | 365 / 730 | 입주일은 1년 전 ~ 2년 뒤 사이 |
| `submitLimit.max` / `windowMinutes` | 5 / 10 | 같은 곳(IP)에서 10분 동안 신청 5건까지 |
| `timeSlots` | am 08:00–13:00, pm 13:00–19:00 | 승인 때 둘 중 하나를 반드시 고른다 |
| `delivery.timeZone` | Asia/Tokyo | "오늘" 과 캘린더 시간대 기준 |

- **배송은 입주일보다 앞설 수 없다**: 희망 시작일 ≥ 입주일 (폼과 서버 모두), 승인 배송일 ≥ 입주일 (서버).
- 고객이 범위를 바꾸지 않고 다른 항목만 고칠 때는 "시작일은 내일 이후" 검사를 다시 하지 않는다 (배송일이 가까워져도 연락처 등을 고칠 수 있게). 입주일과의 관계는 항상 검사한다.
- 서비스 이용 종류는 `파이팅렌탈`·`기타` 두 가지.
- 선택지는 같은 파일에서 바꾼다. **`id` 는 저장에 쓰이므로 한번 쓴 id 는 바꾸지 말고 `label` 만 바꾼다.** 바꾼 뒤 서버를 다시 시작.

## 상태와 캘린더

| 신청 상태 | 캘린더 |
|---|---|
| 승인 대기 (처음) | 일정 없음 |
| 승인됨 | 일정 있음 (오전 8–13시 또는 오후 13–19시) |
| 재승인 대기 (승인 후 고객이 변경) | 기존 날짜 그대로, 제목 앞에 `[변경 요청·재승인 대기]`. 다시 승인하면 표시를 떼고 새 내용·날짜로 |
| 승인 전 고객이 취소 | 바로 취소 확정. 일정 없음 (캘린더는 건드리지 않음) |
| 취소 요청 (승인 후만) | 일정은 그대로, 제목 앞에 `[취소 요청·확인 대기]`, 설명에 수수료 안내 |
| 취소 요청을 고객이 거둠 | 일정은 그대로, 표시만 뗀다 |
| 취소 확정 (대표가 취소 승인) | **일정을 지운다** |
| 거절 (대표, 코멘트 필수) | 일정이 있었으면 **지운다**. 고객 링크 화면에 코멘트 |

- "승인 전/후" 는 대표가 한 번이라도 승인했는가(`approved_at`)로 나눈다. 이 규칙 전에 들어온 취소 요청은 수수료 표시 없이 그대로 둔다.
- 취소 요청 중에는 고객의 수정·대표의 배송 승인을 막는다 (대표는 취소 승인 또는 거절).
- 중복 방지: 일정의 키 = 신청 id. 몇 번 반영해도 같은 일정 하나만 고친다.
- 캘린더 반영은 DB 저장이 끝난 뒤에 한다. 실패해도 신청 상태는 그대로 두고 `캘린더 반영 실패` 표시 + `캘린더 다시 반영` 버튼.
- **겹침 대책**: 신청별로 반영을 한 줄로 세우고, 반영 뒤 읽었던 version 이 그대로일 때만 결과를 기록한다. 그 사이 상태가 바뀌었으면(다른 프로세스 포함) 다시 읽어 최신 상태로 맞춘다. 그래서 느린 승인 반영과 취소가 겹쳐도 끝에는 일정이 남지 않는다. (5번 안에 안정되지 않으면 `SYNC_UNSTABLE` 로 실패 표시)
- 대표가 보던 사이에 고객이 바꾸면(버전이 다르면) 승인·거절·취소 승인을 거절하고 새 내용을 보라고 한다.
- 기록(`application_history`): 신청·변경(전/후)·승인·취소 요청·취소 승인·거절(코멘트)·링크 재발급·캘린더 실패.

## 보안·개인정보

- 대표 비밀번호: scrypt 해시(`ADMIN_PASSWORD_HASH`)로만 보관. 세션 토큰은 무작위 256비트, DB 에는 SHA-256 해시만. 쿠키는 HttpOnly·SameSite=Lax (운영에서는 Secure).
- **비밀번호를 바꾸면** (`ADMIN_PASSWORD_HASH` 를 바꾸고 다시 시작) 기존 세션은 모두 무효가 된다. 세션에 비밀번호 해시의 지문을 묶어 두기 때문.
- **로그인 잠금은 보낸 곳별**: 같은 곳+같은 아이디 5번, 같은 곳 10번 틀리면 그 곳만 1분 잠금, 또 틀리면 2·4·8…분(최대 60분). 다른 곳에서는 바로 로그인할 수 있으므로, 남이 대표를 잠글 수 없다. 기록은 DB(`login_attempts`, 보낸 곳은 해시)에 있어 재시작해도 남고, 성공하면 지워진다. 마지막 실패에서 하루가 지나면 기록을 지운다(횟수·잠금 배수가 처음으로). 아이디 전체를 잠그는 방식은 일부러 쓰지 않았다 (누구나 대표를 잠글 수 있게 되므로). 여러 곳에서 나눠 시도하는 공격은 12자 이상 비밀번호와 scrypt 로 버틴다.
- **보낸 곳 판별 (`TRUSTED_PROXY_HOPS`)**: server.mjs 가 소켓 주소와 믿는 프록시 단 수로 정한다. 손님이 보낸 `x-intake-client` 헤더는 지우고 다시 쓴다.
- **공개 입구 (`PUBLIC_PORT`·`PUBLIC_BASE_URL`·`PUBLIC_PROXY_HOPS`)**: 적으면 server.mjs 가 두 번째 포트를 연다. `PUBLIC_BASE_URL` 은 `https://<이름>` 만 (http·포트·경로는 시작을 멈춘다. 예전 이름 `PUBLIC_HOSTNAME` 도 읽는다). 그 포트는 그 이름으로 온 손님의 길(`/apply`·`/my`·`/api/kakao/skill`·정적 파일)만 받고 나머지(관리 화면 포함)는 404. 단수는 입구마다 따로 (사내 `TRUSTED_PROXY_HOPS`, 공개 `PUBLIC_PROXY_HOPS` 기본 1). `middleware.ts` 가 한 번 더 막는다. NAS 는 `TUNNEL.md` (cloudflared 는 `--profile tunnel` 일 때만, 토큰은 파일).
  - `0` (기본): `X-Forwarded-For` 를 믿지 않고 **소켓 주소**를 쓴다. 프록시 없이 바로 열 때, 그리고 로컬.
  - `1`: 앞에 프록시(nginx/Caddy) 1단. 그 프록시가 붙인 `X-Forwarded-For` 의 **마지막** 항목을 쓴다. nginx 는 `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`(덧붙이기) 또는 `$remote_addr`(덮어쓰기) 둘 다 된다. 앱은 `HOST=127.0.0.1` 로 두어 프록시만 닿게 한다.
  - `2`: CDN → nginx → 앱처럼 2단. 오른쪽에서 두 번째. (Cloudflare 등 CDN 의 주소 범위만 nginx 에 닿게 막아 둘 것)
  - 단 수를 실제보다 **크게** 잡으면 손님이 꾸민 값을 믿게 되고, **작게** 잡으면 모두가 프록시 주소 하나로 세어져(신청 제한·로그인 잠금을 다 같이 받음) 불편해진다. 0~5 만 허용.
- **신청 횟수 제한**: 같은 곳에서 10분에 5건 (설정). 보낸 곳은 해시로만 저장하고 하루 지난 기록은 지운다.
- 고객 비밀 링크: 무작위 256비트 토큰, DB 에는 SHA-256 해시만. 토큰은 URL 의 `#` 뒤에 있어서 서버 접근 로그·Referer 로 가지 않는다.
- 대표 화면과 대표 동작(승인·취소 승인·거절·링크 재발급·캘린더 재반영)은 모두 서버에서 세션을 확인한다. 로그인이 없으면 `/admin/login` 으로 보낸다.
- 앱은 개인정보를 로그로 찍지 않는다. 캘린더 실패 기록에는 오류 코드만 남긴다.
- 테스트·예시 값은 모두 가상의 값.

## 테스트

```sh
npx vitest run       # 검사·신청·승인·변경·취소 요청/승인·거절·겹침·토큰·로그인 잠금·세션·보낸 곳·Google(가짜 서버)·DB·동의·보관 기간
npx tsc --noEmit
# 같은 테스트를 Postgres 에서: 버릴 Postgres 를 띄우고 TEST_DATABASE_URL 을 준다 (테스트마다 새 schema, 끝나면 지움)
docker run -d --name intake-pg-test -e POSTGRES_PASSWORD=<임시값> -p 127.0.0.1:55432:5432 postgres:17-alpine
TEST_DATABASE_URL=postgres://postgres:<임시값>@127.0.0.1:55432/postgres npx vitest run
docker rm -f intake-pg-test
```

## Google 캘린더에 연결하기

코드(`src/lib/calendar/google.ts`)는 있다. 테스트는 가짜 서버로만 했고, 실제 Google 에는 연결해 본 적이 없다.

### 일정에 들어가는 내용 (개인정보 최소)

- 제목: `입주 배송 #<신청번호 8자> 오전|오후` (변경·취소 요청 중이면 앞에 `[변경 요청·재승인 대기]`/`[취소 요청·확인 대기]`).
- 설명: 신청번호와 관리 화면 주소(`APP_BASE_URL` 을 정하면 전체 URL), 입주일, 주소·맨션·호실, 엘리베이터, 인원, 서비스, 가전·가구·시트·자전거·기타, 할인/용량 업 적용, 대표 메모.
- **넣지 않는 것**: 이름, 연락처(카카오 ID), 이용 부동산, 입국 형태, 고객의 비밀 링크(토큰). 이것들은 관리 화면에서 본다. 대표 메모에 개인정보를 적으면 일정에 들어가니 조심한다.
- 시각: `Asia/Tokyo` 로 넣고 `timeZone: "Asia/Tokyo"` 를 명시한다. 캘린더 표시 시간대가 `Asia/Seoul` 이어도 둘 다 UTC+9 라 같은 시각으로 보인다.
- **캘린더를 "일반 공개"로 하지 않는다.** 공개하면 주소가 든 일정을 누구나 볼 수 있다. 공유는 대표·가족·서비스 계정에게만.

### 대표가 할 일 (서비스 계정, 권장)

1. 배송용 Google 캘린더를 정한다 (이미 있음). 캘린더 설정 → "캘린더 통합" 의 **캘린더 ID** 를 적어 둔다. 공개 설정은 끈 채로 둔다.
2. Google Cloud 콘솔에서 프로젝트를 만들고 **Google Calendar API** 를 사용 설정한다.
3. "IAM 및 관리자 → 서비스 계정" 에서 서비스 계정을 만들고, **키(JSON)** 를 하나 만들어 내려받는다. 이 파일은 비밀이다: 저장소·채팅·메일에 올리지 않고, 서버의 저장소 밖 폴더에 권한 600 으로 둔다.
4. 1의 캘린더 → "특정 사용자와 공유" 에 서비스 계정 이메일(`…@….iam.gserviceaccount.com`)을 넣고 **"일정 변경"** 권한을 준다. (도메인 전체 위임은 필요 없다)
5. 서버의 환경 변수를 정하고 다시 시작한다:

| 변수 | 값 |
|---|---|
| `CALENDAR_PROVIDER` | `google` (없으면 `fake`) |
| `GOOGLE_CALENDAR_ID` | `<calendar-id>` (1에서 적은 값) |
| `GOOGLE_SERVICE_ACCOUNT_KEY_FILE` | `/저장소 밖/경로/key.json` |
| `APP_BASE_URL` (선택) | `https://<앱 주소>` — 일정 설명의 관리 화면 링크용. `PUBLIC_BASE_URL` 이 없으면 FAQ 의 `{{APPLY_URL}}`(신청서 링크)에도 쓴다: https 일 때만, 경로는 버리고 `<origin>/apply` (http·사내 주소면 쓰지 않고 카카오톡 채팅 안내로) |

6. 시험용 신청 하나를 승인 → Google 캘린더에 `입주 배송 #… 오전/오후` 가 생기는지, 취소 승인 → 지워지는지 본다. 실패하면 관리 화면에 `캘린더 반영 실패 (코드 GOOGLE_403)` 처럼 나온다: 403 = 공유 권한 없음, 404 = 캘린더 ID 틀림, `GOOGLE_AUTH` = 키 파일 문제.
   - 서버를 `CALENDAR_DEBUG_LOG=1` 로 띄우면 Google 호출마다 `[calendar] PATCH cc… -> 404` 처럼 **방법·일정 id·상태 코드만** 한 줄씩 찍힌다 (토큰·캘린더 ID·내용은 안 찍힘).
   - 처음 승인에서 `PATCH … -> 404` 다음 `POST … -> 403` 이면: 키와 API 는 되지만 **서비스 계정에 "일정 변경" 권한이 없다** → 캘린더 공유 설정에서 서비스 계정의 권한을 "일정 변경"으로 바꾼다 (2026-11-27 첫 시험에서 이렇게 나왔다).

권한(scope)은 `https://www.googleapis.com/auth/calendar.events` 하나만 쓴다 (일정 읽기·쓰기, 캘린더 자체 설정은 못 바꿈).

### OAuth 로 할 때 (대안)

서비스 계정을 못 쓸 때. Google Cloud 에서 OAuth 클라이언트(웹 애플리케이션)를 만들고, 대표 계정으로 한 번 동의해서 **refresh token** 을 받는다 (scope 는 `calendar.events` 만). 동의 화면을 "테스트" 로 두면 refresh token 이 7일 뒤 만료되므로 "프로덕션" 으로 게시한다. 환경 변수: `CALENDAR_PROVIDER=google`, `GOOGLE_CALENDAR_ID`, `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `GOOGLE_OAUTH_REFRESH_TOKEN`. (refresh token 을 받는 화면은 이 앱에 없다 — Google 의 OAuth Playground 등으로 받는다)

### 동작 (개발자용)

- 일정 id = `"cc" + 신청 UUID 의 16진수 32자` (Google 규칙 a–v·0–9 에 맞음). `extendedProperties.private.applicationId` 에도 신청 id.
- upsert: `PATCH events/{id}` (지운 일정도 `status: confirmed` 로 되살림) → 404 면 `POST events`(id 지정) → 409(동시에 생김)면 다시 PATCH.
- remove: `DELETE events/{id}`, 404·410 은 성공.
- 종일 일정(시간대 없음)은 `start.date`/`end.date`(다음 날). 시간대 일정은 `dateTime` + `timeZone`.
- 오류는 코드만(`GOOGLE_<상태>`, `GOOGLE_NETWORK`, `GOOGLE_AUTH`). 요청·응답 본문과 토큰은 기록하지 않는다.
- 토큰: 서비스 계정은 RS256 JWT → `oauth2.googleapis.com/token`, 만료 1분 전까지 재사용.

## 스프레드시트와 동기화 (두 방향)

신청 하나 = 시트 한 행 (A 열 `신청 ID` 로 행을 찾아 덮어쓴다. 행은 늘리지 않는다). 기본은 꺼짐.

- **앱 → 시트**: 신청·변경·승인·거절·취소(요청 포함) 때마다 1.5초 안에, 그리고 정기적으로 앱의 값을 쓴다. 바뀐 칸만 쓴다. 값은 글자 그대로(RAW) 넣어 `=…` 도 수식이 되지 않는다.
- **시트 → 앱**: `SHEETS_SYNC_INTERVAL_SECONDS`(기본 180초)마다 읽는다. 머리글에 `✎` 가 붙은 칸만 앱에 넣는다:
  - `상태 ✎` 를 `승인됨`(그 행의 `확정 배송일 ✎`·`확정 시간대 ✎`·`할인 적용 ✎`·`용량 업 적용 ✎`·`메모 ✎` 로) / `거절됨`(`거절 이유 ✎` 필수, 고객 화면에 보임) / `취소됨`(고객의 취소 요청이 있을 때만) 으로 바꾸면, 관리 화면의 승인·거절·취소 승인과 **같은 처리**를 지나간다 (캘린더·고객 링크 화면·기록 모두 같음. 기록에 "(스프레드시트에서)").
  - `메모 ✎` 는 따로 고쳐도 들어간다 (승인된 신청이면 캘린더 설명도).
  - 승인 대기 행의 배송일·시간대·할인·용량 업·거절 이유는 "초안"으로 남겨 둔다 (상태를 바꿀 때 읽음).
  - 그 밖의 칸(이름·주소 등)을 고친 것은 버리고 앱의 값으로 다시 쓴다.
- **겹침 = 앱이 이긴다**: 시트가 마지막으로 쓴 뒤 앱에서 그 신청이 바뀌었으면(고객의 변경 등) 시트의 상태 변경은 넣지 않는다. 메모는 앱에서도 메모가 바뀌었을 때만 겹침으로 본다. 넣지 못한 변경은 `동기화 알림` 칸에 이유가 적히고, 관리 목록 위로 올라오고(빨간 점), 기록에 "시트에서 고친 것을 넣지 않음" 이 남는다.
- **안전**: 열은 1행의 머리글 **이름**으로 찾는다. 대표가 열을 새로 넣거나 순서를 바꿔도 된다 (대표가 넣은 열은 읽지도 쓰지도 않는다). 이 앱의 머리글(37개, `✎` 포함)이 하나라도 없거나 이름이 바뀌었거나 두 번 있으면, 그 회는 **읽지도 쓰지도 않고** 관리 목록의 동기화 줄에 `SHEETS_HEADER_MISMATCH` 와 없는 머리글의 이름을 보인다 (빈 시트면 머리글부터 쓴다). 앱에 없는 신청 ID 의 행(보관 기간으로 지운 것)은 이 앱의 열만 비운다.
- 시트에 닿지 않아도 앱은 그대로 돈다. 상태는 관리 목록 위 "스프레드시트 동기화" 줄에 (오류 코드만).
- 시트를 편집할 수 있는 사람은 승인·거절을 할 수 있는 사람과 같다. 시트는 대표·서비스 계정에게만 공유하고 "링크가 있는 모든 사용자" 로 열지 않는다.

### 대표가 할 일

1. Google Cloud 콘솔의 (캘린더와) 같은 프로젝트에서 **Google Sheets API** 를 사용 설정한다.
2. 시트 → 공유 → 서비스 계정 이메일(`…@….iam.gserviceaccount.com`)을 **편집자** 로 넣는다. 이메일은 관리 화면 `/admin` 의 "스프레드시트 동기화" 줄(켠 뒤), Google Cloud 콘솔 "IAM 및 관리자 → 서비스 계정", 또는 키 파일의 `client_email` 에서 볼 수 있다.
3. 시트 탭은 비워 두거나, 이 앱이 만든 머리글(1행 첫 칸 `신청 ID`)인 채로 둔다.
4. 환경 변수: `SHEETS_PROVIDER=google`, `SHEETS_SPREADSHEET_ID=<시트 URL 의 /d/ 와 /edit 사이>`, `SHEETS_SHEET_GID=0`(URL 의 `#gid=`), 키는 캘린더와 같은 `GOOGLE_SERVICE_ACCOUNT_KEY_FILE`. 선택: `SHEETS_SYNC_INTERVAL_SECONDS`(60~3600).

권한(scope)은 `https://www.googleapis.com/auth/spreadsheets`. 서비스 계정은 공유받은 시트에만 닿는다. 시험(vitest)은 메모리의 가짜 시트와 가짜 Google 서버로만 하고 실제 시트에는 쓰지 않는다.

## DB: PGlite / Postgres

- `src/lib/db.ts`: `DATABASE_URL` 이 있으면 `pg` Pool, 없으면 PGlite. `postgres://`·`postgresql://` 가 아닌 값이면 시작하지 않는다 (오타로 PGlite 에 조용히 쓰지 않게).
- 마이그레이션(`SCHEMA`, `create/alter … if not exists`)은 시작할 때 자동. Postgres 에서는 `pg_advisory_xact_lock` 을 잡고 한 트랜잭션으로 돌려서, 프로세스가 동시에 떠도 겹치지 않는다.
- 서버는 시작할 때(`instrumentation.ts`) DB 연결·마이그레이션·보관 기간 삭제를 하고, 설정이 잘못되었으면 멈춘다 (첫 요청을 기다리지 않음).
- 시간 제한: 연결 10초, 문장 하나 30초, 트랜잭션 안에서 멈춘 연결 60초. DB 에 닿지 않으면 10초 뒤 `startup failed: … connection timeout` 으로 멈춘다 (Docker 는 다시 띄운다).
- 비밀번호는 `DATABASE_URL` 에 넣지 않고 `PGPASSWORD` 로 준다 (`@ / : # %` 같은 문자를 URL 인코딩할 필요가 없다). URL 에 비밀번호가 있으면 그것을 쓴다.
- 동시에 오는 요청: 신청 횟수 제한은 보낸 곳마다 `pg_advisory_xact_lock` 으로 한 줄로 세워 센다. 로그인은 보낸 곳마다 같은 잠금으로 한 줄로 세워, 잠금 확인 → 비밀번호 검사 → 실패 기록을 한 트랜잭션에서 한다 (동시에 보내도 5번째에서 멈춘다). 실패 수는 DB 안에서 한 문장(`failures = failures + 1`)으로 더한다. (PGlite 는 연결이 하나라 원래 한 줄)
- 지금 PGlite 에 있는 데이터를 Postgres 로 옮기는 도구는 없다 (시험 데이터뿐이라 공개는 빈 DB 로 시작).

## 동의 (두 가지, 둘 다 필수)

신청서·고치기 화면에 체크 두 개. 각각 "전문 보기" 로 문구 전체가 펼쳐진다 (`src/lib/consent.ts`, 문구는 `drafts/privacy-consent-ko.md` 의 안 — **전문가 검토 전 초안**).

1. **개인정보 수집·이용** — 수집 항목, 이용 목적, 보관 기간, **보관·처리하는 곳**(신청 관리 시스템 + 신청 관리용 Google 스프레드시트(Google LLC, 미국), 공개하지 않고 대표·서비스 계정에만 공유), 제3자 제공, 안전 관리, 본인의 권리, 문의처
2. **Google 캘린더(Google LLC, 미국)에 기록** — 들어가는 항목 / 들어가지 않는 항목(이름·연락처·이용 부동산·입국 형태), 보는 사람

| 설정 (환경 변수) | 문구에 들어가는 곳 | 비우면 |
|---|---|---|
| `BUSINESS_NAME` | 사업자 이름 | (미정) |
| `PRIVACY_CONTACT` | 연락 방법 (문의처) | (미정) |
| `RETENTION_DAYS_DONE` / `RETENTION_DAYS_CLOSED` | 보관 기간 ("배송일로부터 N일 뒤 지웁니다") | (미정) |

- 신청에는 **동의한 시각과 문구의 판**이 남는다 (`consent_privacy_version/_at`, `consent_calendar_version/_at`). 판 = `privacy-v2-<문구 전체 SHA-256 앞 12자>` (v2 = 스프레드시트를 더한 틀, 2026-12-01) — 문구가 한 글자라도 바뀌면 판이 바뀐다. 대표 상세 화면에 보인다.
- 화면이 보여 준 판을 숨은 칸으로 함께 보내고, 서버의 지금 판과 다르면 저장하지 않고 "동의 문구가 바뀌었습니다" 를 보인다.
- 고객이 고칠 때도 두 체크를 다시 받는다. 판이 같으면 처음 동의 시각을 그대로 두고, 판이 바뀌었으면 새 판·새 시각으로 바꾸고 기록(`consent_renewed`)을 남긴다.
- 동의를 나누기 전의 신청은 기록이 비어 있다 ("기록 없음").
- 문구의 틀(문장)을 고치면 `consent.ts` 의 `TEMPLATE` 에서 **그 종류의** 번호만 올린다 (privacy 2, calendar 1). 안 바꾼 쪽의 판은 그대로라 다시 동의받지 않는다. 예: ① 에 스프레드시트를 더했을 때 ② 캘린더의 판(`calendar-v1-b22328e40a94`, 설정이 비었을 때)은 그대로.

## 보관 기간이 지난 신청 지우기

- `RETENTION_DAYS_DONE` (배송 완료) · `RETENTION_DAYS_CLOSED` (거절·취소). **비어 있으면 아무것도 지우지 않는다 (기본은 끔).** 1 이상의 정수만 받고, 이상한 값(`0`, `abc`, `1.5`…)이면 서버가 시작하지 않는다.
- 배송 완료 = 승인 상태이고 취소 요청이 없는 신청. **배송일 + N일 이 되는 날(일본 시간 0시)부터** 지운다. (예: 배송일 12/7, N=30 → 1/6 0:00 부터. 1/5 23:59 에는 남는다)
- 거절·취소 = 거절·취소한 시각의 **일본 날짜 + N일** 이 되는 날부터.
- 승인 대기·변경 확인 중·취소 요청 중인 신청은 지우지 않는다.
- **지우는 방법: 신청 행을 통째로 지운다** (처리 기록 `application_history` 도 함께). 남기는 것은 `retention_purges` 의 "언제·어느 쪽(done/closed)·며칠 기준·몇 건" 뿐 (신청 id·개인정보 없음). 개인정보 칸만 비우는 방식은 처리 기록(변경 전/후 값·거절 코멘트)에도 개인정보가 있어 빠뜨리기 쉬워서 고르지 않았다.
- **캘린더 일정은 건드리지 않는다.** Google 캘린더에 남은 지난 일정(주소 포함)은 대표가 따로 정리한다.
- 거절·취소 때 **일정 삭제가 실패해 남아 있는 신청은 지우지 않는다** (승인된 적이 있고, 캘린더가 지금 상태로 맞춰졌다고 기록되지 않은 것). 지우면 주소가 든 일정이 남고 "캘린더 다시 반영" 도 할 수 없기 때문. 대표가 관리 화면에서 "캘린더 다시 반영" 을 해서 지워지면 다음 번에 지운다. 남긴 건수는 서버 로그에 `retention: … kept (calendar event not removed yet)=N` 으로 나온다 (건수만).
- 서버가 시작할 때 한 번, 그 뒤 1시간마다 돈다.
- 백업(아래)에는 지우기 전의 데이터가 `BACKUP_KEEP_DAYS` 동안 남는다.

## 공개 (Docker: app · Postgres · Caddy · 백업)

`Dockerfile`, `docker-compose.yml`, `Caddyfile`, `ops/backup.sh`, `.env.example`. (`compose.e2e.yml`·`ops/Caddyfile.e2e` 는 **시험 전용**, 공개에 쓰지 않는다)

- 밖으로 열리는 것은 Caddy 의 80/443 뿐. app(3471)·postgres(5432) 는 컨테이너 사이에서만.
- Caddy: `DOMAIN` 에 도메인을 넣으면 HTTPS 인증서를 자동으로 받고 갱신한다. 손님이 보낸 `X-Forwarded-For` 는 믿지 않고 다시 쓴다 → 앱은 `TRUSTED_PROXY_HOPS=1`. **앞에 CDN 을 두지 않는다.**
- 앱 이미지는 node 사용자로 돌고, 비밀 값은 이미지에 넣지 않는다 (모두 실행할 때 환경 변수). Google 키는 `SECRETS_DIR` 폴더를 읽기 전용으로 붙여 `/run/intake-secrets/<파일>` 로 읽는다.
- 백업: `backup` 컨테이너가 매일 `BACKUP_AT`(일본 시간, 기본 03:30) 이후 `pg_dump -Fc` 를 `BACKUP_DIR`(기본 `./backups`)에 뜨고, `BACKUP_KEEP_DAYS`(기본 14)일보다 오래된 것을 지운다. 앱의 마이그레이션이 끝나기 전(신청 표가 없을 때)에는 뜨지 않는다 (빈 dump 방지, 5분 뒤 다시 봄). 파일은 권한 600, 주인은 `BACKUP_UID`/`BACKUP_GID`(기본 1000:1000 — 서버의 작업 사용자 `id -u`/`id -g` 로 맞춘다) → **sudo 없이** 밖으로 가져가고 되돌릴 수 있다.
  - 지금 한 번 뜨기: `docker compose exec backup sh /backup.sh once`
  - 되돌리기 (서버의 작업 사용자로, sudo 없이):
    ```sh
    docker compose stop app
    docker compose exec -T postgres pg_restore -U intake -d intake --clean --if-exists --no-owner < backups/intake-YYYYMMDD-HHMMSS.dump
    docker compose start app
    ```
    또는 파일을 호스트에서 읽지 않고: `docker compose exec backup pg_restore -d intake --clean --if-exists --no-owner /backups/<파일>`
  - 되돌리기 연습 (지금 DB 를 건드리지 않음): `docker compose exec backup sh -c 'createdb restore_check && pg_restore --no-owner -d restore_check /backups/<파일> && psql -d restore_check -c "select count(*) from applications"; dropdb restore_check'`
  - **서버 밖으로도 옮겨 둔다** (서버가 통째로 없어지면 같이 없어지므로). 방법은 아래 "만드는 사람이 할 일" 6.

### 공개 순서

**대표가 할 일** (만드는 사람은 대신 가입·결제하지 않는다)

1. 서버(VPS) 가입·결제 (추천: さくらのVPS 大阪 1GB, `drafts/deploy-plan.md`). 만드는 사람이 들어갈 수 있게 관리 화면에서 SSH 공개 키를 등록한다 (비밀번호를 채팅으로 보내지 않는다).
2. 도메인: 회사 도메인의 하위 이름(예: `apply.<회사 도메인>`)을 쓸지, 새로 살지 정한다. DNS 에 서버 IP 를 넣을 사람을 정한다.
3. 대표 로그인 비밀번호를 정하고, 만드는 사람과 함께 `npm run hash-password` 로 해시를 만든다 (비밀번호 자체는 대표만 안다).
4. 동의 문구의 값: 사업자 이름, 문의처(연락 방법), 보관 기간(배송 완료 후 / 거절·취소 후 며칠). 가능하면 전문가 확인.
5. Google 캘린더: 위 "Google 캘린더에 연결하기" 의 대표가 할 일. 키 파일은 만드는 사람에게 채팅·메일로 보내지 않는다 (서버에 직접 두는 방법을 함께 정한다).

**만드는 사람이 할 일**

1. 서버 기본 설정: OS 업데이트·자동 보안 업데이트, SSH 는 키로만, 방화벽은 22·80·443 만, Docker 설치.
2. 작업 PC 에서 이미지를 만든다: `docker compose build` (1GB 서버에서는 `next build` 메모리가 모자랄 수 있다). `docker save move-in-intake:local | ssh <서버> docker load` 로 옮긴다 (레지스트리에 올리지 않는다).
3. 서버에 이 폴더의 `docker-compose.yml`·`Caddyfile`·`ops/` 를 두고, `.env.example` 를 `.env` 로 복사해 값을 채운다 (`chmod 600 .env`). `POSTGRES_PASSWORD` 는 긴 무작위 값 (예: `openssl rand -hex 32`. URL 에 넣지 않으므로 특수 문자가 있어도 되지만, `.env` 에서 `$` 는 `$$` 로 적는다). `BACKUP_UID`/`BACKUP_GID` 는 작업 사용자의 `id -u`/`id -g`. Google 호출을 확인할 때만 `CALENDAR_DEBUG_LOG=1` (`.env.example` 에는 아직 이 이름이 없다). `DOMAIN`=도메인, `APP_BASE_URL=https://<도메인>`, `CALENDAR_PROVIDER=google` 등.
4. DNS 가 서버를 가리키는지 확인한 뒤 `docker compose up -d` → `https://<도메인>/apply` 가 열리는지, 인증서가 붙었는지 본다.
5. 확인: `BASE=https://<도메인> … python3 scripts/e2e_spoof.py` (가짜 XFF 로 제한을 못 피함), `scripts/smoke.sh`, `/admin` 은 로그인 필요, 쿠키에 `Secure`. 시험 신청은 끝나고 지운다.
6. 백업을 서버 밖으로: 매일 작업 PC(또는 다른 저장소)로 `backups/` 를 가져오는 일을 정하고, **되돌리기 연습을 한 번** 한다.
7. 업데이트: 새 이미지를 2번처럼 옮기고 `docker compose up -d app`. 되돌리기: 앞 이미지 태그로 `docker compose up -d app` (DB 마이그레이션은 추가만 하므로 앞 버전도 그대로 돈다).

### 로컬에서 한 벌 띄워 보기 (HTTP)

```sh
# 값은 셸 환경 변수로 (또는 .env). 아래는 예시 이름만:
export POSTGRES_PASSWORD=… ADMIN_USERNAME=owner ADMIN_PASSWORD_HASH='scrypt:…' DOMAIN=http://localhost HTTP_BIND=127.0.0.1:3320 HTTPS_BIND=127.0.0.1:34431
docker compose up -d --build                        # 공개와 같은 모양 (TRUSTED_PROXY_HOPS=1)
BASE=http://localhost:3320 ADMIN_USER=owner ADMIN_PASS=… python3 scripts/e2e_spoof.py
docker compose -f docker-compose.yml -f compose.e2e.yml up -d   # e2e.py 용 (브라우저마다 다른 손님을 XFF 로 흉내)
BASE=http://localhost:3320 ADMIN_USER=owner ADMIN_PASS=… python3 scripts/e2e.py /tmp/shots
docker compose down -v                              # 끝나면 볼륨까지 지움
```

## 화면 확인 스크립트

```sh
npm start                                       # 다른 터미널에서
BASE=http://127.0.0.1:3471 bash scripts/smoke.sh   # 로그인 없이 대표 화면 → 로그인 화면으로 가는지
BASE=http://127.0.0.1:3471 ADMIN_USER=owner ADMIN_PASS=... python3 scripts/screenshots.py screenshots
TRUSTED_PROXY_HOPS=1 로 띄운 뒤: BASE=… ADMIN_USER=owner ADMIN_PASS=... python3 scripts/e2e.py screenshots   # 실제 경로로 경계 확인 (새 DATA_DIR, 브라우저마다 X-Forwarded-For 로 다른 곳을 흉내)
TRUSTED_PROXY_HOPS=0 로 띄운 뒤: BASE=… ADMIN_USER=owner ADMIN_PASS=... python3 scripts/e2e_spoof.py          # X-Forwarded-For 를 꾸며도 제한을 못 피하는지
```
`screenshots/` 의 그림은 가상 값으로 찍은 것이다.
