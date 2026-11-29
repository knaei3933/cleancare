# REPORT-naslow: REVIEW-nas 再検収 2 の S2・S3（テストの穴）

ブランチ `feat/nas-low`（master 3958a0a から、worktree `/home/hermes/cleancare/move-in-intake-naslow`）。S1・M5 はオーナーの判断待ちなので、さわっていない。アプリのコードは変えていない（テストだけ）。

## S2: ID ごとの上限（20 回）・しめだしの窓（15 分）の境め

`tests/auth.test.ts` に 5 件:
- 1〜20 回めは `INVALID`、21〜23 回めは `LOCKED`（`scope: "account"`）、`login_account_failures` はちょうど 20 行（しめだし中の試しは数えない）。
- 窓のふち: 14 分 59 秒後は `LOCKED`、`retryAfterMs === 1000`。15 分 01 秒後は入れる。
- 窓の内と外: 1 回 → 14:59 後に 19 回 → しめだし。1 回 → 15:01 後に 19 回 → 入れる。
- とける時刻は「最近 20 回でいちばん古い失敗 + 15 分」: 10 回 → 5 分後に 10 回 → `retryAfterMs === 10 分`。10 分 01 秒後に入れる。
- しめだし中に 1 分ずつ進めながら 42 回まちがえても、のびない（最初の失敗から 15:01 で入れる）。

`tests/concurrency.test.ts` に 1 件: ちがう送り元 60 か所から同時にまちがえる → `INVALID` 20・`LOCKED(account)` 40・20 行。PGlite と Postgres の両方で走る（advisory lock の変異は Postgres でだけ落ちる。PGlite は接続が 1 本なので、もともと順に並ぶ）。

### 変異（`src/lib/auth.ts`、こわす前に e003931 をコミット済み、逆の置きかえで戻して毎回 `git diff` 空）

| 変異 | 結果 |
|---|---|
| `PER_ACCOUNT = 21` | 6 fail |
| `PER_ACCOUNT = 19` | 5 fail |
| `recent.length > PER_ACCOUNT`（= 21 回め） | 7 fail |
| 窓 5 分 | 3 fail |
| 窓 14 分 / 16 分 | 3 / 5 fail |
| 窓 +2 秒 / −2 秒 | 5 / 3 fail |
| とける時刻を「いちばん新しい失敗」から（`recent[0]`） | 1 fail |
| しめだし中の試しも数える（LOCKED の前に insert） | 2 fail |
| ID ごとの advisory lock をはずす | PGlite 4/4 通る・**Postgres 1 fail** |

- advisory lock の変異は 1 回めに「行を空文字に置きかえる」形にしたので、戻す側の置きかえ（空文字の数え）がまちがって止まった。`git diff` のパッチを `git apply -R` で戻し、`git diff` 空を確かめてから、「コメントに置きかえる」形でやりなおした（上の表はやりなおした結果）。`checkout`・`restore`・`stash` は使っていない。

## S3: compose のホストの名前空間

`tests/nas-compose.test.ts`:
- R4 のテスト（`docker compose config` の結果）に `userns_mode`・`uts`・`network_mode` が無いことを足した（`pid`・`ipc` は前からある）。
- 新しいテスト: `docker-compose.yml` と `compose.local-test.yml` の本文に `pid|ipc|userns_mode|uts|network_mode|cgroup: host` の行が無いことと、`userns_mode:` の行がそもそも無いこと。

### 変異（`deploy/nas/*.yml`、こわす前に b4d0df0 をコミット済み、毎回 `git diff` 空）

| 変異 | 結果 |
|---|---|
| app に `userns_mode: host` | 2 fail（前は 21/21 通った） |
| app に `userns_mode: "host"` | 2 fail |
| app に `pid: host` / `ipc: host` / `uts: host` | 2 / 2 / 2 fail |
| app に `network_mode: host` | ファイルごと fail（`networks` と両方あると `compose config` がエラー、終了 1） |
| backup に `userns_mode: host` | 2 fail |
| `compose.local-test.yml` の fakeedge に `userns_mode: host` | 1 fail（本文のテスト） |

## 走らせたもの（コマンドと終了コード）

| コマンド | 終了 | 結果 |
|---|---|---|
| `git worktree add -b feat/nas-low /home/hermes/cleancare/move-in-intake-naslow master` | 0 | |
| `pnpm install --frozen-lockfile --ignore-scripts` | 0 | |
| `npx vitest run`（直す前、PGlite） | 0 | 10 ファイル 175 件 |
| `npx vitest run tests/auth.test.ts tests/concurrency.test.ts`（足したあと 1 回め） | 1 | 1 fail / 31。そのログはのこせておらず、どの件かわからない。この回は 108 秒（ふだんは約 54 秒）かかったので、機械の負荷による 30 秒のタイムアウトとみている（たしかめてはいない）。そのあと同じコマンドを 4 回、`--reporter=verbose` で 3 回: すべて 0、31/31。60 本の件は約 2.4 秒 |
| `docker run -d --name cleancare-naslow-pgtest -p 127.0.0.1:55437:5432 -e POSTGRES_PASSWORD=*** … postgres:17-alpine` | 0 | |
| 変異の S2 11 個・S3 8 個（`python3 -I <scratch>/mut.py`） | 上の表 | |
| `npx vitest run`（PGlite） | 0 | 10 ファイル 182 件 |
| `TEST_DATABASE_URL=postgres://intake:***@127.0.0.1:55437/intake_test npx vitest run` | 0 | 10 ファイル 182 件。ログにパスワード 0 件、のこった `t_*` スキーマ 0 |
| `npx tsc --noEmit` | 0 | |
| `.skip(`・`.only(`・`.todo(` の検索（tests/） | — | 0 件 |
| `docker stop cleancare-naslow-pgtest` / `docker rm -v cleancare-naslow-pgtest` | 0 / 0 | のこりのコンテナ 0 |
| `git rev-list --count master..feat/nas-low` | 0 | 3（このレポートのコミットをふくむ） |

片づけ: `tsc` がかえた `tsconfig.tsbuildinfo` は `git diff` のパッチを `git apply -R` で戻した（`git diff` 空）。スクラッチのパスワードのファイルは `rm --` で消した。prune は使っていない。ほかのコンテナ・ポートにはつないでいない。`.env*`・鍵のファイルは開いていない。push・デプロイ・NAS へのアクセスはしていない。
