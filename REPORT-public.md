# REPORT-public: お客の入口だけ外へ（Cloudflare Tunnel）、管理画面は社内のまま

ブランチ `feat/public-entry`（master d9ac760 から）。push・デプロイ・NAS への書きこみはしていない。Cloudflare には登録もログインもしていない。cloudflared のイメージも引いていない。

## 形（案からの変更と理由）

案は「1 つのポートで、ホスト名で分ける」だったが、**ポートを 2 つに分けた**。

| 入口 | ポート | だれが届く | 通す道 | 送り元 IP の見かた |
|---|---|---|---|---|
| 社内 | `10.10.10.3:3330`（今のまま） | 社内 LAN | 全部（/admin も） | `TRUSTED_PROXY_HOPS=0`: XFF を信じない、ソケットのアドレス |
| 公開 | `3331`（ホストに開かない。Docker の edge ネットワークの中だけ） | cloudflared だけ | `PUBLIC_HOSTNAME` で来た / · /apply · /my · /api/kakao/skill · /_next/static/… だけ。ほかは 404 | `PUBLIC_PROXY_HOPS=1`: XFF の右端（Cloudflare が付けたもの） |

理由: 1 つのポートだと、hops を 1 にすれば社内から XFF を偽って上限や送り元ごとの決まりをぬけられ、0 にすれば Tunnel のお客がみな cloudflared の 1 つの IP にまとまる（1 人の失敗でみんなロック）。入口ごとに hops を持てば、ずれない。ホスト名は公開入口で必ずたしかめる。

### 止める所（3 重）
1. **Tunnel の ingress**: 手順どおり、ホスト名 1 つ + パスの正規表現 → `http://cleancare-app:3331`、最後は `http_status:404`（`deploy/nas/cloudflared/ingress.yml`。ダッシュボードで作る Tunnel なので、この文を代表がダッシュボードに入れる）。
2. **server.mjs の公開入口**（`src/lib/entry-server.mjs` + `src/lib/public-entry.mjs`）: Next にわたす前に 404。
3. **middleware.ts**: server.mjs が付ける `x-intake-entry: public`（お客が送った同じ名前のヘッダーは毎回消す）を見て、もう一度道をたしかめて 404。

### サーバーアクションの穴（見つけたので止めた）
Next のサーバーアクションは、ID が合えばどのパスにでも POST でよべる。ビルドの `server-reference-manifest.json` を見ると、**管理のログイン（login）などの ID を `/apply` に送ればよべてしまう**。そこで公開入口では:
- `/apply`・`/my` の POST は `Next-Action` ヘッダーが必要で、その ID は「使う画面がお客の画面（app/apply/page・app/my/page）だけ」のもの（起動時に manifest から作る。今は 5 つ: submitApplication・loadMine・updateMine・cancelMine・withdrawCancelMine）。
- ヘッダーなしの POST（本文の `$ACTION_ID_…` でよぶ道）は 404。

### そのほか
- 社内入口に、公開ホスト名や Cloudflare のヘッダー（`cf-connecting-ip`・`cf-ray`）で来た要求は、お客の道だけにしぼる（Tunnel のつなぎ先をまちがえて 3330 にしても /admin は 404）。
- 管理画面のクッキー: `ADMIN_COOKIE_SECURE=false` のまま（管理画面は社内 http だけで使い、外では 404）。お客の画面はクッキーを使わない。
- 管理画面の「お客のリンクを作り直す」: 今まで画面のアドレス（`http://10.10.10.3:3330/my#…`）でリンクを作っていて、公開してもお客は開けなかった。`PUBLIC_HOSTNAME` があれば `https://<PUBLIC_HOSTNAME>/my#…` にした。
- `APP_BASE_URL` は社内のまま（カレンダーに書く管理画面へのリンク用）。
- `instrumentation.ts`: middleware を足すと edge 用にも束ねられて pg が入りビルドが落ちたので、Next の文書どおりの `if (NEXT_RUNTIME === "nodejs")` の形にした。

## 変えたファイル
- `server.mjs`、新しい `src/lib/entry-server.mjs`・`src/lib/public-entry.mjs`（と `.d.mts`）、新しい `middleware.ts`、`instrumentation.ts`
- `app/components/SecretLink.tsx`・`app/admin/[id]/ReissueLink.tsx`・`app/admin/[id]/page.tsx`
- `deploy/nas/compose.public.yml`（社内ポートを閉じない、hops 0・secure false はそのまま、`PUBLIC_PORT=3331`・`PUBLIC_PROXY_HOPS=1`・`PUBLIC_HOSTNAME` 必須）、`docker-compose.yml`（説明だけ）、`compose.local-test.yml`（fakeedge → app:3331）、`.env.example`（`PUBLIC_HOSTNAME=` を 1 行足した。中は読んでいない）、新しい `deploy/nas/cloudflared/ingress.yml`
- `deploy/nas/README-ko.md` 4 章（代表がやる所だけ 9 手）・クッキーの説明・11 章のスキル URL

## テスト（先に書いて red を見てから実装）
- `tests/public-entry.test.ts`（16）: 公開ホスト名の形 / お客の道・閉じる道（`/admin`・`/admin/*`・`/%61dmin`・`..` など）/ publicGate（ホスト名ちがい・メソッド・アクション）/ manifest からお客のアクションだけ / middleware が public の /admin を 404、社内はそのまま / customerLinkOrigin
- `tests/entry-server.test.ts`（35）: 本物のソケットで 2 つの入口を立てる（Next の handle だけ偽物）
  - 公開: `/admin`・`/admin/`・`/admin/login`・ログインのアクション（/admin/login・/apply・/my に付けて）・`/admin/calendar` など → 404 で Next に届かない
  - 公開: `/`・`/apply`・`/my`・お客のアクション・`/api/kakao/skill`・静的ファイル → 200
  - 公開: お客の IP = XFF の右端、偽の `x-intake-client`・`x-intake-entry` は上書き
  - 社内: 今までどおり全部通る、**XFF を偽ってもソケットの IP**、偽の entry ヘッダーは上書き、Cloudflare っぽい要求は /admin 404
  - 環境変数: PUBLIC_PORT なしは今と同じ、PUBLIC_HOSTNAME 必須、ポート重複・おかしな値で止まる
- `tests/nas-compose.test.ts`（35、うち書きかえ・足し 6）: 公開の重ねでも `10.10.10.3:3330` が残る・hops 0・secure false、3331 はホストに開かない、PUBLIC_HOSTNAME なしで compose が止まる、試験用の重ね、README 4 章の中身、ingress の規則（2 つ・最後 404・3330 へつながない）と**正規表現が app の isPublicPath と同じ答え**

### 確かめた結果
- vitest 全件: 26 ファイル・949 件 すべて通った（56 秒）
- tsc: エラーなし（exit 0）
- next build: 成功（exit 0）（Middleware 34.5 kB）
- 本物の server.mjs（127.0.0.1:3481/3482、ダミーの管理者、PGlite）: 公開 `/apply`・`/my` 200、`/` 307→/apply、静的 JS 200、`/admin`・`/admin/`・`/admin/login`・`/admin/calendar`・`/admin/reply-draft`・`/api/other`・`/_next/image` 404、ちがうホスト名 404、ログインのアクションを `/apply` に送る 404、ヘッダーなし POST 404、お客のアクション → Next まで届く、`/api/kakao/skill` → アプリまで届く（秘密なしで 401）。社内 `/apply`・`/my`・`/admin/login` 200、`/admin` 307→ログイン、社内に公開ホスト名・`cf-connecting-ip` で `/admin/login` → 404。
- 本物のブラウザ（Chrome headless、公開入口だけ）: 申し込み → 成功、出たリンクは公開アドレス、そのリンクで `/my` が読める。4xx/5xx なし。
- 変異のためし（コミットしてからこわし、元の文を書きもどす）: 9 中 8 を殺した（XFF を社内で信じる・ホスト名を見ない・アクション一覧を見ない・/admin を通す・ヘッダーなし POST を通す・Cloudflare っぽい社内要求を通す・管理の画面も使うアクションをお客の扱い・middleware を素通し）。生きのこり 1 つは「受けた `x-intake-entry` を消さない」だが、そのあと必ず上書きするので同じ意味（等価）。
  - 途中で私の変異スクリプトの戻しがまちがい（別の `return true;` を戻した）、さらに古い走りと重なった。逆の編集で手で直し、`git diff` が空なのを確かめてから、だれも走っていない状態でやりなおした。上の数はやりなおしの数。

## 残り
- `cloudflared/ingress.yml` は**ダッシュボードに入れる文の元**。ダッシュボードで作った Tunnel（トークンで走る）は手元の ingress を読まないので、2 重目はダッシュボードの Path に正規表現を入れてはじめて効く。cloudflared で `ingress validate` はしていない（イメージを引かない約束）。Go の正規表現（RE2）と JS で同じ答えになる形（文字クラス・`|`・`?`・`*` だけ）にした。
- ダッシュボードの画面の名前（Public hostname / Published application routes など）は Cloudflare 側で変わることがある。見ていない。
- `scripts/e2e_spoof.py`・`e2e_ipv6.py` は社内入口（hops 0）向けで今も合うはずだが、Docker での e2e はまわしていない。fakeedge 経由で /admin をためす e2e は今は 404 になる（それが正しい）。
- お客の画面で JS を切った（ヘッダーなしの）申し込みは公開入口では通らない。今の画面は JS 前提。
- 新しいアクションをお客の画面に足すと、起動時に manifest から自動で入る。お客の画面と管理画面の両方で使うアクションは公開入口では通らない（わざと）。

## 代表にたのむこと（README-ko.md 4 章）
1. Cloudflare のアカウント（無料）とドメイン。ネームサーバーを Cloudflare に。
2. 公開の名前を決める（例 `apply.example.jp`）。
3. Tunnel を作り、トークンをコピー。
4. Public hostname を 1 つ: Path に README の 1 行、Service は `HTTP` · `cleancare-app:3331`。
5. NAS の `.env` に `CLOUDFLARE_TUNNEL_TOKEN` と `PUBLIC_HOSTNAME`。
6. `docker compose -f docker-compose.yml -f compose.public.yml up -d`
7. 外から `/apply` が開き `/admin` が 404、社内から `/admin` に入れることを確かめる。
8. カカオのスキル URL は `https://<PUBLIC_HOSTNAME>/api/kakao/skill`。
