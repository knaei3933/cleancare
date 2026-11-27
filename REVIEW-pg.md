# 検収: feat/pg-deploy（59efe79 → 999e9f8）

- 2026-11-27。実装とは別のセッションで、`/oh-my-claudecode:review` を使い、セキュリティの目でも見た（同じ Claude 系のモデルなので、モデルを変えた検査ではない）。subagent は使っていない（ブリーフの指示）。コードは直していない。
- worktree `/home/hermes/cleancare/move-in-intake-pg`（ブランチ `feat/pg-deploy`）だけで作業した。main のフォルダにはふれていない。ブランチは切りかえていない。
- `.env`・`.env.*`・鍵のファイルは読んでいない。**`.env.example` も `.env.*` に当たるので読んでいない**（中身は見ていない。下の「見られなかったもの」）。push・デプロイ・外への登録はしていない。イメージは、手元にあった公式の `postgres:17-alpine`・`caddy:2.10-alpine`・`node:20.19-bookworm-slim` だけを使った（新しい pull はなし）。
- ためしの場所: `$S` = `/tmp/claude-1000/-root-cleancarecleaning/51cd9c99-6fa3-4e7b-b3c8-204cf068e4b3/scratchpad`。ログは `$S/pg`、compose は `$S/compose`、ためしのテストは `$S/probe5/pg.test.ts`、変異は `$S/mut4`。

## 合否

**main にまぜてよい（条件つき）。** High はない。Medium の M1（Postgres では申込の上限が同時の送信で破られる）は、**公開する前に直すこと**。手元でためすときの PGlite では起きない。

---

## Medium

### M1. Postgres では「数えてから書く」ところに行のロックがない。同時に送ると、申込の上限（10 分に 5 件）をこえる。ログインの失敗の数もいくつか消える
- **どこ**:
  - `src/lib/applications.ts:215-224`（`submit`: `select count(*) … from submit_events` → `insert`）。READ COMMITTED のもとで、同じ送り元のトランザクションどうしがたがいの insert を見ないまま数える。
  - `src/lib/auth.ts:119-140`（`recordFailure`: 行がまだないときは `for update` で何もロックできない → `insert … on conflict do update set failures = $2`。$2 は古い値から計算した数なので、更新が消える）。
- **何が起きるか**: PGlite は接続が 1 つなので、トランザクションが 1 本ずつ流れていた。Postgres（本番の形）では本当に同時に流れるので、こうなる:
  - 同じ送り元から同時に送ると、上限をこえて保存される。L5（r1）の対策が、本番では効かない。
  - ログインでは、送り元ごとの数（ID を変えながらためす攻撃に対する上限 10）が少なく数えられる。送り元＋ID の数（5）はほぼ正しく数えられ、しめだしもかかる。なので代表の守りは保たれている。しめだしは、むしろ長くなる方向だった（`lock_count` 7 → 60 分）。
- **どう確かめたか**:
  - probe P1（Postgres 17、pool 10）: 同じ送り元から 12 件を同時に送ると、**Postgres は 11 件を受けつけ、PGlite は 5 件**（`$S/pg/probe5.log`: `P1 {"pgAccepted":11,"pgliteAccepted":5,"limit":5}`）。
  - **実のルート**: `node server.mjs`（Postgres、hops=0、:3330）に、server action の `submitApplication` を 12 本同時に送った（`xargs -P 12`）→ **token が 8 件、「짧은 시간에…」が 4 件**。DB の行も 8。
  - probe P2: ちがうパスワードで 12 回同時にログインすると、`s:`（送り元）の failures=5、`su:`（送り元＋ID）の failures=11。
- **直し方の案**: 数える前に、送り元のハッシュで `pg_advisory_xact_lock(hashtext($1))` を取る。またはトランザクションを SERIALIZABLE にして、失敗したらやりなおす。login は `insert … on conflict do update set failures = login_attempts.failures + 1 … returning failures` のように、DB の側で数を足す形にする。テストは、Postgres のときに同時に送る 1 件を足す。

## Low

### L1. 取り消し・ことわりのときにカレンダーの削除が失敗した（error の）申込も、保存期間で行ごと消える。Google の予定（住所入り）が残り、もう「다시 반영」できない
- **どこ**: `src/lib/applications.ts:504-511`（closed を消す条件に `calendar_status` を見ていない）。
- **どう確かめたか**: probe P3: 取り消しを承認したときに偽カレンダーの削除を失敗させた（`cal:"error"`、予定が残る）→ 30 日たって自動けしすると、行は消え、**予定はカレンダーに残った**（`dEventStillInCalendar:true`）。
- 代表は、その間ずっと「반영 실패」を見ているはず。なので、起こるのは代表が N 日のあいだ再実行しなかったときだけ。案: `calendar_status = 'error'` の closed は消さない（または、消す前に `calendar.remove` をためし、成功したものだけ消す）。配送ずみの予定を残すかどうかは、オーナーが決めること 3（REPORT-pg）のとおり。

### L2. `pg` に接続のタイムアウトがない。DB に届かないと、起動が止まったまま、要求も返らない
- **どこ**: `src/lib/db.ts:218-222`（`connectionTimeoutMillis`・`statement_timeout` を決めていない）、`instrumentation.ts:8-13`。
- **どう確かめたか**: `DATABASE_URL=postgres://…@127.0.0.1:59999/x`（だれも聞いていないポート）で `node server.mjs` → 「ready」と出たあと 40 秒たっても終わらない。`/apply`・`/admin/login` は 15 秒で curl が打ち切り（000）。`pg.Pool` だけで同じことをしても、20 秒たって答えがない（この機械のネットワークでは、ことわりの応答が返らないことがある）。
- compose では `depends_on: service_healthy` があるので、ふつうは起きない。ただし、Docker は unhealthy のコンテナを再起動しない。案: `connectionTimeoutMillis: 10_000` と、ほどほどの `statement_timeout`。

### L3. `POSTGRES_PASSWORD` を URL エンコードせずに `DATABASE_URL` に入れている
- **どこ**: `docker-compose.yml:16`、README:220（「긴 무작위 값」とだけある）。
- `@`・`/`・`:`・`#`・`%` などが入ると、URL がこわれる（起動しない、または別のホストを見にいく）。README に「英数字だけ（例 `openssl rand -hex 32`）」と書くとよい。

### L4. バックアップの最初の 1 件が空になる／ホストの利用者からは読めない（REPORT-pg の「のこったこと」どおり）
- **どう確かめたか**: compose を立ち上げた直後の dump は 831 バイト（マイグレーションの前）。ファイルは `root:root 600`。README の戻し方（`… pg_restore … < backups/…dump`）は、ホストの利用者の shell がファイルを読めないので、sudo が要る。README の 202 行めに一言あるとよい。

### L5. `.dockerignore` の `*.pem`・`*.key`・`.env*` は、いちばん上の階層だけに効く
- **どこ**: `.dockerignore:9-13`。`secrets/` などの下の階層にある `foo/.env`・`foo/key.pem` は、build の段で `COPY . .` に入る（いまの run の段には写されないが、build の段のキャッシュには残る）。`**/.env*`・`**/*.pem`・`**/*.key` にするとよい。いまのリポジトリには、そういうファイルはない（image の中を `find` したら 0 件）。

---

## 走らせたもの（コマンドと終了コード）

| コマンド | 終了コード | 結果 |
|---|---|---|
| `pnpm install --frozen-lockfile --ignore-scripts`（worktree） | 0 | Lockfile is up to date、146 entries policy pass |
| `node_modules/.bin/vitest run`（PGlite） | 0 | 8 ファイル、**122 件 pass** |
| `docker run -d --name review-mii-pg … -p 127.0.0.1:55433:5432 postgres:17-alpine`（自分の使い捨て） | 0 | |
| `TEST_DATABASE_URL=postgres://rv:…@127.0.0.1:55433/intake_rv node_modules/.bin/vitest run` | 0 | 8 ファイル、**122 件 pass**。ログにパスワードは 0 件。終わったあと、`t_*` の schema は 0 |
| `node_modules/.bin/tsc --noEmit` | 0 | |
| `node_modules/.bin/next build` | 0 | |
| `node server.mjs`（Postgres、hops=1、:3330）＋ `python3 scripts/e2e.py $S/pg/shots` | 0 | **26/26**（同意 6 件をふくむ） |
| 同じサーバーで `bash scripts/smoke.sh` | 0 | |
| ためしのテスト `vitest run --root $S/probe5`（Postgres） | 0 | P1〜P5（上と下の証拠） |
| `docker compose -p review-mii-c -f docker-compose.yml -f $S/compose/override.yml build`（image 名を `review-mii-app:local` に変えただけ） | 0 | |
| 同じものを `up -d`（HTTP_BIND=127.0.0.1:3334、HTTPS_BIND=127.0.0.1:3335、DOMAIN=http://localhost。値は自分の shell の環境変数） | 0 | app・postgres は healthy |
| Caddy 越しに `e2e_spoof.py`・`smoke.sh` | 0 / 0 | 2/2 |
| `docker exec … backup sh /backup.sh once`（2 回）・戻す練習 | 0 | 下を参照 |
| `docker compose … down -v`、`docker image rm review-mii-app:local` | 0 | コンテナ・ボリュームが 0 件残っていることを確かめた |
| 変異 12 件（`$S/mut4`、PGlite）＋ D1 を Postgres で 3 回 | — | 下の 5 |

片づけ: `review-mii-pg` は `docker rm -f` で消した。そのとき無名のボリュームが残ったので、中に自分の `intake_race` の DB があることを確かめてから、それ 1 つだけを `docker volume rm` した。D1 のための 2 つめのコンテナ（`review-mii-pg2`）は `--rm` で立てて、止めて消した。ほかのコンテナ（5432・5434・55432 など）にはつないでいない。**ほかの人のものらしい、ぶら下がったボリュームが 2 つある**（2026-11-27T07:57Z・08:17Z にできたもの。作り手の `mii-pg-test` の `rm -f` のあとかもしれない）。私のものではないので、さわっていない。

---

## 1. Postgres の口

| 見たこと | 結果 | 証拠 |
|---|---|---|
| 同じテストが両方で通るか | **通る**（122/122 × 2）。テストのファイルは、どれも `createTestDb()` を通っていて、Postgres でも本当に走っている | `grep createTestDb tests` |
| トランザクション・ロック | `begin/commit/rollback` で、エラーのときは rollback する。トランザクションの中で pool（`this.db`）を使うところはない（自分で自分を待つことはない）。承認・変更・取り消しは `for update`。**ただし M1**（数えてから書くところ） | `grep` の一覧、P1・P2 |
| 版の番号・反映の列 | r2・r3 の版の検査（`where version = $4`）は、どちらの DB でも同じ SQL。P5: 日付の文字列・`at` の Date・`version`・`calendar_version` の型は、PGlite と pg で同じ | P5 |
| advisory lock | `pg_advisory_xact_lock` を 1 つのトランザクションでとる。**外すと、Postgres で 3 回中 2 回 `deadlock detected`（40P01）**。ロックには意味がある。テスト（3 つ同時）がそれを捕まえる（確率的） | D1 の結果 |
| DATABASE_URL がログに出るか | **出ない**。わざとパスワードに `LEAKCHECK_PW_123` を入れた 5 つの形（届かないポート・パスワードちがい・こわれた URL・ないホスト・mysql://）で起動して、ログに 0 件。エラーは `startup failed: <メッセージ>` だけ | `$S/pg/leak.log`（上書きずみ。結果は上のとおり） |

## 2. Docker 一式

| 見たこと | 結果 |
|---|---|
| root で走らせない | `USER node`（uid 1000）。`/app` は root のもので、node からは書けない（`touch: Permission denied`） |
| 秘密がイメージに入らない | image の中で `.env*`・`*.pem`・`*.key`・サービスアカウントの json・REPORT/REVIEW を `find` しても 0 件。`docker history` にパスワードやトークンの文字はない。Config.Env は NODE_ENV・HOST・PORT・HOPS だけ。（L5: 下の階層の除外） |
| `.dockerignore` に `.env` | ある（`.env`・`.env.*`・`!.env.example`） |
| Postgres を外にさらさない | `docker port`: app・postgres・backup は空。外に出ているのは Caddy の `127.0.0.1:3334/3335` だけ（ためしの値。既定は 80/443） |
| パスワードは環境から | `${POSTGRES_PASSWORD:?…}` で、なければ止まる。ためしでは、自分の shell の環境変数で渡した（worktree に `.env` はない） |
| Caddy・HTTPS・ヘッダ | `{$DOMAIN}` なので、ドメインのときは自動で HTTPS（手元では http://localhost なので、証明書は見ていない）。応答に HSTS・`X-Frame-Options: DENY`・`nosniff`・`no-referrer`・`no-store` があり、`Server` は消えている |
| TRUSTED_PROXY_HOPS=1 と合うか | **合う**。Caddy の既定は、客の XFF を信じずに書きかえる。Caddy 越しに `e2e_spoof.py` → XFF を偽っても、申込は 5 件、ログインは 6 回めで止まる（2/2） |
| compose.e2e.yml が本番に混ざらないか | **混ざらない**。compose が自動で読むのは `compose.override.yml`・`docker-compose.override.yml` だけで、`compose.e2e.yml` は `-f` で名指ししたときだけ。`docker compose config --services` は 4 つのサービスだけ |
| backup.sh | ファイルは `-rw------- root root`（umask 077）。コンテナの TZ は Asia/Tokyo が効く（`date` が JST）。保存の日数: 14 日 5 時間前のものは消え、13 日 17 時間前のものは残る。名前のちがうファイルにはさわらない。**戻す練習**: `restore_check` に `pg_restore` → 件数（申込・履歴・login_attempts）が `5/5/2 = 5/5/2`。（L4: 最初の 1 件は空、ホストからは sudo が要る） |

## 3. 同意の 2 つ分け

- **実のルートで**（`node server.mjs`＋Postgres、server action を直接）: ①だけ → `calendarConsent` のエラー、②だけ → `privacyConsent` のエラー、どちらもない → 2 つともエラー、版を `privacy-v1-000000000000` に書きかえる → 「동의 문구가 바뀌었습니다」。どれも保存されない（行の数は変わらない）。e2e の同意 6 件も pass。
- **残るもの**: 保存された 8 件は、どれも `consent_privacy_version`・`consent_privacy_at`・`consent_calendar_version`・`consent_calendar_at` が入っていた（`privacy-v1-e9a3ffbc4293`・`calendar-v1-b22328e40a94`）。版は「差しこんだあとの全文」の SHA-256 なので、文が変われば版も変わる。変更のときは、2 つのチェックを毎回もらう。版が同じなら、最初の時刻を残す（変異 K5 で落ちる）。
- 変異 K1〜K5（どちらかを任意にする・版の検査を外す・時刻を残さない・毎回時刻を書きかえる）は、どれも落ちる。

## 4. 保存期間の自動けし

- **未設定なら何も消さない**: `RETENTION_DAYS_*` が空なら `purgeExpired` はすぐ 0 を返し、起動のときもタイマーを置かない（`server.ts:61-64`）。変異 R4（空なら 1 日）で落ちる。
- **境め**（probe P3、30 日、配送日 12/07）: 2027-01-05 23:59:59 JST は残り、2027-01-06 00:00 JST に消える。取り消し（12/01 JST）は 12/31 から消える。
- **進行中は消さない**: 承認のあと変更して承認まち（b）、承認ずみで取り消しの申し出中（c）、一度も承認していない（e）は、2027-03-01 になっても残った。変異 R1（申し出中も消す）・R2（承認まちも消す）・R3（境めを `<` にする）で落ちる。
- **カレンダー**: 自動けしは予定にふれない（変異 R5 で落ちる）。配送ずみの予定は Google に残る（オーナーが決めること）。**取り消し・ことわりで削除に失敗していた予定も残る → L1**。消したあとに「다시 반영」や顧客のリンクを使っても、エラーにはならない（`null`、P4）。

## 5. テストの意味

- `.skip`・`.only`・`.todo`・`skipIf`・`expect(true)` はない（grep で 0 件）。
- 変異 12 件（PGlite）: K1 2 fail・K2 2・K3 2・K4 2・K5 1・R1 1・R2 1・R3 1・R4 2・R5 1・D2（URL の検査を外す）1。**D1（advisory lock を外す）は PGlite では 122 pass**（PGlite ではロックを取らないので当然）。Postgres では 3 回中 2 回落ちた（deadlock）。1 回は通るので、たしかめの力は確率的。
- テストにないもの: Postgres で同時に送ったときの申込の上限・ログインの数（→ M1）、error の closed を消すとき（→ L1）。

## 見られなかったもの

- `.env.example` の中身（ブリーフの「`.env.*` を読まない」に従った）。秘密の値が入っていないかは、作り手の報告（「名前だけ・値なし」）だけ。読んでよいなら、読んで確かめる。
- 本物のドメインでの HTTPS（証明書の取得）・VPS・本物の Google・CDN の前段。
- 本番の形で、本物の別々の送り元の客を区別できるか（手元からは、全部 docker のゲートウェイから来る。REPORT-pg のとおり）。
- 同意の文そのものの法的な妥当性（専門家の確認の前の案だと、作り手が書いている）。
