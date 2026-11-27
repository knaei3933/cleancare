# 実装報告: 入居の申込フォーム ＋ 代表の承認 ＋ Google カレンダー（つなぎの口）

## 作った場所
- `/home/hermes/cleancare/move-in-intake`（git、コミット 3 つ。`/root/cleancarecleaning` 直下は書きこみ不可だったため）。既存ファイル・NAS は変えていない。
- 技術: Next.js 15.5.29 ＋ TypeScript ＋ PGlite 0.5.15（プロジェクト内で動く Postgres。外の DB・Supabase にはつながない）。lock は `pnpm-lock.yaml`（npm install が 2 回止まったため pnpm で `--ignore-scripts`）。

## 動かし方
1. `pnpm install --frozen-lockfile --ignore-scripts`
2. `npm run hash-password` で代表のパスワードのハッシュを作り、`ADMIN_USERNAME` と `ADMIN_PASSWORD_HASH` を環境変数（または .env.local）に入れる。
3. `npm run dev`（または `npm run build && npm run start`）→ http://127.0.0.1:3471
   - 顧客: `/apply`、代表: `/admin`、開発用の偽カレンダー: `/admin/calendar`

## 画面の流れ
- 顧客: `/apply` で入力（範囲の日を帯で表示、7 日未満は黄色）→ 送信 → 秘密のリンク `/my#t=<43 文字>` を一度だけ表示。リンクで状態（확인 중／배송일 확정／변경 확인 중／취소됨）を見て、変更・取り消しができる。
- 代表: ログイン → 一覧（新規・変更・取り消しは上に赤い点）→ 詳細で範囲内の配送日・時間帯（任意）・割引の適用・容量アップの適用・メモを決めて承認 → カレンダーに予定。変更があれば「前→後」を表示して再承認。リンクをなくした顧客にはリンクを作り直す（古いリンクは無効）。

## きまり（`config/intake-options.json`）
- `minRangeDays: 7`（両端を含めて 7 日以上）、`minStartOffsetDays: 1`（はじまりは日本時間の明日以降）、`maxRangeDays: 60`。
- 範囲を変えない修正のときは「明日以降」の検査をしない（配送が近くても連絡先などは直せる）。
- 品目・サービス種類・入国形態・床シート・時間帯の選択肢も同じファイル。

## カレンダーの扱い
- 承認したときだけ `CalendarGateway.upsert`。重複防止のキー = 申込 id。
- 取り消し → **予定を消す**（記録は app の履歴と一覧に残る）。
- 承認後の変更 → 状態を承認まちにもどし、**予定は元の日付のまま題名の頭に `[변경 요청·재승인 대기]`** と説明の 1 行目に注意書き。再承認で印を外し、新しい内容・日付に更新。
- カレンダーの失敗は DB を巻きもどさず「반영 실패」と再実行ボタン。代表が見ている間に顧客が変えたら（version 違い）承認をことわる。
- 履歴: 作成・変更（項目ごとの前後）・承認・取り消し・リンク再発行・カレンダー失敗を時刻つきで保存。

## テスト
- `npx vitest run` → 3 ファイル 37 件 pass、exit 0。`npx tsc --noEmit` exit 0、`next build` exit 0。
- わざと壊す確認: 取り消しでの予定削除を消す／7 日の比較を緩める → それぞれ 1 件が fail することを確認して戻した。
- HTTP: `scripts/smoke.sh` exit 0（ログインなし・偽セッションの /admin 系は 307 → /admin/login）。
- 画面: `scripts/screenshots.py` で 18 枚（全流れを実ブラウザで通した）: `/home/hermes/cleancare/move-in-intake/screenshots/`。

## Google カレンダーを本物につなぐとき代表がすること（README に詳細）
専用 Google アカウントと配送用カレンダー → Cloud プロジェクトで Calendar API を有効化 → サービスアカウント（推奨。カレンダーを「予定の変更権限」で共有）か OAuth → scope `calendar.events` → 環境変数 `CALENDAR_PROVIDER` `GOOGLE_CALENDAR_ID` `GOOGLE_SERVICE_ACCOUNT_KEY_FILE`（または `GOOGLE_OAUTH_*`）。`GoogleCalendarGateway` の実装はまだ（README に実装メモ）。

## オーナーに確かめたいこと
1. 承認のとき代表が範囲の中から配送日（と時間帯）を決める、という読みでよいか。時間帯の区切り（9–12/12–15/15–18/18–21）でよいか。
2. 7 日のきまり: 「両端を含めて 7 日以上・はじまりは明日以降・最大 60 日」でよいか。
3. 取り消しで予定を「消す」でよいか（残して「취소」と書く形も可能）。取り消し後の再開はなし（新しく申し込む）でよいか。
4. 「서비스 이용 종류」は 파이팅렌탈 と 기타 しか分からなかった。ほかの選択肢と、基本家電・希望家電の正式な品目と個数のきまり（基本 1〜4・希望 0〜4 にした）。床シートは「없음 / 6~10조」の 2 つにした。
5. 代表が申込を「ことわる」操作は作っていない（必要か）。入居日と配送範囲の前後関係は検査していない（入居日より前の配送を禁止するか）。
6. 顧客への通知（承認・日付確定）は自動送信していない。いまのカカオトークで代表が伝える前提。
7. 個人情報の同意文言、保存期間、外に公開するときのドメイン・HTTPS。

## まだのこと
- GoogleCalendarGateway の実装と本物での確認（今回は禁止範囲）。
- 公開運用（HTTPS・バックアップ・保存期間）、選択肢の正式化。
- 別の reviewer による確認は、この作業では subagent を使わない指示のため行っていない。

---

# 直し 1 回め（検収 REVIEW.md の指摘 ＋ オーナーの答え 11/27）

- 進め方: TDD。先に落ちるテストを書いてコミット（`b691b72`: 65 件中 36 件 fail）→ 直す → 通す。コミット: `b691b72` → `0157001` → `fe4611f` → `dca038e` → この報告のコミット。
- 外にはつないでいない（本物の Google なし・push なし・デプロイなし）。`.env*`・鍵は読んでいない。

## 指摘ごとの直し（7 件 ＝ M2 件 ＋ L5 件）

| 指摘 | どこ | どう直したか | 確かめたテスト |
|---|---|---|---|
| **M1** 承認の反映中に取り消すと予定が残る | `src/lib/applications.ts` `syncCalendar`・`syncUntilStable` | ① 同じプロセスの中では申込ごとに反映を 1 列に並べる。② 反映のあと、読んだときの `version` のままのときだけ結果を書く（`... where id=$1 and version=$4`）。変わっていたら読みなおして、もう一度合わせる（最大 5 回。だめなら `SYNC_UNSTABLE` で失敗表示）。おそく終わった古い upsert で予定がよみがえっても、最後に最新の状態で上書きされる | `applications.test.ts`「캘린더 반영과 상태 변화가 겹칠 때 (M1)」4 件。upsert を止めた偽カレンダー（`holdNextUpsert`）で probe P1b を再現。①の列だけ・②の version 検査だけを外す変異でそれぞれ落ちる（両方外すと 4 件、②だけ外すと 2 件。プロセス 2 つの場合）ことを確認 |
| **M2** ロックアウトが全体で 1 つ | `src/lib/auth.ts`、`src/lib/server.ts` `clientSource`、`app/admin/actions.ts` | 失敗の数を送り元ごと（送り元＋ID で 5 回、送り元だけで 10 回）に分けた。しめだしは 1 分から倍々で長くし、最大 60 分。記録は DB（`login_attempts`。送り元はハッシュ）にあるので再起動でも消えない。成功すると消える。アカウント全体のしめだしは、だれでも代表をしめだせるのでやめた。送り元は `X-Forwarded-For` の最後の項目。公開するときは前にプロキシを置くことを README に書いた | `auth.test.ts`「총당 시도 막기는 보낸 곳별 (M2)」5 件。送り元を無視する変異で 2 件 fail。実のルート: `scripts/e2e.py` で、5 回まちがえた送り元からは正しいパスワードでも「잠시」と出てことわられる。別の送り元の代表はすぐ入れる |
| **L1** reissue が UUID を検査しない | `applications.ts` `reissueToken`、`app/admin/[id]/ReissueLink.tsx` | UUID でない、または存在しない id には例外を出さずに `null` を返す。画面にはエラー文を出す | `applications.test.ts`「UUID 가 아닌 id·없는 id 로 링크 재발급은 예외 없이 null (L1)」 |
| **L2** 入居日の年の範囲 | `src/lib/validation.ts`、`config` `moveIn` | 入居日は今日の 365 日前から 730 日後まで（設定値）。範囲のはじまりにも 730 日先までの上限 | `validation.test.ts`「입주일의 연도 범위 (L2)」2 件、「시작일이 너무 먼 미래」。e2e「입주일이 1년보다 더 과거면 저장 안 됨」 |
| **L3** markSeen にテストがない | `tests/applications.test.ts` | 新しい申込に印がつく → markSeen で消える → 顧客が変えるとまたつく → 一覧で上にくる、をテストにした（GET で見たことにする作りは変えていない） | 「확인 표시 (L3)」 |
| **L4** パスワードを変えてもセッションが残る | `auth.ts`（`admin_sessions.cred_fp`） | セッションにパスワードのハッシュの指紋を結びつけた。`ADMIN_PASSWORD_HASH` を変えて再起動すると、それまでのセッションはすべて無効になる（再起動だけなら残る） | `auth.test.ts`「비밀번호를 바꾸면 기존 세션은 무효 (L4)」。指紋の検査を外す変異で fail |
| **L5** 申込フォームの回数の上限 | `applications.ts` `submit`、`app/apply/actions.ts`、`config` `submitLimit` | 送り元ごとに 10 分で 5 件まで（設定値）。送り元はハッシュで `submit_events` に入れ、1 日たったら消す | `applications.test.ts`「신청 횟수 제한 (L5)」2 件。e2e「같은 곳 5건 통과 / 6건째 거절 / 다른 곳 영향 없음」 |

## オーナーの答え（5 件）

| 答え | どう作ったか | 確かめたテスト |
|---|---|---|
| 1. 時間帯は 2 つ（8〜13 時、13〜19 時）。承認で範囲内の日＋時間帯を選ぶ | 設定 `timeSlots` を am/pm の 2 つにした。承認では時間帯を必ず選ぶ（サーバーでも検査。選ばなければ承認しない）。画面は 2 つのボタン | `validation.test.ts`「배송 시간대」、`applications.test.ts`「시간대는 꼭 골라야 하고…」。e2e: 時間帯なしでサーバーへ直接送るとことわる。カレンダーに 13:00〜19:00 |
| 2. 顧客の取り消しは「申し出」。代表の承認で成り立ち、予定を消す。承認前の扱い | 顧客の「취소 요청하기」は `cancel_requested` を立てるだけ。代表の「취소 승인」で `cancelled` になり、予定を消す。**承認前の申込も同じ形**（申し出 → 代表の承認。予定はないのでカレンダーにはさわらない）。申し出の間は、承認ずみの予定は残し、題名の頭に `[취소 요청·확인 대기]` をつける。顧客の変更と代表の配送承認は止める（代表は取り消しの承認か、ことわるかを選ぶ） | 「고객의 취소 = 취소 요청…」6 件。e2e: 申し出 → カレンダーに印 → 取り消しの承認 → 予定が消え、顧客の画面は「취소됨」 |
| 3. 「ことわる」（コメント必須、顧客の画面に表示、予定を消す） | `reject(id, version, comment)`。空のコメントはサーバーがことわる。状態は `rejected`。顧客の秘密のリンクの画面にコメントを出す（自動送信なし）。予定があれば消す。ことわったあとは顧客の変更も取り消しもできない | 「대표의 거절」3 件。e2e: コメントなしでサーバーに直接送るとことわる。顧客の画面にコメントが出る |
| 4. 서비스 이용 종류 は 2 つ | 設定は「파이팅렌탈」「기타」のまま（すでにこの 2 つ）。テストで固定 | `validation.test.ts`「서비스 이용 종류는 파이팅렌탈·기타 두 가지」 |
| 5. 配送日は入居日より前にしない（サーバーでも） | 申込: 範囲のはじまり ≥ 入居日（フォームの min とサーバー）。範囲を変えない修正でも、入居日を後ろにずらせばことわる。承認: 配送日 ≥ 入居日（サーバー。古いデータも） | `validation.test.ts`「입주일과 배송 범위」3 件、`applications.test.ts`「배송일이 입주일보다 앞이면 서버가 거절」。e2e「시작일 < 입주일 은 저장 안 됨」 |

## テスト・ビルドの結果（直し 1 回め）

| コマンド | 終了コード | 結果 |
|---|---|---|
| `npx vitest run` | 0 | 3 ファイル、65 件 pass（前は 37 件。赤のコミット `b691b72` では 36 件 fail） |
| `npx tsc --noEmit` | 0 | |
| `npx next build` | 0 | |
| `bash scripts/smoke.sh`（`next start -H 127.0.0.1 -p 3471`、新しい DATA_DIR） | 0 | ログインなしの /admin 系は 307 → /admin/login |
| `python3 scripts/e2e.py screenshots`（実のルート: フォームの送信・server action をブラウザで） | 0 | **20/20 pass** |
| `python3 scripts/screenshots.py screenshots`（新しい流れで撮りなおし） | 0 | 01〜18 を更新 |
| 変異（わざと壊して落ちるか） | — | M1 の 2 つのしくみ、M2 の送り元の分け方、L4 の指紋を、それぞれ外すと落ちる |

サーバーのログは起動の行だけで、個人情報は出ていない。

## スクリーンショット（変わった画面）: `/home/hermes/cleancare/move-in-intake/screenshots/`
- `v2_03_admin_approve_two_slots.png`: 時間帯 2 つ（必須）。時間帯なしで直接送ったときにサーバーが出したエラーも写っている
- `v2_04`〜`v2_09`: 顧客の取り消しの申し出 → 申し出中の画面 → カレンダーの `[취소 요청·확인 대기]` → 代表の一覧と「고객의 취소 요청」の欄 → 取り消し成立
- `v2_10_admin_reject_form.png`、`v2_11_customer_rejected_comment.png`: ことわる（コメント必須）と、顧客の画面に出るコメント
- `v2_01_form_before_movein_rejected.png`（入居日より前の範囲をことわる）、`v2_02_login_locked_for_that_source.png`（しめだしは送り元ごと）
- 01〜18（全体の流れ）も新しい画面で撮りなおした。15 番は `15_customer_cancel_requested.png` に名前が変わった

## のこり・確かめたいこと
- 外に公開するとき: 前にプロキシを置き、`X-Forwarded-For` を本当の送り元で書きかえること（しないと、送り元を偽れる）。HTTPS。
- 取り消しの申し出を顧客がひっこめる操作はない（必要なら作る）。ことわったあと・取り消しのあとに、同じ申込をやり直すことはできない（新しく申し込む）。
- 詳細画面を開くと「見た」になる作りは、そのまま（L3 はテストを足した）。
- 本物の `GoogleCalendarGateway` はまだ。別の reviewer による検収は、この作業では subagent が禁止なので、していない。

---

# 直し 2 回め（再検収 r2 の Low 4 つ ＋ 本物の Google カレンダーの口）

- 進め方: TDD。先に落ちるテストを書いてコミット（`24d216b`: 6 件 fail ＋ まだないモジュールの import で落ちるファイル）→ 直す → 通す。コミット: `24d216b`（赤）→ `16202e0` → `390b033` → この報告のコミット。ほかに `REVIEW.md`（r2 の追記）を、手を入れずに別のコミット（その前のコミット）にした。
- 外にはつないでいない（本物の Google への呼び出しは 0 回。テストは fetch の代わりの偽のサーバー）。鍵・トークンは作っていない・読んでいない・コミットしていない（JWT の署名は偽の signer でためした）。`.env*` は読んでいない。
- コーディネーターから届いたオーナーのカレンダー ID は、**リポジトリのどこにも書いていない**（コード・テスト・README・この報告。`grep` で 0 件）。環境変数 `GOOGLE_CALENDAR_ID` で受けとり、README の例では `<calendar-id>` と伏せた。

## Low 4 つ

| 指摘 | どこ | どう直したか | 確かめたテスト |
|---|---|---|---|
| **L-r2-1** X-Forwarded-For を信じすぎる | `server.mjs`（新しく作った）、`src/lib/client-ip.mjs`、`src/lib/server.ts` `clientSource`、`package.json` | Next は、X-Forwarded-For がないときにだけソケットのアドレスを入れる。なので、アプリの中からは本当の送り元が分からない。そこで小さなカスタムサーバー（`server.mjs`）を前に置いた。ソケットのアドレスと `TRUSTED_PROXY_HOPS`（既定 0、0〜5）から送り元を決め、`x-intake-client` に入れる（客が送った同じ名前のヘッダは消してから書く）。0 = XFF を信じず、ソケットの値。n = 右から n 番め。列が短ければ一番左（Express の trust proxy n と同じ数え方）。`next start`・`next dev` で直接立ち上げたときは、ヘッダを信じず、全員を 1 つ（"direct"）として数える。`npm start` は `node server.mjs`。公開のときの設定（0・1・2 段、nginx の例、大きく／小さく見積もったときの害）を README に書いた | `tests/client-ip.test.ts` 7 件（0・1・2 段、短い列、配列のヘッダ、長さの上限、`parseHops` の検査）。実のルート `scripts/e2e_spoof.py`（hops=0）: XFF を毎回変えても、申込は 5 件で止まり、ログインは 6 回めでしめだされる（2/2）。変異（hops を無視する）で fail |
| **L-r2-2** 反映の列（M1 の①）にテストがない | `applications.ts` `syncCalendar`・`syncUntilStable`、`calendar/fake.ts`（`inFlight`・`maxInFlight`） | 列に意味を持たせた。1 回めの読みで「この版はもう反映ずみ（`calendar_version == version` かつ synced）」なら送らない。列で待った反映は、前のものが合わせた結果を見てとばせるので、Google を呼ぶ回数が減る。**2 回め以降はとばさない**（自分が古い中身で上書きしたかもしれないため。はじめは全部の回でとばしてしまい、プロセス 2 つのテスト 2 件が落ちて気づいた）。代表の「다시 반영」は `force` で必ず送る | 「반영의 줄 세우기 (L-r2-2)」: 同じ申込の呼び出しは同時に 1 つまで（`maxInFlight==1`）、upsert は 2 回。**変異 N2（列をやめる）で 1 件 fail**（r2 ではすりぬけていた）。とばしをやめる変異でも 1 件 fail |
| **L-r2-3** login_attempts が減らず消えない | `src/lib/auth.ts` `login` | ログインのたびに、最後のまちがいから 1 日たち、しめだしも終わっている行を消す（しめだしは最長 60 分なので、1 日たった行はかならず解けている）。これで、まちがえた数としめだしの倍数が最初にもどり、表もふくらまない | 「login_attempts 정리 (L-r2-3)」3 件（1 日後に数え直す／倍数が 1 分にもどる／古い行が 0 件）。消す処理を外す変異で 3 件 fail |
| **L-r2-4** 前の DB の古い時間帯 id | `applications.ts` `migrateLegacyTimeSlots`（サーバー起動時に `server.ts` から 1 回） | 今の設定にない id を移す: 前の版の `pm1`(12–15)・`pm2`(15–18)・`eve`(18–21) は、**はじまりが 13 時より前なら am（8–13）、13 時からは pm（13–19）**。知らない id は時間帯なし（終日）。移した申込は version を上げ（開いていた承認画面は確かめなおしになる）、確認の印をつけ、履歴 `time_slot_migrated`（前／後）を残し、カレンダーを合わせなおす。何度走らせても同じ | 「예전 시간대 id 옮기기 (L-r2-4)」（pm1→am 08:00、eve→pm 13:00、zzz→終日、2 回めは 0 件）。am/pm の決め方を壊す変異で fail |

## B. GoogleCalendarGateway

| 項目 | どこ・どう作ったか | テスト |
|---|---|---|
| インターフェース | いまの `CalendarGateway`（upsert / remove）のまま。`src/lib/calendar/google.ts` | |
| 重複防止のキー | 予定の id は `"cc" + 申込の UUID の 16 進数 32 文字` で決まる（Google の規則 a–v・0–9 に合う）。`extendedProperties.private.applicationId` にも申込 id を入れる。UUID でないキーはことわる | 「Google 일정 id」2 件 |
| insert / patch / delete | upsert: `PATCH events/{id}`（消した予定も `status: confirmed` でよみがえらせる）→ 404 なら `POST`（id を決めて作る）→ 409（同時に作られた）なら、もう一度 PATCH。remove: `DELETE`。404・410 は成功とみなす。終日は date と翌日の date、時間帯つきは dateTime に `timeZone: "Asia/Tokyo"` を明記 | 偽のサーバーで 8 件（作る・直す・終日・消す・消したものを戻す・409 の競合・401/403/500・ネットワーク／トークンのエラー）。トークンは Authorization ヘッダだけ（URL に出ない）。カレンダー ID は URL エンコード |
| エラー | `CalendarUnavailableError("GOOGLE_<コード>" / "GOOGLE_NETWORK" / "GOOGLE_AUTH")`。本文・トークン・予定の中身は、メッセージにもログにも入れない | 上と同じ（メッセージにトークン・住所が出ないことを確認） |
| アプリといっしょに | `ApplicationService` に入れてためした: 承認で作る → 変更の印 → 取り消しの申し出 → 消すときに 500 → 状態は error（`GOOGLE_500`）→ 다시 반영で消える | 1 件 |
| 認証 | サービスアカウント（すすめ）: RS256 の JWT → `oauth2.googleapis.com/token`。期限の 1 分前まで使い回す。OAuth: refresh token から取る。scope は `calendar.events` だけ | 3 件（JWT の中身・使い回しと取り直し、OAuth の form、失敗時のメッセージに秘密を出さない） |
| fake / google の切りかえ | `src/lib/calendar/config.ts`: `CALENDAR_PROVIDER`（既定 fake）。google なら `GOOGLE_CALENDAR_ID` と、`GOOGLE_SERVICE_ACCOUNT_KEY_FILE` か `GOOGLE_OAUTH_*` の 3 つが要る。足りなければ、起動のとき**名前だけ**を出して止まる。鍵のファイルは google のときに起動で 1 回読むだけ | 4 件 |
| 予定の中身（個人情報） | 題: `입주 배송 #<申込番号 8 文字> 오전/오후`（申し出があれば頭に印）。説明: 申込番号と管理画面の URL、入居日、住所・マンション・号室、エレベーター、人数、サービス、家電・家具・シート・自転車・その他、割引／容量アップを適用したか、代表のメモ。**入れないもの: 名前、連絡先、不動産、入国形態、秘密のリンクのトークン**。偽カレンダーも同じ中身にした | 「캘린더 일정에 넣는 내용」: 名前・連絡先・トークンが予定のどこにもない |
| カレンダー ID・タイムゾーン（オーナーの追加の指示） | ID は環境変数だけ（コード・テストに既定値なし）。時刻は Asia/Tokyo で、timeZone を明記。表示が Asia/Seoul でも同じ UTC+9 なので、同じ時刻に見える。README に「カレンダーを一般公開にしない」と書いた | テストの時刻は `timeZone: "Asia/Tokyo"` を確かめる |

## 代表が Google につなぐときにすること（README の短い版）
1. 配送用カレンダーの「カレンダーの統合」にある**カレンダー ID** を控える。**一般公開はしない**。
2. Google Cloud でプロジェクトを作り、**Google Calendar API** を有効にする。
3. **サービスアカウント**を作り、JSON の鍵を 1 つダウンロードする（秘密のもの。リポジトリの外に権限 600 で置き、チャット・メールに貼らない）。
4. カレンダーの「特定のユーザーと共有」で、サービスアカウントのメールアドレスに**「予定の変更」**の権限をあたえる。
5. サーバーの環境変数に `CALENDAR_PROVIDER=google`、`GOOGLE_CALENDAR_ID=<calendar-id>`、`GOOGLE_SERVICE_ACCOUNT_KEY_FILE=<鍵の場所>`（任意で `APP_BASE_URL`）を入れて、立ち上げなおす。
6. ためしの申込を 1 つ承認し、予定ができるか、取り消しの承認で消えるかを見る。失敗したら、管理画面に `GOOGLE_403`（共有の権限がない）・`GOOGLE_404`（ID がちがう）・`GOOGLE_AUTH`（鍵のファイル）のように出る。
（OAuth で行うときの形は README の「OAuth 로 할 때」）

## テスト・ビルドの結果（直し 2 回め。どれもリポジトリの中の決まった版の道具で走らせた）

| コマンド | 終了コード | 結果 |
|---|---|---|
| `node_modules/.bin/vitest run` | 0 | 5 ファイル、**96 件 pass**（前は 65 件） |
| `node_modules/.bin/tsc --noEmit` | 0 | |
| `node_modules/.bin/next build` | 0 | Next.js 15.5.29 |
| `bash scripts/smoke.sh`（`node server.mjs`、hops=0） | 0 | |
| `python3 scripts/e2e_spoof.py`（hops=0、XFF を偽っても制限をかわせないか） | 0 | 2/2 |
| `python3 scripts/e2e.py screenshots`（hops=1、ブラウザごとに XFF で別の送り元をまねる） | 0 | **20/20** |
| `python3 scripts/screenshots.py screenshots` | 0 | 01〜18 と v2_* を、新しい題名の予定で撮りなおした |
| 変異 | — | 列をやめる（1 fail）・とばしをやめる（1）・login の掃除をやめる（3）・Google で 404/410 を許さない（1）・hops を無視する（1）・時間帯の移し方を壊す（1）。**すりぬけは 0** |

サーバーのログは起動の行（`ready on … (trusted proxy hops: n)`）だけ。

**作業中に起きたこと（正直に書く）**: とちゅうで `node_modules` が 16:26 に、だれかの install で組みかえられていた（私は走らせていない）。`node_modules/.bin/vitest`・`next` がなくなっていて、その間に `npx` で走らせた vitest・next build は、決まった版でなかったおそれがある（変異をためすとき、この vitest が終わらなくなった）。`pnpm install --frozen-lockfile --ignore-scripts` でもどしてから、上の表の検査を全部やりなおした。止まった vitest のプロセスは、自分のフォルダのものだけを止めた。

## のこり・確かめたいこと
- 本物の Google でのためしは、まだ（代表が上の手順を終えてから。そのときは、ためしの申込で 1 回だけ確かめる）。
- 公開のとき: `TRUSTED_PROXY_HOPS` を実際のプロキシの段の数に合わせる。HTTPS にする。カレンダーを一般公開にしない。
- 代表のメモに個人情報を書くと、予定の説明に入る（README に書いた）。
- 別の reviewer による検収は、この作業では subagent が禁止なので、していない。

---

# 直し 3 回め（再検収 r3 の Low 4 つ）＋ 本物の Google カレンダーでの 1 回のためし

- 進め方: TDD。先に落ちるテストを書いてコミット（`844616e`: 6 件 fail）→ 直す（`8c61ede`）→ 通す。そのあと、ためしのための呼び出しの記録（`81af556`、テストが先: その前のコミット）と、鍵のファイルを読めないときのエラー文（`e3529a0`）を足した。`REVIEW.md` の r3 の追記は、手を入れずに別のコミット（`1d41f1e`）にした。
- worktree `/home/hermes/cleancare/move-in-intake-pg`（feat/pg-deploy）にはさわっていない。ブランチも変えていない（master）。

## Low 4 つ

| 指摘 | どこ | どう直したか | 確かめたテスト |
|---|---|---|---|
| **L-r3-1** 401 のあとも古いトークンを使う | `src/lib/calendar/google.ts` `call`／`send`、`cached`（`TokenProvider`） | 401 を受けたら、トークンの提供元に `{refresh:true}` を渡してキャッシュを捨て、新しいトークンで**同じ要求を 1 回だけ**送りなおす。2 回めも 401 なら `GOOGLE_401` で止まる（くりかえさない）。取りなおしたトークンは、そのあとの要求でも使う | `google-calendar.test.ts`「401 뒤에는 토큰을 버리고 한 번만 다시 받는다」3 件。変異: 送りなおしをやめる → 4 fail、refresh を無視する → 1 fail。前からある「エラーはコードだけ」のテストは、401 を 2 回返すように変えた（1 回めの 401 は送りなおしで成功するのが正しい動きになったため） |
| **L-r3-2** PATCH で終日と時間帯を切りかえるとき、使わない欄が残る | `google.ts` `eventBody(e, forPatch)` | PATCH のときは、時間帯つきなら `date: null`、終日なら `dateTime: null, timeZone: null` もいっしょに送って消す。最初に作る POST には null の欄を入れない。偽のサーバーの PATCH を、Google と同じ「中のオブジェクトをまぜ、null は消す」動きに変えて、ずれを再現できるようにした | 「종일 ↔ 시간대 바꾸기에서 안 쓰는 칸을 지운다」3 件（終日→時間帯、時間帯→終日、POST に null なし）。変異: PATCH に null を入れない → 2 fail、POST にも null を入れる → 3 fail |
| **L-r3-3** 移行を 2 つのプロセスで同時に走らせると二重になる・終わった申込に印がつく | `src/lib/applications.ts` `migrateLegacyTimeSlots` | `update … where id=$1 and approved_time_slot = <古い値> returning id` にして、ほかのプロセスが先に移していれば 0 行になり、何もしない（記録も版も 1 回だけ）。「見て」の印は、まだ進んでいる申込（승인 대기・승인됨）だけにつける。取り消し・ことわりで終わった申込は、値だけを静かに直す | 「시간대 옮기기를 두 프로세스가 동시에」: service を 2 つ並べて同時に移す → 合わせて moved 2、申込ごとに記録 1 件・版 +1、ことわった申込は印なしで予定も戻らない。変異: 古い値の条件を外す → 1 fail、終わった申込にも印 → 1 fail |
| **L-r3-4** 「다시 반영」の force にテストがない | `tests/applications.test.ts` | テストを足した（コードは前のまま）: 承認で synced になったあと、Google 側で予定を手で消した → 「다시 반영」で戻る | 「'다시 반영' 은 이미 맞다고 기록되어 있어도 보낸다」。変異: force を外す → 1 fail（r3 ではすりぬけていた） |

ほかに足したもの:
- `CALENDAR_DEBUG_LOG=1`（任意）: Google を呼ぶたびに `[calendar] <方法> <eventId> -> <状態コード>` を 1 行出す。トークン・カレンダー ID・予定の中身は出さない（テスト 1 件で確かめた）。
- 鍵のファイルが JSON として読めないときのエラー文に、ファイルの中身が出ないようにした（`JSON.parse` のエラー文は入力の一部を見せることがあるため）。

## テスト・ビルドの結果（直し 3 回め。リポジトリの決まった版の道具で）

| コマンド | 終了コード | 結果 |
|---|---|---|
| `node_modules/.bin/vitest run` | 0 | 5 ファイル、**105 件 pass**（前は 96） |
| `node_modules/.bin/tsc --noEmit` | 0 | |
| `node_modules/.bin/next build` | 0 | Next.js 15.5.29 |
| `bash scripts/smoke.sh`（`node server.mjs`、hops=1、fake） | 0 | |
| `python3 scripts/e2e.py <一時フォルダ>`（hops=1、fake） | 0 | **20/20**（画面は変わっていないので、スクリーンショットはリポジトリの外に出した） |
| 変異 7 件（上の表） | — | 7 件とも落ちた。すりぬけ 0 |

**作業中のミス（正直に書く）**: 変異をためす補助の関数が、もとにもどすのに `git checkout -- <file>` を使っていた。そのため、まだコミットしていなかった `google.ts`・`applications.ts` の直しが、いちど消えた。気づいてすぐ同じ直しを入れなおしてコミットし（`8c61ede`）、変異をやりなおした（上の表はやりなおしの結果）。消えていた間の変異の結果は使っていない。

## 本物の Google カレンダーでの 1 回のためし（オーナーの承認 11/27）

- やり方: 手元で `node server.mjs`（`CALENDAR_PROVIDER=google`、`CALENDAR_DEBUG_LOG=1`、新しい DATA_DIR は一時フォルダ）。カレンダー ID と鍵のファイルのパスは、環境変数でだけ渡した（設定ファイルは作っていない。リポジトリにも書いていない）。鍵のファイルは開いていない（あるかどうかを `test -f` で見ただけ。中身はアプリが起動のときに読むだけ）。架空の申込 1 件（「가상 시험고객」「東京都架空区試験町」「kakao: fictional_test_000」）。画面の操作は、一時フォルダに置いたスクリプトで行った。

| 段 | Google の返り（方法・eventId・状態コード） | アプリ |
|---|---|---|
| 1. 承認（午前） | `PATCH ccf35e8f23903f47da996d8828508f2306 -> 404`（まだないので、ふつう）→ `POST ccf35e8f…2306 -> 403` | 승인됨・**캘린더 반영 실패**（GOOGLE_403） |
| 2〜5（変更・再承認・取り消しの申し出・取り消しの承認） | **していない**（ブリーフどおり、失敗した段で止めた。くりかえしていない） | |

- **見立て**: PATCH が 404（認証のエラーでも、API が無効のエラーでもない）なので、鍵・トークン・Calendar API は通っている。予定を**作る**ところで 403 になったので、**サービスアカウントにこのカレンダーへ書く権限がない**（共有が「予定の表示」までになっている）と考えられる。Google の返した本文（理由）は、方針どおり記録していないので、ここは推定。
- **代表がすること（1 行）**: Google カレンダーの、このカレンダーの「特定のユーザーと共有」で、`cleancare@…iam.gserviceaccount.com` の権限を「**予定の変更**」にする（終わったら、同じためしをもう 1 回だけする）。
- **のこった予定**: **0 件**。作るのが失敗したので、予定はできていない。そのあと 1 回、読むだけで確かめた（一時フォルダのテスト `verify.test.ts`）: 決まった eventId の GET が 404・410・cancelled のどれかで、この申込 id の `privateExtendedProperty` で、消えていない予定を一覧すると 0 件、という条件で pass（exit 0）。vitest が、通ったテストの console 出力を見せなかったので、状態コードそのものは写せていない。
- 手元のサーバーのログは 3 行だけ（起動の行と、上の `[calendar]` 2 行）。トークン・鍵・カレンダー ID・個人情報は出ていない。ためしのサーバーは止めた。ためしの DB は一時フォルダにあり、架空の値だけ。
- **代表への注意**: カレンダーを一般公開にしない。鍵のファイルはダウンロードのフォルダから、サーバーのリポジトリの外（権限 600）に移すのがよい。権限を直したら、同じ流れ（承認 → 変更の印 → 時間帯を変えて再承認 → 取り消しの申し出 → 取り消しの承認で消える）をもう 1 回だけためす。

---

# feat/pg-deploy の取りこみ（main = master）

- 2026-11-27。`/oh-my-claudecode:execute`。手元で `git merge --no-ff feat/pg-deploy` → `b588cc8`（ぶつかりなし）。push・デプロイはしていない。
- 取りこんだもの:
  - Postgres の口（`DATABASE_URL`。既定は PGlite のまま）
  - Docker 一式（app・Postgres・Caddy・毎日の pg_dump）
  - 同意を 2 つに分けた（版と時刻を残す）
  - 保存期間の自動けし（既定は無効）
  - REVIEW-pg の直し（M1・L1〜L5・L-r2-1）
  - くわしくは `REPORT-pg.md`・`REVIEW-pg.md`。
- worktree `move-in-intake-pg`（`feat/pg-deploy`）は、消さずに残してある。

## merge のあとに main で走らせたもの

| コマンド | 終了コード | 結果 |
|---|---|---|
| `pnpm install --frozen-lockfile --ignore-scripts` | 0 | |
| `npx vitest run`（PGlite） | 0 | 9 ファイル 141 件 pass |
| `npx tsc --noEmit` | 0 | |
| `npx next build` | 0 | |
| `node server.mjs`（PGlite・新しい DATA_DIR・:3320・`TRUSTED_PROXY_HOPS=1`）＋ `python3 scripts/e2e.py` | 0 | 26/26 |
| 同じサーバーで `bash scripts/smoke.sh` | 0 | |

- Postgres での同じテスト（141/141）と、実のルートで同時に送るためしは、merge の前に `feat/pg-deploy` で行った（`REPORT-pg.md` の「直し 2 回め」）。merge のあとの main では、Postgres の回は走らせていない。
