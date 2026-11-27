# 検収レビュー: move-in-intake（HEAD a3d36d2）

- レビュー: 2026-11-27。実装とは別のセッション（同じ Claude 系モデル。モデルを変えた検査ではない）。`/oh-my-claudecode:review` を使い、セキュリティの目でも見た。
- コードは直していない。このリポジトリで増えたファイルは `REVIEW.md` だけ（`git status --short` は REVIEW.md を書く前の時点で空）。`.env*` と鍵のファイルは読んでいない。
- ためしのコード・DB・ログは作業場所の外に置いた: `/tmp/claude-1000/-root-cleancarecleaning/51cd9c99-6fa3-4e7b-b3c8-204cf068e4b3/scratchpad/`（以下 `$S`）。一時フォルダなので消えることがある。大事な出力はこのファイルにそのまま書き写した。

## 合否

**合格（条件つき）: このまま代表に localhost・偽カレンダーでためしてもらってよい。** High はなし。ただし Medium の 1（取り消しと承認が重なると予定が残る）は、本物の Google カレンダーにつなぐ前に直すこと。Medium の 2（ロックアウト）は外に公開する前に直すこと。

## 走らせたもの（コマンドと終了コード）

| コマンド | 終了コード | 結果 |
|---|---|---|
| `pnpm install --frozen-lockfile --ignore-scripts --offline` | 1 | キャッシュにメタデータがなかった（`ERR_PNPM_NO_OFFLINE_META`）。オフラインをやめて下でやりなおした |
| `pnpm install --frozen-lockfile --ignore-scripts` | 0 | 「Lockfile is up to date」、supply-chain policy pass。install script は走らせていない |
| `npx --no-install vitest run` | 0 | 3 ファイル、37 件 pass |
| `npx --no-install tsc --noEmit` | 0 | |
| `npx --no-install next build` | 0 | /admin・/admin/[id]・/admin/calendar・/apply・/my は動的（ƒ） |
| 自分のためしのテスト `vitest run --root $S/probe`（probe.test.ts、probe2.test.ts） | 0 | 下の各指摘の証拠 |
| 変異テスト（`$S/mut` に写したコードで 8 か所をわざと壊す） | — | 8 件中 7 件でテストが落ちた（下を参照） |
| `next start -H 127.0.0.1 -p 3479`（DATA_DIR=`$S/data`、使い捨ての架空の管理者パスワード、NODE_ENV=production）に curl | — | HTTP でのためし（下を参照）。終わったあと止めた |

外のサービス・本物の Google にはつないでいない（`pnpm install` が npm registry からメタデータを取ったのを除く）。

---

## High

なし。

## Medium

### M1. 承認のカレンダー反映が終わる前に取り消すと、取り消した申込の予定が残り、画面には「反映済み」と出る
- **どこ**: `src/lib/applications.ts:285-307`（`syncCalendar`。DB を読む・カレンダーに書く・状態を書く、の 3 つが申込ごとに順番どおりにならない）。呼ぶ場所は `applications.ts:255-256`（approve）と `applications.ts:194-195`（cancelByCustomer）。
- **何が起きるか**: 代表の承認が DB に入る → `syncCalendar` が「approved」を読んで `calendar.upsert` を呼ぶ（Google だとネットワーク待ちの数百 ms）→ その間に顧客が取り消す → 取り消し側の `syncCalendar` が `remove` する → **あとから承認側の upsert が終わり、予定がよみがえる**。DB は `status=cancelled`、`calendar_status=synced` なので、代表の画面にも警告が出ない。決めごと「取り消しで予定が消える」が黙って破られる。配送スタッフが取り消しずみの家に行くおそれがある。同じ形で、承認と顧客の変更が重なると、`[변경 요청·재승인 대기]` の印が実際の状態とずれることがある（いまの順番ではずれなかった: P2b）。
- **どう確かめたか**: `$S/probe/probe2.test.ts` の P1b（upsert に 300 ms かかる偽カレンダーを使い、upsert の途中で cancelByCustomer）。出力（`$S/logs/probe2.log`）:
  `P1b {"cancel":true,"status":"cancelled","calendarStatus":"synced","eventStillExists":true,"order":["upsert:start","remove:done","upsert:done"]}`
  開発用の `DevDbCalendar` は同じ PGlite に書くので待ちが短く、ふつうに操作しても再現しにくい。それでも本物の Google につなぐと再現しうる。
- **直し方の案**（参考）: 申込 id ごとに sync を順番に流す。または upsert のあとで DB の version・status を読みなおし、変わっていればもう一度 sync する。カレンダー側に version を持たせて、古いものの書きこみを捨てる手もある。

### M2. ログインの総当たり対策が「全体で 1 つ」なので、だれでも代表をしめだせる
- **どこ**: `src/lib/auth.ts:26-27, 37-47`（`failures` と `lockedUntil` がプロセス全体で 1 つ。メモリにあるだけ）。
- **何が起きるか**: ユーザー名がでたらめでも 5 回まちがえれば、**本物の代表も 10 分ログインできない**。10 分ごとに 5 回送れば、ずっとしめだせる。一方で、しめだしが終わると数がゼロにもどるので、攻める側は 10 分ごとに 5 回ずつ（1 日 720 回）ためせる。サーバーを再起動すると数は消える。パスワードは 12 文字以上・scrypt（N=32768）なので、当てられるおそれは低い。問題は使えなくされること（可用性）。
- **どう確かめたか**: probe P3（`$S/logs/probe.log`: `P3 owner login after attacker 5 fails: null`）。HTTP でも同じ: username=someone で 5 回失敗したあと、正しい owner/パスワードでもエラーが返り、`Set-Cookie: cc_admin` は 0 件（`$S/logs/login2.h`）。
- **直し方の案**: 数を IP ごと（＋ユーザー名ごと）にする。しめだす代わりに、だんだん待ち時間を長くする。

## Low

### L1. `reissueLink` に UUID でない id を渡すと 500 になる
- **どこ**: `src/lib/applications.ts:260-268`（ほかのメソッドとちがい `UUID.test` をしていない）。`app/admin/actions.ts:58-63`。
- **何が起きるか**: ログインずみの代表だけが呼べるので、影響はエラー画面だけ。Postgres のエラー文 `invalid input syntax for type uuid` が例外として上がる（個人情報はふくまない）。取り消しずみの申込にもリンクを作りなおせるが、それで変更はできない（`CANCELLED`）ので問題はない。
- **証拠**: probe P5: `P5 throws: invalid input syntax for type uuid: "not-a-uuid"`、`P5 change cancelled via reissued token: false CANCELLED`。

### L2. 入居日（moveInDate）は年の範囲を見ていない
- **どこ**: `src/lib/validation.ts:92-93`。
- **何が起きるか**: `0001-01-01` や `9999-12-31` が通る。希望の範囲とのつながり（入居日より前の配送）も見ていない（REPORT の確認事項 5 と同じ）。希望の範囲のほうは、年 10000 も、ない日（2026-02-30）も、明日より前も、60 日をこえる範囲もことわる。
- **証拠**: probe P4（`P4 moveIn 0001-01-01: ok`、`P4 moveIn 9999-12-31: ok`、`P4 range 10000: {"rangeStart":"시작일을 골라 주세요.",...}`、`P4 range 2026-02-30: {"rangeEnd":...}`）。HTTP の server action に直接送っても同じ（下の「きれいだったもの」）。

### L3. 詳細画面をひらく（GET）だけで「見た」になる。そのことはテストされていない
- **どこ**: `app/admin/[id]/page.tsx:65`（描画のときに `markSeen`）。
- **何が起きるか**: 先読み（Link の prefetch は動的ページでは既定で全部は読まない）などで、見ていないのに赤い点が消えるおそれは小さいながらある。変異 M8（markSeen を何もしないものにする）でも 37 件 pass。つまり、このはたらきにはテストがない。

### L4. 代表のパスワードを変えても、いまのセッションは 12 時間生きたまま
- **どこ**: `src/lib/auth.ts:62-69`（セッションはパスワードのハッシュに結びついていない）。`src/lib/server.ts:22-24`。
- **何が起きるか**: パスワードがもれて変えたとき、もれた側のセッションは期限まで使える。`admin_sessions` を手で消す手順を README に書いておけばすむ程度。

### L5. 公開の申込フォームに、回数の上限がない
- **どこ**: `app/apply/actions.ts:6-12`。
- **何が起きるか**: 外に公開すると、だれでも申込を何件でも作れる（1 件ごとの項目には長さの上限があり、server action の本文は Next の既定で 1MB まで）。いまは localhost だけなので、公開するときの課題。

---

## 確かめて、きれいだったもの（決めごと・観点ごと）

**1. 決めごと**
- 承認したときだけ予定ができる・承認前はできない: テスト `applications.test.ts:26-30, 57-79`。範囲の外の日での承認はことわる（`:81-95`。変異 M2 で落ちる）。
- 承認後の変更 → 承認まちにもどり、予定は元の日付のまま題名に印がつく: `:149-161`（変異 M1・M4 で落ちる）。再承認で印が外れ、新しい日付・内容になる: `:163-177`。
- 取り消しで予定が消える（ふつうの順番のとき）: `:187-200`。取り消しのあとは変更も承認もできない: `:202-221`（変異 M3 で落ちる）。重なったときの穴は M1。
- 範囲は両端をふくめて 7 日以上・明日（JST）以降: `validation.test.ts`。probe P4 で 12-05〜12-11（7 日）は ok、12-05〜12-10（6 日）は NG、明日はじまりは ok。
- 記録: 作成・承認・変更（項目ごとの前→後）・取り消し・リンク再発行・カレンダー失敗が残る（`applications.test.ts:225-240`、スクリーンショット 11）。
- 同時の承認: 同じ版で 2 つ同時に承認すると、1 つだけ成功し、予定は 1 件、承認の記録も 1 件（probe P7: `P7 [ true, false ] events: 1 approved logs: 1`）。重複防止のキーは申込 id（`fake.ts` の on conflict upsert、テスト `:115-124`）。承認後に範囲を変えると、元の日付・印つきで残る（P6）。

**2. 秘密のリンク**: `crypto.randomBytes(32)` を base64url にした 43 文字（256 ビット）。DB には SHA-256 のハッシュだけ（テスト `:6-17`）。ハッシュで一致を引くので、比べる時間から漏れる道はない。形がちがうトークンは DB を引く前にことわる。リンクは `#t=` の後ろに置くので、サーバーのログや Referer に出ない。`Referrer-Policy: no-referrer`、/my は `Cache-Control: no-store`（curl で確認）。顧客に返す中身には代表のメモ・割引の判断をふくまない（`app/my/actions.ts:29-32`）。ほかの申込を見る道はない（id から引く API は代表専用）。

**3. 代表の画面（HTTP で確認。localhost:3479）**
- ログインなし・偽のクッキーで GET /admin、/admin/calendar、/admin/<uuid> → `307 → /admin/login`。
- ログインなしで server action の `reissueLink`（本物の id）・`retryCalendar`・`approve` を直接 POST → 303 でログイン画面。状態は「승인 대기」のまま、顧客のトークンも生きたまま。
- 有効なクッキーをつけ、`Origin: http://evil.example` から `reissueLink` → `[Error: Invalid Server Actions request.]` で 500。リンクは作りなおされなかった（Next の Origin 検査＋SameSite=Lax で CSRF をことわる）。
- クッキー: `HttpOnly; SameSite=lax; Secure`（production）、12 時間で切れる。セッションのトークンは 256 ビットの乱数で、DB には SHA-256 だけ。パスワードは scrypt（N=32768,r=8,p=1、ソルト 16B）で、`timingSafeEqual` で比べる。ログアウトで DB の行を消す。
- middleware はないが、ページ（3 つ）と action（approve・retryCalendar・reissueLink）のどれも、最初に `requireAdminOrRedirect` を呼んでいる。route handler はない。

**4. 入力の検査**: サーバーで検査している。HTTP で `submitApplication` の action に直接、6 日の範囲・今日はじまり・年 10000 を送ると、それぞれ `희망 기간은 최소 7일…`・`시작일은 2026-11-28 이후로…`・`마지막 날을 골라 주세요.` が返り、保存されなかった。項目ごとの長さの上限は 50〜1000。選択肢は設定にあるものだけ通す。人数は `^\d+$`（`1e1` はことわる）。承認のメモは 1000 字まで、時間帯は設定にあるものだけ。

**5. 個人情報**: アプリに `console.*` はない（`scripts/hash-password.mjs` が出すのはハッシュだけ）。ためしているあいだのサーバーのログ（`$S/logs/server.log`）にあったのは起動の行と「Invalid Server Actions request」だけで、名前・連絡先・住所は出ていない。カレンダーの失敗はエラーコードだけを残す。テストとスクリーンショットの値は架空のもの（「테스트 김하나」「東京都架空区見本町」「kakao: demo_user_01」。11・03 番を目で見た）。パスワードは環境変数から読み、git の履歴にあるのは例の行（`scrypt:32768:8:1:....`）だけ。

**6. テストの意味**: `.skip`・`.only`・todo はない。変異テスト 8 件のうち 7 件で落ちた:

| 変異 | 結果 |
|---|---|
| M1 変更の印をつけない | 1 fail |
| M2 承認日の範囲を見ない | 1 fail |
| M3 取り消しずみでも変更できる | 1 fail |
| M4 変更しても承認ずみのまま | 2 fail |
| M5 セッションの期限を見ない | 1 fail |
| M6 60 日の上限を外す | 1 fail |
| M7 承認で版を見ない | 1 fail |
| M8 markSeen を何もしないものにする | **37 pass（すりぬけ）** → L3 |

弱いところ: 重なり（M1）・ロックアウトが解ける時刻・IP ごとの数・HTTP でのログイン必須（`scripts/smoke.sh` だけ）は、自動テストにない。

## 見られなかったもの
- 本物の Google カレンダーとのつなぎ（`GoogleCalendarGateway` はまだない）。
- 公開のときの設定（HTTPS・リバースプロキシのもとでの Origin 検査・バックアップ）。
- 画面のアクセシビリティ・見た目の細かいところ（スクリーンショット 2 枚を見ただけ）。
- 同じ Claude 系モデルなので、モデルを変えて検査したことにはならない。このブリーフで subagent を使うことは禁止されていたので、レビュー skill の「2 つの軸を別の agent で」はやらず、1 回の読みでまとめた。
