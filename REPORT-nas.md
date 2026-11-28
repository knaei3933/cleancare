# REPORT-nas: NAS (UGREEN) で動かすための準備（手元だけ）

ブランチ `feat/nas`（611a234 から）。worktree `/home/hermes/cleancare/move-in-intake-nas`。コミット数 `git rev-list --count 611a234..feat/nas` = 6（この REPORT のコミットを含む）。

## まもったこと
- NAS（10.10.10.3 ほか）・Cloudflare・Google・ドメインにはつないでいない。push・デプロイなし。pull は公式イメージだけ（今回あらたな pull はなし。`cloudflare/cloudflared:2025.11.1` はタグの有無と対応 CPU を `docker buildx imagetools inspect` で見ただけで、pull していない）。
- `.env`・`.env.*`・鍵を読んでいない（読んだのは自分で書いた `deploy/nas/.env.example` だけ）。xtrace の形は使っていない。テスト用の値はスクラッチに一時ファイル（600）で作り、環境変数で渡し、終わってから名前を指定して消した。
- ほかのコンテナ（5432・5434 ほか）にはつないでいない。使い捨ての Postgres は `cleancare-nas-pgtest`（127.0.0.1:55433）。最後に `docker rm -f -v cleancare-nas-pgtest` で消した。compose 一式は `down -v`（`cleancare-pgdata`・`cleancare-db`・`cleancare-edge`）、image `cleancare-intake-app:local`・`cleancare-intake-app:arm64-check` は名前で `rmi`。prune は使っていない。
- 変異のためしは、コミットしてから `sed` でこわし、`git diff` のパッチを `git apply -R` でもどした（checkout/restore/stash は不使用）。

## 項目ごと

### 1. NAS 用の compose
- どこ: `deploy/nas/docker-compose.yml`、`deploy/nas/.env.example`、試験用 `deploy/nas/compose.local-test.yml` と `deploy/nas/fake-edge.mjs`。
- どう: app・postgres・backup・cloudflared。Caddy なし。プロジェクト `cleancare-intake`、コンテナ `cleancare-*`、ネットワーク `cleancare-db`（`internal: true`、postgres・backup だけ）と `cleancare-edge`（app・cloudflared）、ボリューム `cleancare-pgdata`。**ホストへのポートは 0**。cloudflared は `tunnel --no-autoupdate run`、トークンは `TUNNEL_TOKEN: ${CLOUDFLARE_TUNNEL_TOKEN:?}`（名前だけ）。app のポートは 3330。`TRUSTED_PROXY_HOPS=1`（客 → Cloudflare → cloudflared → app。Cloudflare が XFF の末尾に客の IP をつけ、app のソケットは cloudflared）。DB は既定で NAS の postgres、`DATABASE_URL`・`DATABASE_PASSWORD` で差しかえられる。
- 試験用の重ね書き: app を 127.0.0.1:3330 に、`fakeedge`（Cloudflare＋cloudflared のまね: 客の XFF を残し、末尾に実の相手アドレスを足す）を 127.0.0.1:3331 に。cloudflared は profile `tunnel` で起動しない。
- テスト: `tests/nas-compose.test.ts` 13 件（`docker compose config --format json` を空の `--env-file` で解く）。先に赤（ファイルなし）を確かめてから作った。変異 6 つ（保存 365・HOPS 2・internal false・名前 `intake-postgres`・postgres に 127.0.0.1:5432・トークンを任意に）はどれも fail（1〜2 件）、もどして 13/13。`tests/client-ip.test.ts` に Cloudflare の形の 1 件（HOPS=2 だといつわった値がえらばれることも）。
- 送り元のいつわり（HTTP）: fakeedge 越しに `e2e_spoof.py`（XFF を毎回かえる）→ 2/2（申込は 5 件でとまる・6 回目のログインはしめだし）。**変異 HOPS=2 では申込 6/6 が通って fail**（ログインのほうは HOPS=2 でも通った。ログイン側にはほかの止め（直列化など）もきいているためと見られる。申込のほうで段の数の誤りはつかまる）。
- arm64・amd64: `docker buildx`（default builder、qemu あり）で **両方組めた**。amd64 は compose build、arm64 は `--output type=docker,dest=<スクラッチ>.tar`（5 分 13 秒）。arm64 の image を qemu で起動し、`/admin/login` 200、`/apply` に「1825일 뒤」。

### 2. 保存期間
- どこ: compose の app `RETENTION_DAYS_DONE: ${RETENTION_DAYS_DONE:-1825}`・`RETENTION_DAYS_CLOSED: ${RETENTION_DAYS_CLOSED:-1825}`。`.env.example` と README-ko に「既定 5 年、`.env` でかえられる」。アプリのコードはかえていない（`retentionFromEnv` は 5 桁まで受けつける）。
- テスト: `nas-compose.test.ts`「기본 5년 = 1825일」「환경 변수로 바꿀 수 있다」。e2e の app（compose）は 1825 で起動し、同意文に「1825일 뒤」。

### 3. master（611a234）での Postgres のテスト
- 変更を入れる前の 611a234 そのままで、`cleancare-nas-pgtest`（postgres:17-alpine、PostgreSQL 17.11、127.0.0.1:55433）に対して vitest 全件 → **9 ファイル 141 件 pass**。Postgres を実際に使ったことは `pg_stat_database.xact_commit`=2432 で、`t_*` schema の残りが 0 であることで確かめた。PGlite でも 141 件 pass。
- 最後に feat/nas の HEAD でも両方: 10 ファイル 155 件 pass（Postgres・PGlite）。

### 4. 代表むけの手順書
- どこ: `deploy/nas/README-ko.md`（韓国語、1 段 1 行）。イメージの作り方（tar で NAS へ）、UGREEN Container Manager での読みこみ、Cloudflare Tunnel（Public Hostname は `cleancare-app:3330`）、保存期間、バックアップともどし方、Supabase へ（pg_dump → pg_restore → `DATABASE_URL`/`DATABASE_PASSWORD`）、消し方。
- 手元で確かめた: バックアップ `docker exec cleancare-backup sh /backup.sh once` → dump ができた。申込 5 件を消してから README の 3 段（stop → `pg_restore --clean --if-exists --no-owner` → start）で 5 件にもどり、app は healthy。Supabase のかわりに 55433 の別 DB `migrated` へ `pg_dump -Fc --no-owner --no-acl` → `pg_restore` し、`DATABASE_URL` だけ差しかえた app（`node server.mjs`、3330）で e2e 26/26。

### 5. 手元で compose を上げて e2e
- `docker compose -f docker-compose.yml -f compose.local-test.yml up -d app postgres backup fakeedge`（cloudflared はトークンがないので上げない）→ 4 つとも起動、app healthy。
- app に直接 `e2e.py`（BASE=http://127.0.0.1:3330）→ 26/26。fakeedge 越しに `e2e_spoof.py` → 2/2。

## コマンドと終了コード

| コマンド | 終了 | 結果 |
|---|---|---|
| `pnpm install --frozen-lockfile --ignore-scripts`（worktree） | 0 | |
| `TEST_DATABASE_URL=postgres://intake:***@127.0.0.1:55433/intake_test npx vitest run`（611a234） | 0 | 9 ファイル 141 件 |
| `npx vitest run`（611a234、PGlite） | 0 | 141 件 |
| `npx vitest run tests/nas-compose.test.ts`（compose を作る前） | 1 | 赤（ファイルなし） |
| 同上（作ったあと） | 0 | 13/13。変異 6 つはそれぞれ 1 |
| `docker compose … build app`（amd64） | 0 | |
| `docker buildx build --platform linux/arm64 --output type=docker,dest=…tar .` | 0 | 起動して /admin/login 200 |
| `compose … up -d app postgres backup fakeedge` → `python3 scripts/e2e.py`（:3330） | 0 | 26/26 |
| fakeedge（:3331）越しに `python3 scripts/e2e_spoof.py`（HOPS=1） | 0 | 2/2 |
| 同上、変異 HOPS=2 | 1 | 1/2（申込 6/6 通る） |
| `backup.sh once` → `pg_restore --clean --if-exists --no-owner` | 0 / 0 | 5→0→5 件 |
| `pg_dump -Fc` → 別 DB に `pg_restore` → `node server.mjs`（DATABASE_URL 差しかえ）→ `e2e.py` | 0 / 0 / 0 | 26/26 |
| `npx tsc --noEmit` | 0 | （1 回目は新テストの型で 2 → 直した） |
| `npx next build` | 0 | |
| `TEST_DATABASE_URL=…***… npx vitest run`（HEAD） | 0 | 10 ファイル 155 件、`t_*` 0 |
| `npx vitest run`（HEAD、PGlite） | 0 | 155 件 |

## のこったこと
- **cloudflared の段の数は本物では未確認**。トークンがないので、Cloudflare の XFF のつけ方（末尾に客の IP）を fakeedge でまねた。本番で最初に、app のログか DB の送り元が客ごとに分かれ、XFF をいつわっても変わらないことを見る必要がある。
- **Supabase への TLS は未確認**。`?sslmode=require` は、いまの `pg`（8.23）では証明書の検証まで行う扱いになる。Supabase の証明書で通るか、CA の指定が要るかは、本物の Supabase でためす必要がある（コードの変更が要るかもしれない）。
- `cloudflare/cloudflared:2025.11.1` は確かめたタグ。入れるときに新しい版にするかを見る。
- 同意文は「1825일 뒤」と出る（「5년」ではない）。
- default builder のビルドキャッシュは残っている（消すには prune が要り、きまりで使えないため）。
- レビューは別のレーンでしていない（この task は「サブエージェントなし」のため）。コーディネーター側で review/verify を通すこと。

## 代表に決めてもらうこと
1. NAS の型番・CPU（amd64 か arm64 か）。どちらでも組めるが、tar をどちらで作るかが決まる。
2. 公開に使うドメイン（Cloudflare に登録ずみか）と、サブドメインの名前（例 `apply.`）。
3. バックアップを置く NAS の共有フォルダと、NAS の外へのコピー先。保持 14 日でよいか。
4. ことわり・取り消しの保存も 5 年でよいか（今は配送ずみと同じ 5 年。もっと短くもできる）。
5. 同意文の表記を「1825일 뒤」のままにするか「5년」にするか。

---

# 直し 1 回め（REVIEW-nas.md の指摘、a409443 → HEAD）

コミット数 `git rev-list --count 611a234..feat/nas` = 15（この REPORT の追記を含む。この回は 9 コミット）。同じ worktree・`feat/nas`。master にはさわっていない。`REVIEW-nas.md` は未追跡のまま（検収の人のファイルなので、コミットしていない）。

## 指摘ごと

| 指摘 | どう直したか（どこ） | どのテスト |
|---|---|---|
| **M1** `.env` の変更が `docker start` で入らない | `deploy/nas/README-ko.md` の頭に「`.env` を変えたら `docker compose up -d`。start/restart/compose restart では入らない。UGREEN のどのボタンが作りなおしかは未確認」。`.env` のあとの「다시 시작」をすべて `docker compose up -d` に（2・4・5・7 章）。7 章（Supabase）を作りなおし: 1 stop → 2 dump → 4 `docker run --rm -it -v "$PWD":/w postgres:17-alpine pg_restore …`（NAS に pg_restore が無いため。L5 もいっしょに）→ 5 `.env` → 6 `docker compose up -d` → 7 `printenv DATABASE_URL` で確かめる → 8 `docker compose stop postgres backup`・`rm -- move.dump` → 9 もどしも `up -d` | **7 章を手元でそのとおりにやりなおした**（`.env` のかわりにスクラッチの env ファイル、Supabase のかわりに 55433 の `cleancare-nas-pgtest` の DB `migrated` を `cleancare-edge` につないだもの。TLS は無い）。NAS の申込 5 件 → dump 0 → restore 0（5 件）→ **わざと `docker start` すると `DATABASE_URL` は古いまま**（`postgres://intake@postgres:5432/intake`）→ `compose up -d` 0 で新しい URL → `compose stop postgres backup` のあとで e2e.py 26/26（migrated が 13 件、NAS の DB は止まっている）→ 9 段のもどし `up -d` で NAS の DB にもどり、NAS 側は 5 件のまま |
| **M2** トークンが起動のあとの章 | 2 章「Cloudflare Tunnel 토큰 만들기 (NAS에 올리기 전에)」（トークン・Public Hostname）→ 3 章 NAS に入れる（`.env` にトークンと `APP_BASE_URL`）→ 4 章 公開の確かめ。章番号をふりなおした | 文書だけ（順を目で確かめた。トークンが空だと一式が上がらないことは `nas-compose.test.ts` の既存テストのとおり） |
| **M3** IPv6 でしめだしをぬけられる | `src/lib/client-ip.mjs` に `sourceKey`（IPv6 は先頭 64 ビットで `xxxx:xxxx:xxxx:xxxx::/64`、`::ffff:a.b.c.d` と IPv4 はアドレスのまま、`[…]`・`%zone` をとる、アドレスでない値はそのまま）と `clientKey`（= `sourceKey(pickClientIp(…))`）。`server.mjs` は `clientKey` で `x-intake-client` をきめる → ログインのしめだしと申込の上限の両方が /64 で数える | 先に赤: `client-ip.test.ts` 4 件・`auth.test.ts` 1 件（「같은 /64 에서 5번 틀리면 같은 /64 의 다른 주소도 잠김, 다른 /64 는 들어감」）が `not a function` で fail → 実装して 27/27。変異（IPv6 をまとめない）で 3 fail、もどした。実のルート `scripts/e2e_ipv6.py`（新規、HOPS=1 の app に XFF `6.6.6.6, 2001:db8:…` を毎回かえて）3/3。変異（`server.mjs` を `pickClientIp` にもどして image を作りなおす）で **1/3**（申込 6/6 通る・しめだし無し）、もどした |
| **M4** Node 20 EOL | `Dockerfile` `ARG NODE_IMAGE=node:22.23.5-bookworm-slim`（`node:22-bookworm-slim` と同じ digest の、いまの 22 LTS の最新パッチ。amd64・arm64 あり）、fakeedge も同じ | 先に赤: `nas-compose.test.ts`「Node 판 (M4)」2 件（22 の版まで固定・fakeedge が同じ）が fail → 直して pass。app の `node -v` = v22.23.5（amd64）。arm64 は `buildx --platform linux/arm64` 0 → qemu で起動、`/admin/login` 200、`v22.23.5 arm64`。tsc・next build・vitest・e2e をやりなおした（下の表） |
| **M5** Supabase の `sslmode=require` | README-ko 7 章 5 段に「`?sslmode=require` が要る。⚠ 未確認: いまの `pg` は require を証明書の検査として扱い、`self-signed certificate in certificate chain` で落ちるおそれ。移す前に作業者が本物で 1 回ためす。ためす前はこの章をしない」。`deploy/nas/.env.example` の `DATABASE_URL` の上にも同じこと | 文書だけ。**Supabase にはつないでいない（未確認のまま）**。手元の 7 章のためしは TLS なし |
| **L1** 本物での HOPS の確かめ | README-ko 4 章 3〜7 段: LTE のスマホでわざと 5 回まちがえる → 6 回目の正しいパスワードで「잠시 로그인할 수 없습니다」→ すぐ家の Wi-Fi の PC で入れること。入れなければ HOPS がちがう、公開を止めて作業者へ。スマホのしめだしは 1 分でとける | 文書だけ（本物の cloudflared は手元で動かせない） |
| **L2** compose のテストの穴 | `nas-compose.test.ts` に: 秘密の名前（`_` で区切った部分が PASSWORD・TOKEN・HASH・SECRET・KEY）に `${X:-値}` の既定が無い（ほかの変数へわたすのだけ可）・postgres/backup/app の秘密の値は渡した値そのまま／image のタグは数字の版で始まる（自分で組む app だけ `:local`）／本文に `ports`・`network_mode`・`privileged` が無い／全サービス `unless-stopped`・postgres は `pg_isready`・Dockerfile の HEALTHCHECK | 変異 11 個（コミットのあと、`sed` → `git diff` のパッチを `git apply -R`、毎回 `git diff` 空を確認）: postgres の既定パスワード 1 fail・トークンの既定 3・ハッシュの既定 2・`postgres:alpine` 1・`cloudflared:latest` 2・版なし 2・postgres に `127.0.0.1:5432` 2・app に `3330:3330` 3・backup に `network_mode: host` は compose config 自体がエラーでファイルごと fail・postgres `restart: "no"` 1・healthcheck `true` 1。すべてつかまった |

## コマンドと終了コード（この回）

| コマンド | 終了 | 結果 |
|---|---|---|
| `npx vitest run tests/client-ip.test.ts tests/auth.test.ts`（M3 の実装前） | 1 | 5 fail（赤） |
| 同上（実装後） / 変異（まとめない） | 0 / 1 | 27/27 / 3 fail |
| `npx vitest run tests/nas-compose.test.ts`（M4 前） | 1 | 1 fail（赤） |
| 同上（L2 の追加後） / 変異 11 個 | 0 / すべて 1 | 18/18 |
| `docker buildx build --platform linux/arm64 --output type=docker,dest=<スクラッチ>.tar .`（Node 22） | 0 | 起動して `/admin/login` 200、`v22.23.5 arm64` |
| `compose --env-file <スクラッチ> -f docker-compose.yml -f compose.local-test.yml up -d --build app postgres backup fakeedge`（amd64） | 0 | app healthy、`node -v` v22.23.5 |
| 7 章: `docker stop` / `pg_dump` / `docker run … pg_restore` / `compose up -d` / `compose stop postgres backup` / もどしの `up -d` | 0 / 0 / 0 / 0 / 0 / 0 | 上の M1 の行 |
| （7 章の途中）`BASE=http://127.0.0.1:3330 python3 -I scripts/e2e.py` | 0 | 26/26（移したあとの DB で） |
| `python3 -I scripts/e2e_ipv6.py`（HOPS=1、:3330） / 変異 `server.mjs` | 0 / 1 | 3/3 / 1/3 |
| `TEST_DATABASE_URL=postgres://intake:***@127.0.0.1:55433/intake_test npx vitest run`（PG 17.11） | 0 | 10 ファイル 165 件。xact_commit 2418、`t_*` 0 |
| `npx vitest run`（PGlite） | 0 | 10 ファイル 165 件 |
| `npx tsc --noEmit` | 0 | |
| `npx next build` | 0 | |
| さいご: `compose … down -v` → `up -d --build app postgres backup fakeedge` | 0 | 4 つ起動、app healthy、image の `server.mjs` に `clientKey` |
| `BASE=http://127.0.0.1:3330 python3 -I scripts/e2e.py` | 0 | 26/26 |
| `BASE=http://127.0.0.1:3331 python3 -I scripts/e2e_spoof.py`（fakeedge 越し、HOPS=1） | 0 | 2/2 |
| `BASE=http://127.0.0.1:3330 python3 -I scripts/e2e_ipv6.py` | 0 | 3/3 |
| `docker exec cleancare-backup sh /backup.sh once` | 0 | dump ができた |

片づけ（名前で）: `compose --profile tunnel down -v`（コンテナ・`cleancare-pgdata`・`cleancare-db`）、`docker rm -f -v cleancare-nas-pgtest`、`docker network rm cleancare-edge`（pgtest をつないでいたので最後に）、`docker rmi cleancare-intake-app:local`・`cleancare-intake-app:arm64-check`。スクラッチの env・パスワード・ハッシュ・dump・tar・バックアップは `rm --` で消した。`tsconfig.tsbuildinfo` は `git diff` のパッチを `git apply -R` でもどした。prune は使っていない（default builder のキャッシュはのこる）。pull したのは公式の `node:22.23.5-bookworm-slim` だけ（タグの確認に `docker buildx imagetools inspect` を使った）。

## のこったこと
- **M5 は未確認のまま**: 本物の Supabase で `sslmode=require` が通るかはためしていない。落ちるなら CA を渡す設定（`sslrootcert` か `NODE_EXTRA_CA_CERTS`）を足す必要がある。README には「ためす前はこの章をしない」と書いた。
- **M1**: UGREEN の画面のどのボタンが作りなおしかは見られないので、README は SSH の `docker compose up -d` を確かな方法として書いた。
- **M3**: /64 でまとめるので、同じ /64 を使う人たち（同じ家・同じ会社）は、ひとまとまりで 5 回・5 件の上限になる。IPv4 の NAT と同じ扱い。Cloudflare の Access か WAF のレート制限を `/admin/*` にかける（検収の①）のは、Cloudflare 側の設定なので今回は入れていない。
- 今回直していない検収の指摘: L3（postgres の版の固定を minor まで・digest）、L4（`.dockerignore` の `**/secrets`・`**/backups`）、L6（外のバックアップの保持・塩なしハッシュ）。L5 は M1 のついでに 7 章 4 段だけ直した。
- レビューの別のレーンは動かしていない（task が「サブエージェントなし」のため）。もう一度検収を通すこと。

## 代表に決めてもらうこと（前のものに足して）
1. `/admin/*` に Cloudflare Access（メールでのログイン）をかけるか（コードを変えずに、総当たりをさらに止められる）。
2. Supabase に移す前に、作業者が本物の Supabase で 1 回ためすのを許すか（そのための Supabase のプロジェクトをだれが作るか）。
