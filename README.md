# 클린케어 입주 신청 (move-in-intake)

고객이 웹 폼으로 입주 물품과 **배송 희망 기간**을 보내고, 대표가 확인해 **승인할 때만** 캘린더에 배송 일정이 들어가는 작은 앱.
고객은 신청마다 받는 비밀 링크로 언제든 내용을 확인·변경·취소할 수 있다.

- 기술: Next.js 15 (App Router) + TypeScript + PGlite(프로젝트 폴더 안에서 도는 Postgres, 외부 DB 없음)
- 캘린더: `CalendarGateway` 인터페이스. 지금은 개발용 가짜(`DevDbCalendar`, DB 표에 저장)만 연결되어 있고 Google 에는 연결하지 않았다.
- 화면 언어: 고객·대표 모두 한국어. 주소·맨션 이름 칸은 일본어로 입력.

## 로컬에서 띄우기

```sh
pnpm install --frozen-lockfile --ignore-scripts   # .npmrc 에도 ignore-scripts=true
npm run hash-password            # 비밀번호를 두 번 입력 → 해시 한 줄이 나온다
# 아래 두 값을 셸 환경 변수나 .env.local 에 넣는다 (.env.local 은 git 에 올리지 않음)
#   ADMIN_USERNAME=owner
#   ADMIN_PASSWORD_HASH=scrypt:32768:8:1:....
npm run dev                      # http://localhost:3471
```

- 고객 폼: `http://localhost:3471/apply` (대표가 카카오톡으로 이 링크를 보낸다)
- 대표 화면: `http://localhost:3471/admin` (로그인 필요)
- 데이터: `data/pglite/` (git 제외). 다른 곳에 두려면 `DATA_DIR=/경로`.
- 운영 빌드: `npm run build && npm run start`

## 흐름

**고객**
1. `/apply` 에서 항목과 배송 희망 기간(시작일·마지막 날)을 입력 → `신청 보내기`
2. 화면에 **내 신청 링크**(`/my#t=…`)가 한 번 나온다. 저장해 두라고 안내.
3. 링크를 열면 상태(확인 중 / 배송일 확정 / 변경 확인 중 / 취소됨), 확정된 배송일·시간대가 보인다.
4. `신청 내용 바꾸기` → 폼을 고쳐 저장. 승인 후에 바꾸면 "변경 확인 중"으로 돌아간다.
5. `신청 취소하기` → 확인 후 취소. 캘린더 일정도 지워진다.

**대표**
1. `/admin/login` 에서 로그인 (12시간 유지, 5번 틀리면 10분 잠금)
2. `/admin` 목록: 새 신청·변경·취소는 위로 올라오고 빨간 점이 붙는다.
3. 상세 화면에서 희망 기간 띠를 보며 배송일(범위 안만 가능)·시간대(선택)·할인 적용·용량 업 적용·메모를 정하고 `승인하고 캘린더에 넣기`.
4. 고객이 승인 후 바꾸면 상세 화면 위에 바뀐 항목(전→후)이 나오고, 다시 승인하면 일정이 새 내용으로 바뀐다.
5. 고객이 링크를 잃어버리면 `링크 다시 만들기` (예전 링크는 바로 무효).
6. `/admin/calendar` (개발용): 가짜 캘린더에 들어간 일정을 본다.

## 규칙 (설정 `config/intake-options.json`)

| 키 | 지금 값 | 뜻 |
|---|---|---|
| `delivery.minRangeDays` | 7 | 희망 기간은 **양끝 포함 7일 이상** (예: 12/5~12/11 은 통과, 12/5~12/10 은 거절) |
| `delivery.minStartOffsetDays` | 1 | 시작일은 **오늘(일본 시간) + 1일 이후** = 내일부터 |
| `delivery.maxRangeDays` | 60 | 희망 기간은 60일 이내 |
| `delivery.timeZone` | Asia/Tokyo | "오늘" 과 캘린더 시간대 기준 |

- 고객이 범위를 바꾸지 않고 다른 항목만 고칠 때는 "시작일은 내일 이후" 검사를 다시 하지 않는다 (배송일이 가까워져도 연락처 등을 고칠 수 있게).
- 선택지(입국 형태·서비스 종류·기본/희망 가전·바닥 시트·배송 시간대·할인/이벤트 문구)도 같은 파일에서 바꾼다. **`id` 는 저장에 쓰이므로 한번 쓴 id 는 바꾸지 말고 `label` 만 바꾼다.** 바꾼 뒤 서버를 다시 시작.

## 상태와 캘린더

| 신청 상태 | 캘린더 |
|---|---|
| 승인 대기 (처음) | 일정 없음 |
| 승인됨 | 일정 있음. 종일 또는 시간대 |
| 재승인 대기 (승인 후 고객이 변경) | **기존 날짜 그대로 두고 제목 앞에 `[변경 요청·재승인 대기]`**, 설명 첫 줄에 안내. 다시 승인하면 표시를 떼고 새 내용·날짜로 고친다 |
| 고객 취소 | **일정을 지운다** (취소 기록은 앱의 기록·목록에 남는다) |

- 중복 방지: 일정의 키 = 신청 id. 몇 번 반영해도 같은 일정 하나만 고친다.
- 캘린더 반영은 DB 저장이 끝난 뒤에 한다. 실패해도 신청 상태는 그대로 두고 `캘린더 반영 실패` 표시 + `캘린더 다시 반영` 버튼.
- 대표가 보던 사이에 고객이 바꾸면(버전이 다르면) 승인을 거절하고 새 내용을 보라고 한다.
- 기록(`application_history`): 신청·변경(바뀐 항목의 전/후 값)·승인(날짜·시간대·할인 판단)·취소·링크 재발급·캘린더 실패를 시각과 함께 남긴다.

## 보안·개인정보

- 대표 비밀번호: scrypt 해시(`ADMIN_PASSWORD_HASH`)로만 보관. 세션 토큰은 무작위 256비트, DB 에는 SHA-256 해시만. 쿠키는 HttpOnly·SameSite=Lax (운영에서는 Secure).
- 고객 비밀 링크: 무작위 256비트 토큰, DB 에는 SHA-256 해시만. 토큰은 URL 의 `#` 뒤에 있어서 서버 접근 로그·Referer 로 가지 않는다.
- 대표 화면과 대표 동작(승인·링크 재발급·캘린더 재반영)은 모두 서버에서 세션을 확인한다. 로그인이 없으면 `/admin/login` 으로 보낸다.
- 앱은 개인정보를 로그로 찍지 않는다. 캘린더 실패 기록에는 오류 코드만 남긴다.
- 테스트·예시 값은 모두 가상의 값.

## 테스트

```sh
npm test          # vitest: 검사·신청·승인·변경·취소·토큰·로그인
npm run typecheck
```

## Google 캘린더에 실제로 연결하기 (아직 안 함)

코드에는 인터페이스(`src/lib/calendar/types.ts`)와 가짜 구현만 있다. 실제 연결은 아래를 한 뒤 `GoogleCalendarGateway` 를 구현해 `src/lib/server.ts` 의 `DevDbCalendar` 자리에 끼운다.

### 대표가 할 일

1. **클린케어 전용 Google 계정**(또는 Google Workspace)을 정하고, 그 계정에 배송용 캘린더를 하나 만든다 (예: "클린케어 배송"). 캘린더 설정에서 **캘린더 ID** 를 적어 둔다.
2. Google Cloud 콘솔에서 프로젝트를 만들고 **Google Calendar API** 를 켠다.
3. 둘 중 하나를 고른다.
   - **서비스 계정 (권장, 서버만 씀)**: 서비스 계정을 만들고 JSON 키를 받는다. 1의 캘린더 공유 설정에서 서비스 계정 이메일에 **"일정 변경 권한"** 을 준다. (개인 Gmail 캘린더도 공유로 쓸 수 있다. Workspace 의 도메인 전체 위임은 필요 없음)
   - **OAuth (대표 계정으로 직접)**: OAuth 클라이언트(웹 애플리케이션)를 만들고, 대표가 한 번 동의해서 refresh token 을 받는다. 동의 화면을 "테스트" 로 두면 토큰이 7일마다 만료되므로 "프로덕션" 으로 게시해야 한다.
4. 필요한 권한(scope): `https://www.googleapis.com/auth/calendar.events` (일정 읽기·쓰기만).
5. 서버 환경 변수 (값은 비밀. 저장소·채팅에 붙이지 않는다):

| 변수 | 내용 |
|---|---|
| `CALENDAR_PROVIDER` | `google` |
| `GOOGLE_CALENDAR_ID` | 1의 캘린더 ID |
| `GOOGLE_SERVICE_ACCOUNT_KEY_FILE` | (서비스 계정) JSON 키 파일 경로. 파일은 저장소 밖에 |
| `GOOGLE_OAUTH_CLIENT_ID` / `GOOGLE_OAUTH_CLIENT_SECRET` / `GOOGLE_OAUTH_REFRESH_TOKEN` | (OAuth 일 때) |

### 구현 메모 (개발자용)

- `upsert`: 일정 id 를 신청 id 에서 만든다: `"cc" + uuid 에서 '-' 를 뺀 값` (Google 이벤트 id 규칙 = base32hex 소문자 a–v·0–9, 5~1024자에 맞음). `events.get` → 있으면 `events.update`, 404 면 `events.insert`. 같은 id 로 insert 가 409 면 update. `extendedProperties.private.applicationId` 에도 신청 id 를 넣는다.
- 종일: `start.date = 배송일`, `end.date = 배송일 + 1일`. 시간대: `start.dateTime = 배송일T09:00:00`, `timeZone = Asia/Tokyo`.
- `remove`: `events.delete`. 404·410 은 성공으로 본다. (Google 은 지운 일정을 `cancelled` 로 남기므로, 같은 id 로 다시 만들려면 update 로 `status: confirmed` 를 넣는다.)
- 오류는 `CalendarUnavailableError("GOOGLE_401")` 처럼 코드만 담아 던진다 (개인정보를 메시지에 넣지 않는다).

## 다른 Postgres 로 옮길 때

`src/lib/db.ts` 의 `Db` 인터페이스(`query`, `transaction`)만 맞추면 된다. `pg` 의 Pool 로 같은 두 함수를 구현하고 `SCHEMA` 를 실행하면 된다. (지금은 의존성을 늘리지 않으려고 넣지 않았다.)

## 화면 확인 스크립트

```sh
npm run start                                   # 다른 터미널에서
BASE=http://127.0.0.1:3471 bash scripts/smoke.sh   # 로그인 없이 대표 화면 → 로그인 화면으로 가는지
BASE=http://127.0.0.1:3471 ADMIN_USER=owner ADMIN_PASS=... python3 scripts/screenshots.py screenshots
```
`screenshots/` 의 그림은 가상 값으로 찍은 것이다.
