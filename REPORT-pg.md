# 実装報告: 本番の形への準備（Postgres の口・Docker 一式・同意の分け・保存期間の自動けし）

- 場所: worktree `/home/hermes/cleancare/move-in-intake-pg`、ブランチ `feat/pg-deploy`（59efe79 から）。main のフォルダ・ブランチにはふれていない。
- 進め方: `/oh-my-claudecode:execute`（TDD）。先に落ちるテストをコミット（`5ce3a4a`: 7 ファイル失敗）→ 実装 → 通す。Docker 部分は `devops-engineer` スキルの方針（タグ固定・healthcheck・非 root・メモリ上限・秘密を image に入れない）で作った。
- 外にはつないでいない: push・デプロイ・レジストリへの push なし。本物の Google なし。pull したのは公式イメージ `node:20.19-bookworm-slim`・`caddy:2.10-alpine` だけ（`postgres:17-alpine` は手元にあった）。npm レジストリから `pg@8.23.1`・`@types/pg@8.23.1`（依頼の「pg の Db」のため）と、image の中で `pnpm@12.21.0` を入れた。
- `.env`・`.env.*`・鍵は読んでいない。`.env.example` は自分で書いた（名前だけ・値なし）。compose のためしの値は、スクラッチパッドの自作の `env.sh`（ためし用のパスワードとハッシュ）を shell の環境変数として渡した。
- ほかのコンテナ（5432・5433・5434 など）にはつないでいない。ためしの Postgres は `mii-pg-test`（127.0.0.1:55432）で、終わってから `docker rm -f` で消した。compose の一式は `docker compose down -v` でボリュームごと消した。自分で作った image `move-in-intake:local` も消した。

## 項目ごと

### 1. Postgres の口
- どこ: `src/lib/db.ts`。`Db` に `kind`・`exec`・`close` を足した。`createPgDb(url)`（`pg` Pool。トランザクションは `begin/commit/rollback`）、`dbTargetFromEnv` と `createDbFromEnv`（`DATABASE_URL` があれば Postgres、なければ PGlite（`DATA_DIR`）。既定は PGlite のまま）。`postgres://`・`postgresql://` で始まらない値なら、起動しない。
- マイグレーション: 同じ `SCHEMA` を両方で流す（`migrate(db)`）。Postgres では `pg_advisory_xact_lock` を取り、1 つのトランザクションで流す。これで、プロセスが同時に起動しても `drop constraint → add constraint` がぶつからない（deploy-plan.md の懸念への手当て）。
- 起動時: `instrumentation.ts` が、サーバーの起動時に `ctx()` を作る（DB・マイグレーション・保存期間の削除）。設定がおかしければ `exit 1` で止まる。それまでは、最初の要求が来るまで作らなかった。
- テスト: `tests/db-helper.ts` を足した。`TEST_DATABASE_URL` があれば、テストごとに新しい schema を作って Postgres を使い、終わったら消す（消えたことは、schema の数が 0 であることで確かめた）。`tests/db.test.ts`（DB の選び方・マイグレーションを 2 回・3 つ同時・v3 の列・ロールバック・値の形・`for update` の待ち）。**既存のテストもふくめて全 122 件を、PGlite と Postgres の両方で通した**。

### 2. Docker 一式（手元で組んだだけ）
- `Dockerfile`: 多段（deps → build → prod-deps → run）。`node` ユーザーで動く。`HEALTHCHECK` は `/admin/login`。秘密の値は入れない。`.dockerignore` で `.env*`・鍵・data・backups・secrets を外した。
- `docker-compose.yml`: app・postgres・backup・caddy。外に開くのは Caddy の 80/443 だけ（`HTTP_BIND`/`HTTPS_BIND` で変えられる）。app は `TRUSTED_PROXY_HOPS=1`。Google の鍵は、`SECRETS_DIR` を読み取り専用でマウントする。必須の値（`POSTGRES_PASSWORD`・`ADMIN_*`・`DOMAIN`）がなければ、compose が止まる。
- `Caddyfile`: `{$DOMAIN}` の差しこみ。`reverse_proxy app:3471`、HSTS、`-Server`。
- バックアップ: `ops/backup.sh`（backup コンテナ）。毎日 `BACKUP_AT`（日本時間、既定 03:30）より後に、その日の分がなければ `pg_dump -Fc` を取る（5 分おきに確かめる）。`BACKUP_KEEP_DAYS`（既定 14）日以上たったものは消す。権限は 600。`once` で今すぐ 1 回取れる。
- `.env.example`: 名前だけ。`.gitignore` に `!.env.example`・`backups/`・`secrets/` を足した。
- 試験専用: `compose.e2e.yml` と `ops/Caddyfile.e2e`（理由は下の「e2e について」）。
- README: 「DB」「同意」「保存期間」「公開（Docker）」「公開の順番（代表がすること／作り手がすること）」「手元で一式を動かす」を足した。

### 3. 同意の分け
- どこ: `src/lib/consent.ts`（文と版）、`validation.ts`（2 つのチェック）、`applications.ts`（版の確認と記録）、`ApplicationForm.tsx`（チェック 2 つ＋「전문 보기」で全文）、管理者の詳細画面（同意した時刻・版）、DB の v3 の列 `consent_{privacy,calendar}_{version,at}`。
- 文: privacy-consent-ko.md の案。① 개인정보 수집·이용（項目・目的・保存期間・第三者提供・安全管理・権利・問い合わせ先）、② Google 캘린더（Google LLC(미국)。入るもの・入らないもの・見る人）。差しこむ値は `BUSINESS_NAME`・`PRIVACY_CONTACT`・`RETENTION_DAYS_*`。未設定なら「(미정)」。
- 版: `privacy-v1-<差しこんだあとの全文の SHA-256 の先頭 12 文字>`。文が変わると版も変わる。フォームは表示した版を hidden で送る。サーバーの今の版とちがえば保存しない（「동의 문구가 바뀌었습니다」）。
- 変更のとき: 2 つのチェックを毎回もらう。版が同じなら、最初の同意の時刻をそのまま残す。版が変わっていれば、新しい版・時刻にして、履歴に `consent_renewed` を残す。
- テスト: `tests/consent.test.ts`（9 件）、`validation`、e2e（チェック①なし・②なしで保存されない、版を書きかえると保存されない、全文に (미정)、変更でもチェックが要る）。

### 4. 保存期間の自動けし
- どこ: `src/lib/retention.ts`（設定）、`ApplicationService.purgeExpired()`、`retention_purges` 表、起動時と 1 時間ごとの実行（`server.ts`）。
- 既定は無効: 2 つとも空なら、何も消さない。1 以上の整数だけ受けつける。`0`・`abc`・`1.5`・`30d`・`1e3` だと起動しない（Docker でも、`RETENTION_DAYS_DONE=abc` でコンテナが再起動をくり返すのを確かめた）。
- **決めたこと: 行ごと消す**（`application_history` も cascade で消える）。残すのは「いつ・done か closed か・何日の設定か・何件か」だけ（申込の id・個人情報は残さない）。個人情報の列だけを消す形にしなかった理由: 履歴の変更の前後の値や、ことわりのコメントにも個人情報が入っていて、消しもれが起きやすいから。
- 対象: 配送ずみ＝`approved` で、取り消しの申し出がないもの。**配送日＋N 日になる日（日本時間 0 時）から**消す。ことわり・取り消し＝ことわった・取り消した時刻の**日本の日付＋N 日**から消す。承認まち・変更の確認中・取り消しの申し出中は消さない。
- カレンダーの予定にはふれない（テストで upsert・remove の回数が変わらないことを確かめた）。
- テスト: `tests/retention.test.ts`（8 件）。境め: 1/5 23:59:59 JST は残り、1/6 00:00 JST に消える。UTC では前の日になるケース（00:10 JST）も入れた。
- 変異: `<=`→`<`、日付を UTC で数える、版の確認を外す → どれもテストが落ちた（2 / 2 / 1 件）。

## コマンドと終了コード（最後の状態）

| コマンド | 終了コード | 結果 |
|---|---|---|
| `npx vitest run`（PGlite） | 0 | 8 ファイル 122 件 pass（50.3 秒）。※その直前の 1 回は、機械の負荷（load 40〜229、ほかのワーカー）で 30 秒のタイムアウトが 2 件出て exit 1。同じテストを単独で動かすと pass した。その次の全体の実行は pass |
| `TEST_DATABASE_URL=postgres://…@127.0.0.1:55432/intake_test npx vitest run`（Postgres 17.11） | 0 | 8 ファイル 122 件 pass |
| `npx tsc --noEmit` | 0 | |
| `npx next build` | 0 | |
| ローカル `node server.mjs`（PGlite、:3320、HOPS=1）→ `python3 scripts/e2e.py` | 0 | 26/26 |
| `docker compose build` | 0 | |
| `docker compose -f docker-compose.yml -f compose.e2e.yml up -d` → Caddy 越しに `e2e.py`（BASE=http://localhost:3320） | 0 | 26/26（image を作り直したあと、新しいボリュームでもう一度 26/26） |
| `docker compose up -d`（本番の形、HOPS=1）→ `e2e_spoof.py` | 0 | 2/2（XFF を偽っても、申込は 5 件まで・ログインは 6 回目でしめだし） |
| `scripts/smoke.sh`（Caddy 越し） | 0 | |
| `docker compose exec backup sh /backup.sh once` | 0 | dump を作った。15 日前の偽のファイルは消え、13 日前のものは残った |
| 戻す練習（`restore_check` に `pg_restore`） | 0 | 件数が同じ（13 = 13） |
| `RETENTION_DAYS_DONE=abc` で app を起動 | — | `startup failed: RETENTION_DAYS_DONE 은 …` → 再起動をくり返す（期待どおり） |
| `RETENTION_DAYS_CLOSED=1` で起動（取り消しの 1 件を 3 日前に動かした） | — | 取り消しの 1 件だけが消え、今日のことわりは残った。`retention_purges`=`closed|1|1`。`dev_calendar_events` は変わらない |

- アプリのログ（docker）に、ためしの名前・住所・連絡先は 0 件だった（grep で確かめた）。

### e2e について（正直に）
- `e2e.py` は、ブラウザごとに `X-Forwarded-For` で別の客のふりをする。本番の形（Caddy の既定は、客の XFF を信じない）では、全員がひとつの送り元になる。そのため、申込の上限とログインのしめだしが、ためしどうしでぶつかる。
- そこで e2e.py は、**試験専用の重ね書き**（Caddy は私設のアドレスからの XFF を信じる＋app は `TRUSTED_PROXY_HOPS=2`）で流した。
- 本番の形そのもの（Caddy の既定＋HOPS=1）では、`e2e_spoof.py` と smoke を流した。
- 本番の形で、別々の本物の送り元から来る客を区別できるかは、手元では確かめられない（ここから送るものは、全部 docker のゲートウェイのアドレスから来る）。公開後に、2 つの回線から確かめること。

## のこったこと
- 本物の HTTPS（証明書の取得）、VPS、本物の Google は、ためしていない（禁止の範囲）。
- PGlite にあるデータを Postgres に移す道具はない（ためしのデータだけなので、空から始める前提）。
- バックアップのファイルは root の 600 なので、サーバーの外へ持ち出すには sudo か、backup コンテナの中からのコピーがいる。外へ持ち出す仕組みそのものは作っていない（README の作り手の 6）。
- `backup` は、起動した直後にその日の分を取る（03:30 を過ぎていれば）。最初の起動のときは、app のマイグレーションより前の、空の dump になることがある（害はない。次の日から中身が入る）。
- 機械の負荷が高いと、PGlite のテストが 30 秒のタイムアウトに当たることがある（コードの問題ではない）。
- 別のレビュアーによる確認はしていない（サブエージェントなしの指示）。

## オーナーに決めてもらうこと
1. **保存期間の日数**: `RETENTION_DAYS_DONE`・`RETENTION_DAYS_CLOSED`（案の例: 1 年／180 日）。決めるまでは無効で、同意の文は「(미정)」。「配送ずみ」は「配送日を過ぎた承認ずみ」と読んだ。レンタルの終わりを起点にするなら、終わりの日を持つ必要がある（いまはない）。
2. **消し方**: 行ごと消す（件数だけ残す）でよいか。
3. **Google カレンダーの古い予定**: 自動けしでは予定にふれない。住所が入った過去の予定を、代表が手で消すか、残すか。
4. **文の差しこみ**: 事業者名・問い合わせ先。案の「【주소】【대표자】【개인정보 담당자】」と「제정일」は、今回は入れていない（依頼が 3 つの値だったため）。②の「보는 사람」は「대표와 배송 담당자」と書いた。文は専門家の確認の前の案。
5. **以前の申込**（チェック 1 つのころ）は、同意の記録が空。もう一度同意をもらうか、そのままにするか。
6. バックアップの時刻・保存日数（既定 03:30・14 日）、サーバーの外の置き場所。
