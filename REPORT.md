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
