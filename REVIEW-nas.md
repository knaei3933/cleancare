# REVIEW-nas: feat/nas（611a234 → a409443）の検収

レビュー: 作り手とは別のセッション。`/oh-my-claudecode:review` を使い、セキュリティの目でも見た。コードは直していない。ブランチは `feat/nas` のまま。
compose を上げるためしと変異のためしは、worktree の外（スクラッチの `git archive HEAD` のコピー）でした。worktree の compose・テストには手を入れていない。

**合否: 条件つきで可。NAS に入れる前に README-ko の 2 点（M1・M2）を直すこと。インターネットに公開する前に M3（IPv6 でのログイン総当たり）と M4（Node 20 の EOL）の対策を入れること。compose そのもの（ポート 0・DB internal・`cleancare-` の名前・秘密は名前だけ・1825 日・バックアップ）は、手元のためしで約束どおりに動いた。**

## 指摘（重いものから）

### M1（中・README）: `.env` を書きかえたあと `docker start` / 再起動では新しい値が入らない。6 章（Supabase へ）がそのとおりにやると失敗する
- どこ: `deploy/nas/README-ko.md` 6 章 5〜6 段（`.env` に `DATABASE_URL` を入れて → `docker start cleancare-app`）、8 段（もどすとき）。3 章 4・7 段、4 章 3 段の「다시 시작」も同じおそれ。
- ためし（手元、compose 一式）: `.env` に `RETENTION_DAYS_DONE=730` を足して
  - `docker stop` → `docker start cleancare-app` → コンテナの値 `1825`（変わらない）
  - `docker restart cleancare-app` → `1825`
  - `docker compose restart app` → `1825`
  - `docker compose up -d …` → `730`（作りなおして初めて入る）
- 起きること: 6 章のとおりにすると、app は NAS の postgres を使いつづけ、代表は Supabase に移ったと思う。そのまま 7 段で `cleancare-postgres` を止めると app が DB につながらず止まる（または移したあとの申込が NAS 側にだけ入り、Supabase には無い）。8 段のもどしも同じく効かない。トークンを変える 3 章 4・8 段（漏れたときの差しかえ）も、古いトークンのまま動きつづけるおそれ。
- 直しかた（案）: 値を変えたら `docker compose up -d`（UGREEN なら、プロジェクトの「再構築／再作成」にあたる操作）と書く。UGREEN の画面のどのボタンが作りなおしになるかは未確認。

### M2（中・README）: 2 章をその順でやると 7 段の「시작」で止まる（トークンは 3 章で作るため）
- どこ: README-ko 2 章 4 段（`CLOUDFLARE_TUNNEL_TOKEN`(3장)）→ 7 段（시작）→ 3 章でトークンを作る。
- compose は `TUNNEL_TOKEN: ${CLOUDFLARE_TUNNEL_TOKEN:?…}` なので、トークンが空なら一式がまったく起動しない（`nas-compose.test.ts`「토큰·비밀번호가 없으면 compose 가 멈춘다」が通ることで確かめた。cloudflared だけでなく app・postgres も上がらない）。
- 直しかた（案）: 3 章（トークンを作る）を 2 章の前に出すか、2 章 4 段に「先に 3 章 1〜3 段をする」と書く。3 章 4 段の「다시 시작」は M1 と同じく作りなおしにする。

### M3（中・セキュリティ、もとからのコード）: IPv6 だと送り元が 1 アドレスずつ別になり、ログインのしめだしを回避できる
- どこ: `src/lib/client-ip.mjs`（アドレスの文字列をそのまま使う）、`src/lib/auth.ts:59`（キーは「送り元」と「送り元＋ID」の 2 つだけ。ID だけの全体の上限は無い）。この diff ではないが、Cloudflare 越しにインターネットへ出すのはこのブランチが初めて。
- 起きること: Cloudflare は既定で IPv6 の客を受け、`X-Forwarded-For` に IPv6 を入れる（Cloudflare 側の既定は未確認、手元では確かめていない）。IPv6 の /64 は 2^64 アドレスあるので、攻撃する人はアドレスを毎回かえて、`/admin/login` に「5 回でしめだし」なしで総当たりできる。速さを決めるのは scrypt だけになる。申込の 5 件の上限も同じく回避できる。
- 直しかた（案）: どれか一つでも。① Cloudflare で `/admin/*` に Access（または WAF のレート制限）をかける（コードを変えない）② IPv6 は /64 にまとめて数える ③ ID ごとの全体の上限（ゆるいしめだし）を足す。

### M4（中・セキュリティ）: app のイメージが Node 20（2026-04-30 で EOL）
- どこ: `Dockerfile:3` `ARG NODE_IMAGE=node:20.19-bookworm-slim`（組んだイメージの `node -v` = `v20.19.6`）。fakeedge（試験用）も同じ。
- 起きること: インターネットに出す app が、セキュリティの直しがもう出ない Node で動く。この diff の外のファイルだが、NAS で公開するのはこのブランチ。
- 直しかた（案）: Node 22 LTS（または 24）に上げて、テスト・e2e をやりなおす。

### M5（中・未確認）: Supabase の `?sslmode=require` は、いまの `pg` では証明書の検証まで行い、Supabase の CA が無いと通らないおそれが高い
- どこ: README-ko 6 章 5 段。`pg-connection-string@2.14.1` で `sslmode=require` を解くと `ssl: {}`（＝ verify-full、Node の既定の CA で検証）になり、`SECURITY WARNING … treated as aliases for 'verify-full'` が出ることを手元で確かめた。
- 起きること: Supabase の DB の証明書は Supabase 自身の CA で署名されている（と理解している。本物にはつないでいない＝未確認）。そうなら `self-signed certificate in certificate chain` でつながらない。作り手の REPORT ののこりの 1 項目と同じ。
- 直しかた（案）: Supabase の CA を置き `sslrootcert`（または `NODE_EXTRA_CA_CERTS`）を渡す手順にする。`uselibpqcompat=true&sslmode=require`（検証なしの暗号化だけ）にするのは弱いので、えらぶなら理由を書く。Supabase に移す前に本物でためす。

### L1（低〜中・未確認）: 送り元の段の数（HOPS=1）は fake edge の上では正しいが、e2e は「少なすぎる」誤りをつかまえない。本番で確かめる段が README に無い
- 確かめたこと（手元、fakeedge 越し、HOPS=1）: `e2e_spoof.py` 2/2。DB の `submit_events.source_hash` は `sha256("submit:" + 192.168.0.1 など)` と一致し、えらばれたのは fakeedge が足した「客」のアドレス（docker の gateway）で、いつわった `10.9.0.x` でも fakeedge 自身でもなかった。
- 変異 HOPS=0（スクラッチのコピーで）: `e2e_spoof.py` は **2/2 で通った**。そのとき 5 件の申込の source はすべて fakeedge（192.168.0.3）＝客全員が 1 つにまとまる形。つまり e2e は「HOPS が大きすぎる（いつわりが通る）」はつかまえるが、「小さすぎる（客全員が同じ数え方になり、だれか 1 人の 5 回まちがいで代表がしめだされる・申込が全体で 5 件で止まる）」はつかまえない。compose の単体テストは `"1"` に固定しているので、いまの値はまもられている。
- fake edge と本物のずれ（どれも未確認）: ① 本物の cloudflared が XFF に自分の相手（Cloudflare の edge）をさらに足すなら、HOPS=1 は edge の IP をえらび、上の「小さすぎる」の形になる。② fake edge は `CF-Connecting-IP`・`X-Forwarded-Proto` をつけない（app は使っていないので今は影響なし）。③ fake edge は `Host` をそのまま渡すが、cloudflared が `Host` を `cleancare-app:3330` に書きかえる設定だと、Next の server action の Origin 確認で申込・ログインが落ちるおそれ（既定では元の Host を渡すと理解しているが未確認）。
- 直しかた（案）: README-ko 3 章の最後に「2 つのちがう回線（スマホの LTE と家の Wi-Fi など）からログインをわざと 5 回まちがえ、もう一方がしめだされないこと」を足す。

### L2（低・テストの穴）: compose のテストが通ってしまう変異がある（スクラッチのコピーで、1 つずつ入れてもどした）
| 変異 | 結果 |
|---|---|
| postgres の `POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:-changeme}`（既定のパスワード） | **13/13 通る**（app・backup 側の `:?` があるので「空なら止まる」テストは通る） |
| postgres の image を `postgres:alpine`（版なし） | **13/13 通る**（`/:[\w.-]+$/` は `17-alpine` も `alpine` も通す） |
| postgres の `restart: "no"` | 13/13 通る |
| postgres の healthcheck を `true` に | 13/13 通る |
| backup を edge にも | 1 fail（つかまる） |
| postgres を edge にも | 1 fail（つかまる） |
- 直しかた（案）: compose の本文に `:-` の後ろに値がある秘密の名前（`*PASSWORD*`・`*TOKEN*`・`*HASH*`）が無いこと、image のタグに数字の版があること、全サービスの `restart`、postgres・app の healthcheck をテストに足す。

### L3（低）: イメージの版の固定がゆるい
- `postgres:17-alpine`（17.x と alpine がかわる。手元のは 17.11）、`node:20.19-bookworm-slim`（パッチがかわる）、`cleancare-intake-app:local`。digest の固定は無い。`cloudflare/cloudflared:2025.11.1` は固定されているが、出てから約 1 年たっている。Cloudflare は古い cloudflared の支援を切るので、入れる日に新しい版にするかを見る（今の支援の期限は未確認、つないでいない）。
- 直しかた（案）: `postgres:17.11-alpine` のように minor まで、できれば `@sha256:` で固定。

### L4（低）: NAS の既定の `./secrets`・`./backups` が docker のビルドの入力に入る
- `.dockerignore` の `secrets`・`backups` は一番上のフォルダにしか当たらない。`deploy/nas/secrets/dummy-key.json`・`deploy/nas/backups/intake-dummy.dump`（どちらもスクラッチのコピーに置いたダミー）が、`COPY . .` の中に入ることを、別の小さな Dockerfile で確かめた。
- 最後のイメージ（run 段）には入らない（`ls /app` = config・next.config.mjs・node_modules・package.json・server.mjs・src）。ただし build 段とビルドキャッシュには入る。README 1 章 4 段（NAS の上で `docker compose build`）だと、Google の鍵と個人情報入りの dump がキャッシュに入り、組むたびに全部の dump を読む。
- 直しかた（案）: `.dockerignore` に `**/secrets`・`**/backups`。

### L5（低・README）: 6 章 4 段の `pg_restore` を NAS の SSH で直接たたく形
- UGOS に `pg_restore` があるかは未確認（ふつうは無い）。`docker run --rm -i postgres:17-alpine pg_restore …` の形にすると確実。Session pooler のときユーザー名が `postgres.<프로젝트>` になることも書いておくとよい。`move.dump`（個人情報入り）を終わったら消す段も無い。

### L6（低・情報）: バックアップと保存期間
- `BACKUP_DIR` のコピーを NAS の外に置く（5 章 2 段）と、消した申込がそこに 5 年をこえてのこる。外のコピーにも保持の日数を決めることを書く。dump は暗号化していない（権限 600 は確かめた）。
- `submit_events`・`login_attempts` の送り元は「塩なしの sha256(IP)」なので、IPv4 なら総当たりでもとの IP にもどせる（もとからのコード。「IP 원문을 남기지 않음」は言いすぎ）。

## きれいだったもの（確かめた）
1. **ポート 0**: `docker ps` で postgres `5432/tcp`（未公開）、app はテスト用の重ね書きのときだけ `127.0.0.1:3330`。本体の compose は `ports` なし（テストも 13/13）。
2. **DB は internal**: `docker network inspect cleancare-db` → `Internal=true`、つながっているのは app・backup・postgres。`cleancare-edge` は app・fakeedge（本番では cloudflared）だけ。cloudflared は DB の網にいない。
3. **名前**: プロジェクト `cleancare-intake`、コンテナ・網・ボリュームはすべて `cleancare-`。この機械のほかのコンテナ（`kanei-*`・`buzz-*`）とぶつかっていない。
4. **秘密は名前だけ**: compose に値は無い（`:?` で必須）。`DATABASE_URL` の既定にパスワードは入っていない（`PGPASSWORD` で渡す）。`DATABASE_PASSWORD` が空なら `POSTGRES_PASSWORD` にもどる（入れ子の `${…:-${…:?}}` はテストで解けている）。
5. **再起動・healthcheck**: 全サービス `unless-stopped`。postgres は `pg_isready`、app は Dockerfile の HEALTHCHECK（`/admin/login`）で healthy。backup は app の healthy を待つ。cloudflared と backup には healthcheck が無い（低い、指摘にはしない）。
6. **保存期間 1825 日**:
   - compose の既定を `retentionFromEnv` に通すと `{doneDays:1825, closedDays:1825}`。
   - 境めのテスト（スクラッチの `tests/review-retention-1825.test.ts`、worktree には入れていない）: 配送ずみ 2026-12-07 → 2031-12-05 23:59:59 JST に残り、2031-12-06 00:00 に消える（2028 の閏日をまたいで 1825 日）。ことわり 2026-12-01 23:30 JST → 2031-11-30 00:00 に消える、取り消し 2026-12-02 00:10 JST → 2031-12-01 00:00（前の日の 23:59:59 には残る）。PGlite・Postgres の両方 3/3。
   - compose の app で: ことわりの日を 1826 日前・1824 日前にした 2 行 → app を作りなおすと `retention: deleted done=0 closed=1`、1824 日前のほうは残った。`/apply` に「1825일 뒤 지웁니다」。
7. **バックアップ**: 起動したとき（03:30 を過ぎていて、その日の dump が無い）に 1 つ作った。`backup.sh once` → `intake-YYYYMMDD-HHMMSS.dump`、権限 `-rw-------`、持ち主 `BACKUP_UID:GID`。13・14・15 日前の日付にしたダミーのうち 14・15 日前のものが消え、13 日前と名前のちがうファイルはのこった（＝14 日分）。コンテナの `date` は JST。
8. **もどしの手順（README 5 章 4〜6 段をそのまま）**: 申込 4 件 → 全部消す → `docker stop cleancare-app cleancare-backup` → `docker exec -i cleancare-postgres pg_restore -U intake -d intake --clean --if-exists --no-owner < …dump`（0）→ `docker start …`（0）→ 4 件、app healthy。
9. **e2e**: compose の app に直接 `e2e.py` 26/26。fakeedge 越しに `e2e_spoof.py` 2/2。
10. **テスト**: `test.skip`・`.only`・`todo` は無い。`nas-compose.test.ts` は `docker compose config` を本当に解く（docker が無ければ落ちる、飛ばさない）。`.env` を読まないよう空の `--env-file` を渡している。

## 走らせたもの（コマンドと終了コード）

| コマンド | 終了 | 結果 |
|---|---|---|
| `pnpm install --frozen-lockfile --ignore-scripts`（worktree） | 0 | lockfile そのまま |
| `npx vitest run`（PGlite） | 0 | 10 ファイル 155 件 |
| `docker run -d --name cleancare-review-pgtest -p 127.0.0.1:55435:5432 postgres:17-alpine`（PG 17.11） | 0 | |
| `TEST_DATABASE_URL=postgres://intake:***@127.0.0.1:55435/intake_test npx vitest run` | 0 | 10 ファイル 155 件。`xact_commit`=2368、`t_*` schema の残り 0 |
| `npx tsc --noEmit` | 0 | |
| `npx next build` | 0 | |
| （スクラッチのコピーで）`docker compose --env-file <スクラッチ> -f docker-compose.yml -f compose.local-test.yml build app` | 0 | |
| 同 `up -d app postgres backup fakeedge` | 0 | 4 つ起動、app healthy |
| `BASE=http://127.0.0.1:3330 python3 -I scripts/e2e.py` | 0 | 26/26 |
| `down -v` → `up -d` → `BASE=http://127.0.0.1:3331 python3 -I scripts/e2e_spoof.py`（HOPS=1） | 0 | 2/2 |
| 変異 HOPS=0 で同じ | 0 | 2/2（つかまらない、L1） |
| `npx vitest run tests/review-retention-1825.test.ts`（PGlite / Postgres 55435） | 0 / 0 | 3/3 |
| `docker restart cleancare-app`（1826・1824 日前の行を入れて） | 0 | closed=1 消えた、1 行のこる |
| `docker exec cleancare-backup sh /backup.sh once`（2 回） | 0 / 0 | 14・15 日前のダミーを pruned |
| README 5 章 4〜6 段 | 0 / 0 / 0 | 4→0→4 件 |
| `.env` 変更 → `docker start` / `docker restart` / `compose restart` / `compose up -d` | 0 | 1825 / 1825 / 1825 / 730（M1） |
| `npx vitest run tests/nas-compose.test.ts`（変異 6 つ、スクラッチ） | 0,0,1,1,0,0 | L2 の表 |
| 別の小さな Dockerfile で build の入力を見る（`--output type=local`） | 0 | L4 |
| README 1 章 2 段そのまま `docker buildx build --platform linux/amd64 -t cleancare-intake-app:local --output type=docker,dest=<スクラッチ>/cleancare-app.tar .` → `docker load -i`（2 章 2 段のかわり） | 0 / 0 | 200 MB。そのあと `compose up -d`（`--build` なし）は組みなおさずに読みこんだイメージを使い、app healthy |

片づけ（名前を指定して）: `compose … down -v`（`cleancare-app`・`-postgres`・`-backup`・`-fakeedge`、網 `cleancare-db`・`cleancare-edge`、ボリューム `cleancare-pgdata`）0、`docker stop`/`rm -v cleancare-review-pgtest` 0、`docker rmi cleancare-intake-app:local` 0。prune は使っていない（default builder のキャッシュはのこる）。スクラッチの env・パスワード・tar・バックアップ・コピーは `rm --` で消した。`tsc` がかえた `tsconfig.tsbuildinfo` は `git diff` のパッチを `git apply -R` でもどし、`git diff` は空（のこるのは未追跡の `REVIEW-nas.md` だけ）。

## 読まなかったもの・確かめられなかったもの
- `deploy/nas/.env.example` は読んでいない（きまり「`.env.*` を読まない」が名前に当たるため）。値が空であることは `tests/nas-compose.test.ts` の 1 件（`.env.example に compose が読む名前がすべてあり、値は空`）が通ることで間接に見ただけ。compose で使うためしの値は、スクラッチに自分で作った env ファイル（600）から渡した。
- 本物の cloudflared・Cloudflare・Supabase にはつないでいない（M3・M5・L1・L3 の「未確認」）。cloudflared は起動していない（ダミーのトークンでも Cloudflare に出ていくため）。
- UGREEN Container Manager の画面（プロジェクトの「시작」「다시 시작」がどの docker の操作になるか、`build:` があるときに tar のイメージを使うか）は見られない。
- arm64 のビルドはしていない（作り手の REPORT で済）。

---

# 再検収: 直し 1 回め（a409443 → a843574）

レビュー: 前と同じ別セッション。`/oh-my-claudecode:review` を使い、セキュリティの目でも見た。コードは直していない。ブランチは `feat/nas` のまま。compose を上げるためしはスクラッチの `git archive HEAD` のコピーで、L2 の変異は worktree で（1 つずつ文字列を置きかえ → テスト → 逆の置きかえ → そのファイルの `git diff` が空を毎回確かめた）。

**合否: NAS に入れてよい。入れる前に直さなければならないものは無い。ただしインターネットに公開する前に、`/admin/*` に Cloudflare Access（またはレート制限）をかけるかを代表が決めること（R1）。Supabase への移行（7 章）は、本物でためすまでしないこと（M5 は未確認のまま）。**

## 前の指摘が直ったか

| 指摘 | 判定 | 確かめたこと |
|---|---|---|
| M1 `.env` の変更が入らない | **直った** | README の頭と 3・4・5・7 章が `docker compose up -d`。手元で: `.env`（スクラッチの env ファイル）に `DATABASE_URL=…/migrated` を足して `docker start cleancare-app` → `printenv DATABASE_URL` は古い `…/intake` のまま → `compose up -d` 0 → `…/migrated`。7 章の順（1 stop 0 → 2 pg_dump 0 → 4 `docker run --rm -i -v "$PWD":/w postgres:17-alpine pg_restore …` 0 → 5 `.env` → 6 `up -d` 0 → 7 printenv が新しい URL → 9 もどし `DATABASE_URL=` で `up -d` 0、`…/intake` にもどり healthy）。移した DB で e2e.py 26/26（下の注）。Supabase のかわりに同じ postgres の別 DB を使い、`--network cleancare-db` をつけ、TLS は無い。 |
| M2 トークンの順 | **直った** | 2 章でトークンと Public Hostname を作り、3 章で `.env` に入れて起動。順に読んで前の章への参照だけになった。 |
| M3 IPv6 でしめだしをぬける | **直った（/64 の範囲で）。のこりは R1** | 下の「M3 のためし」。 |
| M4 Node 20 EOL | **直った** | `Dockerfile` `node:22.23.5-bookworm-slim`。組んだ app で `node -v` = `v22.23.5`、healthy。build・e2e 26/26・spoof 2/2 はかわらず通った。変異（Dockerfile を node:20.19 にもどす）は 2 fail。 |
| M5 Supabase の sslmode | **未確認のまま（文書で止めてある）** | README 7 章 5 段に ⚠ と「ためす前はこの章をしない」。NAS に入れる妨げではない。 |
| L1 本物での HOPS の確かめ | **直った（小さな穴 R3）** | README 4 章 3〜7 段。 |
| L2 compose のテストの穴 | **おおむね直った（のこり R4）** | 下の変異の表。 |
| L5 pg_restore | 直った | 7 章 4 段がコンテナで。ただし `-it` は TTY の無いところでは落ちる（SSH ならふつうは TTY があるので問題ない）。 |

### M3 のためし
- `sourceKey` に直接いろいろな形をわたした（`node --input-type=module`）:
  - 大文字・0 埋め・`::` の位置ちがい: `2001:DB8:1:2::1`・`2001:db8:1:2:0:0:0:1`・`2001:0db8:0001:0002::ffff`・`2001:db8:1:2::`・`2001:db8:1:2:a:b:c:d`・`2001:db8:1:2::1.2.3.4`・前後の空白・`[…]` → すべて `2001:db8:1:2::/64`。`2001:db8:1::2` と `2001:db8:1:0::5` も同じ `2001:db8:1:0::/64`。正規の形（`2001:db8:1::/64`）ではないが、同じ /64 はいつも同じ文字列になるので、数え方としては正しい。
  - IPv4 射影: `::ffff:1.2.3.4`・`::FFFF:1.2.3.4`・`0:0:0:0:0:ffff:0102:0304` → `1.2.3.4`（IPv4 と同じ）。`::1.2.3.4`（古い互換形）・`::ffff:0:1.2.3.4` は `0:0:0:0::/64` にまとまる。Cloudflare がこの形を送ることはまず無いので、問題にしない。
  - いつわりの XFF: `clientKey("2001:db8:aa:1::1, 2001:db8:bb:1::1", …, 1)`・カンマのあとの空白なし・ヘッダーが 2 本（配列）→ どれも末尾の `2001:db8:bb:1::/64`。前のほうにいつわりを入れても効かない。
  - アドレスでない値（`010.1.1.1`・`1.2.3.4:5678`・`[…]:443`）はそのまま。Cloudflare が足す末尾の値はふつうの形なので、問題にしない。
- 実のルート（compose の app、HOPS=1、:3330）で `e2e_ipv6.py`: 3/3・3/3・2/3・2/3（4 回、毎回 `down -v` からやりなおし）。2/3 のときも DB では `su:sha256("login:2001:db8:ef:1::/64\nowner")` の行が `lock_count=1`・しめだし中で、`admin_sessions` は 1 行（ちがう /64 の正しいログインだけ）＝**しめだしは効いていて、スクリプトのほうがまちがえて FAIL にしている**（R2）。
- 変異（スクラッチのコピーで `server.mjs` を `pickClientIp` にもどし、イメージを組みなおす）: `e2e_ipv6.py` 1/3（申込 6/6 が通り、しめだしも無い）→ つかまる。もどしてもとと同じになったことを `diff` で確かめた。vitest はこの変異をつかまえない（server.mjs はユニットテストが無い。e2e だけがつかまえる）。

### L2 の変異（worktree、テストは `nas-compose`・`client-ip`・`auth` の 3 ファイル 45 件）
| 変異 | 結果 |
|---|---|
| postgres の `POSTGRES_PASSWORD` に `:-changeme` | 1 fail |
| `DATABASE_URL` の既定に `intake:changeme@` | 1 fail |
| トークンに `${…-値}`（コロンなし） | 3 fail |
| postgres `postgres:alpine` / cloudflared `:latest` | 1 / 2 fail |
| postgres `restart: "no"` / healthcheck を `true` | 1 / 1 fail |
| postgres に `ports: 127.0.0.1:5432` / app に `privileged: true` | 2 / 1 fail |
| DB の網 `internal: false` / HOPS `"2"` / 保存の既定 365 | 1 / 1 / 1 fail |
| Dockerfile を Node 20 に | 2 fail |
| `sourceKey` を「まとめない」/「128 ビット全部」/「射影を見ない」 | 3 / 3 / 2 fail |
| postgres の `POSTGRES_PASSWORD` を `:-`（空の既定） | **45 通る**（R4） |
| backup に `/var/run/docker.sock` をマウント | **45 通る**（R4） |
| app に `cap_add: ["SYS_ADMIN"]` | **45 通る**（R4） |
| `server.mjs` を `pickClientIp` に | **45 通る**（e2e_ipv6 がつかまえる、上） |
毎回、逆の置きかえのあとでそのファイルの `git diff --stat` が空。

## あらたな指摘・のこり（重いものから）

### R1（中・セキュリティ、公開前に決める）: /64 より大きい範囲を持つ人は、まだしめだしを回避できる
- `sourceKey` は /64 で数える。家や会社の回線でも /56（256 個の /64）、トンネル業者やクラウドでは /48（65,536 個の /64）がふつうにただで手に入る。/48 を持つ人は、/64 を変えるたびに「5 回でしめだし」がやりなおしになる。単純に計算すると 65,536 × 5 回、1 分のしめだしが切れればさらにくり返せる。
- ID ごとの全体の上限が無いのは前と同じ（`src/lib/auth.ts:59` のキーは「送り元」と「送り元＋ID」だけ）。
- REPORT の「代表に決めてもらうこと 1」（`/admin/*` に Cloudflare Access）がこれへの答え。コードを変えるなら、ID だけのゆるい全体のしめだし（たとえば 1 時間に 50 回）。**NAS に入れるのはよいが、`/admin` を公開する前にどちらかを決めること。**

### R2（低・テスト）: `e2e_ipv6.py` のしめだしの確かめがときどきまちがえて FAIL になる
- `scripts/e2e_ipv6.py` の 6 回目は `wait_for_selector(".banner-error, a[href='/admin/calendar'], h1")`。ログインの画面にはもともと `h1` があるので、結果が出る前に待ちが終わり、エラーの帯がまだ無い → 「잠기지 않음」で FAIL。手元 4 回中 2 回。反対に「まちがって PASS」になることはない（「잠시」が出たときだけ PASS）。
- 直しかた（案）: `h1` をはずし、`.banner-error` かログイン後の URL を待つ。

### R3（低・README）: 4 章の「손님 구분 확인」で、④でしめだされないときの指示が無い
- 送り元が客ごとでなく Cloudflare の edge の IP になってしまう形だと、edge の IP は接続ごとにかわることがあるので、スマホの 5 回が別々に数えられて ④ で**しめだされない**ことがある。いまの 6 段は「③でも잠기면」の場合しか書いていない。
- 直しかた（案）: 6 段に「④でしめだされない（6 回目に入れてしまう）ときも公開を止めて作業者に」を足す。

### R4（低・テスト）: compose のテストが通してしまう変異がのこる
- 空の既定のパスワード（`${POSTGRES_PASSWORD:-}`）: postgres のイメージは空のパスワードでは起動を止めるので、実害はない（安全側に倒れる）。
- `docker.sock` のマウント・`cap_add`: いまの compose には無い。今後だれかが足したときに止まらない。`volumes` に `/var/run/docker.sock` が無いこと・`cap_add` が無いことを、`privileged` のテストと同じところに足すとよい。

### R5（情報）: 7 章の途中で e2e が 25/26 だった
- 移した DB には、もとの DB の `submit_events`（申込の数え）も入るので、同じ送り元からすぐ e2e をすると申込の上限に当たった（25/26）。`submit_events` を消してからは 26/26。アプリのまちがいではない（数えも引きついでいる）。

## のこりの L3・L4・L6 は NAS に入れる前に要るか
- **L3（postgres の版を minor まで・digest）: 入れる前には要らない。** `17-alpine` は 17 の中でしか動かないので、データの形はかわらない。入れた日の版（いまは 17.11）を README か `.env` のメモにのこすとよい。cloudflared の版は入れる日に新しいかを見ること（前と同じ）。
- **L4（`.dockerignore` の `**/secrets`・`**/backups`）: README 1 章 4 段（NAS の上で `docker compose build`）をのこすなら、入れる前に直すのがよい。** NAS の `deploy/nas/secrets`（Google の鍵）と `deploy/nas/backups`（個人情報入りの dump）がビルドの入力とキャッシュに入るため。作業 PC で tar を作る道だけにするなら（1 章 2〜3 段）、入れる前でなくてよい。1 行の直し。
- **L6（外のバックアップの保持・塩なしのハッシュ）: 入れる前には要らない。** 5 年の保存とそろえるため、NAS の外のコピーを始める前に、そこで何日のこすかを代表が決めること。

## 走らせたもの（この回、コマンドと終了コード）

| コマンド | 終了 | 結果 |
|---|---|---|
| `pnpm install --frozen-lockfile --ignore-scripts`（worktree） | 0 | |
| `npx vitest run`（PGlite、手元の Node は v20.20.2） | 0 | 10 ファイル 165 件 |
| `docker run -d --name cleancare-review-pgtest -p 127.0.0.1:55435:5432 postgres:17-alpine` | 0 | |
| `TEST_DATABASE_URL=postgres://intake:***@127.0.0.1:55435/intake_test npx vitest run` | 0 | 10 ファイル 165 件。`xact_commit`=2415、`t_*` 0、ログにパスワード 0 件 |
| `npx tsc --noEmit` / `npx next build` | 0 / 0 | |
| `test.skip`・`.only`・`.todo` の検索 | — | 0 件 |
| L2・M3・M4 の変異 20 個（worktree、`npx vitest run` 3 ファイル） | 上の表 | 毎回 `git diff` 空 |
| `node` で `sourceKey`・`clientKey` に 24 の形 | 0 | 上の「M3 のためし」 |
| （スクラッチのコピーで）`compose … build app` / `up -d app postgres backup fakeedge` | 0 / 0 | 4 つ起動、app healthy、`node -v` v22.23.5、イメージの `server.mjs` に `clientKey(` |
| `BASE=http://127.0.0.1:3330 python3 -I scripts/e2e.py` | 0 | 26/26 |
| `down -v` → `up -d` → `BASE=http://127.0.0.1:3331 python3 -I scripts/e2e_spoof.py` | 0 | 2/2 |
| `BASE=http://127.0.0.1:3330 python3 -I scripts/e2e_ipv6.py`（4 回、毎回 `down -v` から） | 1, 1, 0, 0 | 2/3, 2/3, 3/3, 3/3（R2。DB ではしめだしは毎回効いていた） |
| 変異 `server.mjs`→`pickClientIp` で `up -d --build` → `e2e_ipv6.py` | 0 → 1 | 1/3（つかまる） |
| もどして `up -d --build` → `e2e.py` | 0 → 0 | 26/26 |
| 7 章: `docker stop` / `pg_dump` / `docker run --rm -i … --network cleancare-db postgres:17-alpine pg_restore` / `docker start`（わざと） / `compose up -d` / printenv | 0 / 0 / 0 / 0 / 0 / — | start では古い URL、`up -d` で新しい URL |
| 移した DB で `e2e.py` | 0 | 25/26 → `submit_events` を消して 26/26（R5） |
| もどし（`DATABASE_URL=` で `up -d`） | 0 | `…/intake`、healthy |
| `docker exec cleancare-backup sh /backup.sh once` | 0 | dump ができた |

片づけ（名前を指定して）: `compose … down -v` 0（`cleancare-*` のコンテナ・`cleancare-pgdata`・`cleancare-db`・`cleancare-edge`）、`docker stop`/`rm -v cleancare-review-pgtest` 0、`docker rmi cleancare-intake-app:local` 0。のこりは 0 件（コンテナ・ボリューム・網）。prune は使っていない。スクラッチの env・パスワード・dump・コピーは `rm --` で消した。`tsc` がかえた `tsconfig.tsbuildinfo` は `git diff` のパッチを `git apply -R` でもどし、`git diff` は空（のこるのは未追跡の `REVIEW-nas.md` だけ）。きまりからのずれ: スクラッチのコピーを作りなおすとき、まだ無かったフォルダへの `rm -rf --` を、ほかのコマンドと同じ行で 1 回走らせた（消したものは無い）。

## 読まなかったもの・確かめられなかったもの
- `deploy/nas/.env.example` は今回も読んでいない（diff もそのファイルだけ見ていない）。「値が空」はテストが通ることで間接に見ただけ。
- 本物の cloudflared・Cloudflare・Supabase（M5・R1 の範囲・R3）。UGREEN の画面。
- arm64 のビルドはしていない（REPORT で済）。手元の vitest・tsc・next build は Node 20 で走った。Node 22 での build・起動は、イメージを組むところ（compose build）で確かめた。

---

# 再検収 2: 直し 2 回め（a843574 → 1b3bb41）

レビュー: 前と同じ別セッション。`/oh-my-claudecode:review` を使い、セキュリティの目でも見た。コードは直していない。ブランチは `feat/nas` のまま。compose・マイグレーション・同時アクセスのためしはスクラッチの `git archive` のコピー（611a234 と HEAD）で、R1・R4・L4 の変異は worktree で。

**合否: master にまぜて NAS に入れてよい。のこりはどれも低い（下の S1〜S3）。インターネットに `/admin` を出す前に Cloudflare Access をかけるかは、前と同じく代表が決めること（S1）。**

## 直ったか

| 指摘 | 判定 | 確かめたこと |
|---|---|---|
| R1 /48 で /64 をかえてぬける | **直った（のこりは S1）** | 下の「R1 のためし」 |
| R2 `e2e_ipv6.py` のゆれ | **直った** | `down -v` からを 6 回: 6 回とも 4/4・終了 0（spoof も 6 回とも 2/2）。変異（スクラッチで `server.mjs` を `pickClientIp` にもどし、組みなおし）: 2 回とも 2/4・終了 1（申込 6/6 通る、しめだしのところは `status=303 cookie=True`）→ 判定はまだ意味を持つ。まちがって PASS する形は見つからなかった（「잠시 로그인할 수 없습니다」と cookie なしの両方が要る） |
| R3 4 章の ② | **直った** | README-ko 4 章 7 段「②에서 잠기지 않고 들어가 버려도 … 공개를 멈추고」 |
| R4 docker.sock・cap_add・空の既定 | **直った** | 変異（worktree、`nas-compose.test.ts` 21 件）: 空の既定パスワード 1 fail・backup に docker.sock 1・app に `cap_add` 1・app に `pid: host` 1・backup に保存庫の外 `../../..` の bind 1・app に `network_mode: service:…` はファイルごと fail。のこり: app に `userns_mode: host` は 21/21 通る（S3） |
| L4 `.dockerignore` | **直った** | `**/secrets`・`**/backups`・`**/*.dump`。スクラッチのコピーに `deploy/nas/secrets/dummy-key.json`・`deploy/nas/backups/intake-dummy.dump`・`x/y/stray.dump`（ダミー）を置き、別の小さな Dockerfile の `COPY . /ctx` で見ると、3 つとも入らなかった。変異（`**/secrets` の行を消す）で 1 fail |
| 作り手の `rm`（scripts/__pycache__） | **ほかに消えたものはない** | `git status --short --ignored`: 未追跡は `REVIEW-nas.md`（このファイル、前の 2 節ものこっている）だけ、無視は `.next/`・`next-env.d.ts`・`node_modules`。`git ls-files -d` 0 件、HEAD の 119 ファイルがすべてある、`scripts/__pycache__` は無い |

### R1 のためし
- 数え方（vitest、worktree の変異 13 個、`tests/auth.test.ts` 22 件）:
  | 変異 | 結果 |
  |---|---|
  | 全体の判定を `false &&` / キーを「送り元＋ID」/ 失敗を記録しない | 3 / 3 / 3 fail |
  | 上限 21 / 19 | 2 / 3 fail |
  | 窓 30 分 | 2 fail |
  | 成功で記録を消さない | 1 fail |
  | `scope: "account"` を `"source"` に | 1 fail |
  | キーを入力の ID ではなく設定の ID（`creds.username`）に | 1 fail |
  | **窓 5 分** | **22 通る**（S2） |
  | **とけるまでの時間を「いちばん新しい失敗」から計算** | **22 通る**（S2、表示の分数だけがかわる） |
  | **しめだし中の試しも数える**（しめだしがのびつづける形） | **22 通る**（S2） |
  | **ID ごとの advisory lock をはずす** | **22 通る**（PGlite でも Postgres でも。S2） |
  - 1 個（`scope` の置きかえ）は、わたしのもどしのスクリプトが同じ文字列のある別の行をもどしてしまい、`git diff` が空にならなかった。`git diff` のパッチを `git apply -R` でもどして空を確かめ、その 2 個（`scope`・advisory lock）は 1 行ずつやりなおした（上の表はやりなおした結果）。
- 同時アクセス（スクラッチの HEAD のコピーに置いた使い捨てのテスト、Postgres 55435 の別の DB `racedb`）: ちがう /64 から 60 本同時にまちがえる → `login_account_failures` は **ちょうど 20**。advisory lock をはずした変異では 3 回とも **22・24・25** 本が通った。lock は効いているが、それを見るテストはリポジトリに無い（S2）。
- 15 分のとけ方（compose の app、HOPS=1、:3330、実の server action）: ちがう /64 から 20 回まちがえる（20 回とも「맞지 않습니다」・cookie なし）→ 初めての /64 の代表も、IPv4 の代表も「이 아이디로 여러 곳에서 … (모든 기기). 약 15분 뒤」・cookie なし。記録の時刻を 14 分 50 秒もどすと、まだ「약 1분 뒤」。さらに 15 秒もどす（15 分 05 秒）と入れて、cookie あり。成功のあと `login_account_failures` は 0 行（成功で消える）。
- README-ko 9 章のとき方: `docker exec cleancare-postgres psql -U intake -d intake -c "delete from login_account_failures"` → `DELETE 20`・終了 0 → すぐに代表が入れた（cookie あり）。
- 既存の DB へのマイグレーション（Postgres 55435 の DB `legacy`）: 611a234 のコピーの `createPgDb` で作り、`login_attempts`（しめだし中の行）と `submit_events` を 1 行ずつ入れる（`login_account_failures` はまだ無い）→ HEAD のコピーの `createPgDb` を 2 回（2 回めも通る）→ もとの 2 行はのこり、表ができ、20 回で `scope: "account"` のしめだし、README 9 章の `delete` で入れた。PGlite の古いフォルダは NAS では使わないのでためしていない。

## のこり（重いものから）

### S1（低〜中・うけいれた不便、公開前に決める）: だれでも代表を 15 分ずつしめだしつづけられる
- 代表の ID（`ADMIN_USERNAME`）を知っている（当てた）人は、15 分に 20 回まちがえるだけで、代表をどの機器からもログインできなくしつづけられる。とけたらすぐまた 20 回でしめだせる。README 9 章の `delete` でといても、すぐまたしめだされる。
- 被害はログインだけ: 入っているセッション（12 時間）はつかえつづける。申込の受けつけは止まらない。総当たりのほうは 15 分に 20 回（1 時間に 80 回）までに止まる。
- 手の打ちかた: ① `/admin/*` に Cloudflare Access（外の人はログイン画面にとどかないので、総当たりもしめだしもなくなる）② `ADMIN_USERNAME` を当てにくい名前にする（20 回の数えは入力された ID ごとなので、ちがう ID でまちがえても代表はしめだされない。テストもある）③ 前に入れたことのある送り元は全体のしめだしをとばす、などのコードの直し。いちばん安いのは ① と ②。

### S2（低・テストの穴）: 全体の上限の細かいところが、テストでまもられていない
- 窓を 5 分にしても（1 時間に 240 回まで通る）、しめだし中の試しも数えるようにしても（しめだしがのびつづけ、代表のしめだしがひどくなる）、advisory lock をはずしても（同時に送ると 20 をこえる）、`auth.test.ts` は 22/22 通る。
- 直しかた（案）: 「14 分 59 秒前の 20 回ではしめだし、15 分 01 秒前ならとける」のように窓のふちを見るテスト、しめだし中に時間をすすめながら試すテスト、Postgres のとき（`TEST_DATABASE_URL`）だけの同時 60 本のテスト。

### S3（低・テストの穴）: `userns_mode: host` を通す
- いまの compose には無い。R4 のテストの止めるもの（`cap_add`・`privileged`・`pid`・`ipc`・`devices`・`security_opt`）に `userns_mode` を足すとよい。

## のこりの前の指摘
- M5（Supabase の TLS）: 未確認のまま、README で止めてある（前と同じ）。
- L3・L6: NAS に入れる前には要らない（前の判断のまま）。

## 走らせたもの（この回、コマンドと終了コード）

| コマンド | 終了 | 結果 |
|---|---|---|
| `git status --short --branch --ignored` / `git ls-files -d` | 0 / 0 | 未追跡は REVIEW-nas.md だけ、消えたもの 0 |
| `pnpm install --frozen-lockfile --ignore-scripts` | 0 | |
| `npx vitest run`（PGlite） | 0 | 10 ファイル 175 件 |
| `docker run -d --name cleancare-review-pgtest -p 127.0.0.1:55435:5432 postgres:17-alpine` | 0 | |
| `TEST_DATABASE_URL=postgres://intake:***@127.0.0.1:55435/intake_test npx vitest run` | 0 | 10 ファイル 175 件。`xact_commit`=2979、`t_*` 0、ログにパスワード 0 件 |
| `npx tsc --noEmit` / `npx next build` | 0 / 0 | |
| `test.skip`・`.only`・`.todo` の検索 | — | 0 件 |
| 変異 21 個（worktree、`auth.test.ts` か `nas-compose.test.ts`）＋やりなおし 2 個 | 上の表 | どれももどしたあと `git diff` 空（1 個はパッチでもどした、上） |
| 611a234 のコピーで `LEGACY_URL=postgres://intake:***@127.0.0.1:55435/legacy npx vitest run tests/zz-legacy-seed.test.ts` | 0 | 1/1 |
| HEAD のコピーで `LEGACY_URL=… RACE_URL=…/racedb npx vitest run tests/zz-review2.test.ts` | 0 | 2/2（マイグレーション・同時 60 本で 20） |
| 同上、advisory lock をはずした変異 × 3 | 1, 1, 1 | 22・24・25 本 |
| 同上の変異で `TEST_DATABASE_URL=…***… npx vitest run tests/auth.test.ts` | 0 | 22/22（つかまらない、S2） |
| （スクラッチの HEAD のコピーで）`compose … build app` / `up -d app postgres backup fakeedge` | 0 / 0 | app healthy、`node -v` v22.23.5 |
| `BASE=http://127.0.0.1:3330 python3 -I scripts/e2e.py` | 0 | 26/26 |
| `down -v` → `up -d` → `e2e_spoof.py`（:3331）→ `e2e_ipv6.py`（:3330）× 6 | すべて 0 | 2/2 と 4/4 × 6 |
| 全体のしめだしの実のルート（スクラッチのスクリプト、20 回 → 代表 → README 9 章 → 14:50 → 15:05） | 0 | 上の「R1 のためし」 |
| 変異 `server.mjs`→`pickClientIp` で `up -d --build` → `e2e_ipv6.py` × 2 | 1, 1 | 2/4 |
| L4: 別の小さな Dockerfile で build の入力を見る（`--output type=local`） | 0 | ダミー 3 つとも入らない |
| `docker exec cleancare-backup sh /backup.sh once` | 0 | dump ができた |

片づけ（名前を指定して）: `compose … down -v` 0、`docker stop`/`rm -v cleancare-review-pgtest` 0、`docker rmi cleancare-intake-app:local` 0。のこりはコンテナ・ボリューム・網とも 0。prune は使っていない。スクラッチの env・パスワード・コピー・ダミーは `rm --` で、1 つのコマンドずつ消した。`tsc` がかえた `tsconfig.tsbuildinfo` は `git diff` のパッチを `git apply -R` でもどし、`git diff` は空（のこるのは未追跡の `REVIEW-nas.md` だけ）。

## 読まなかったもの・確かめられなかったもの
- `deploy/nas/.env.example`（今回の diff にもふくまれない）。本物の cloudflared・Cloudflare・Supabase。UGREEN の画面。手元の vitest・tsc・next build は Node 20 で、Node 22 はイメージの build と起動で確かめた。
