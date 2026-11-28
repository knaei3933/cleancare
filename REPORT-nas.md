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
