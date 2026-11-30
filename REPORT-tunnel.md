# REPORT-tunnel: カカオにつなぐための 外への 公開（Cloudflare Tunnel）の じゅんび

ブランチ `feat/tunnel-ready`（master 5eef09f から `--no-track`）。push・デプロイ・NAS への 書きこみは して いない。Cloudflare・カカオには 登録も ログインも 送信も して いない。cloudflared の イメージも 引いて いない（手元にも ない）。

さいしょに `secure-code-guardian` スキルを 名前で よんでから 始めた。

## もともと あった もの
master には もう「お客の 入口だけ 外へ」の しくみが あった（REPORT-public.md）: 社内の 入口 3330 と 公開の 入口 3331 を ポートで 分ける、通す 道の リスト、middleware の 2 回目の チェック、ingress の Path、カカオの 秘密ヘッダー・64KiB・4 秒・コールバック。今回は その 上に、たりない 所を 足した。

## 変えた こと

### 1. compose に cloudflared（ふだんは 動かない）
- `deploy/nas/docker-compose.yml` に `cloudflared` を 足した。`profiles: ["tunnel"]` なので、`docker compose up -d` だけでは 動かない（`--profile tunnel` か `.env` の `COMPOSE_PROFILES=tunnel` の ときだけ）。
- トークンは ファイルから: compose の `secrets:`（`file: ${TUNNEL_TOKEN_FILE:-./secrets-tunnel/cloudflared-token}`）を `/run/secrets/cloudflared_tunnel_token` に おき、`tunnel --no-autoupdate run --token-file …`。compose・env・ログに 値は 出ない（env の `TUNNEL_TOKEN` は 使わない）。
- ポートは 出さない。ネットワークは `edge` だけ（DB の ネットワークには いない）。`cap_drop: [ALL]`・`no-new-privileges`。
- app は `PUBLIC_BASE_URL` が ある ときだけ `PUBLIC_PORT=3331` に なる（`"${PUBLIC_BASE_URL:+3331}"`）。無ければ 今と 同じ（公開の 入口を 開かない）。
- 前の 重ね書き `compose.public.yml` は けした（2 とおりの やり方が ないように）。`compose.local-test.yml` は `PUBLIC_BASE_URL` に した。
- **ブリーフとの ちがい**: ブリーフは トークンを `_app/secrets/` に おく 想定だったが、その フォルダは app の コンテナにも 読みとり専用で 入る（`/run/intake-secrets`）。app が やぶられたら トークンも 読まれ、ほかの コネクタで この トンネルを 乗っとれる。だから 既定の 場所は `deploy/nas/secrets-tunnel/`（app には 入らない）に した。`TUNNEL_TOKEN_FILE` で どこにでも 変えられる。`.gitignore`・`.dockerignore` に `secrets-tunnel` を 足した。
- ためした こと: `docker compose config` で、プロファイル なし → サービスは app・postgres・backup だけ、`PUBLIC_PORT` は 空。`--profile tunnel` → cloudflared が 入り、`PUBLIC_PORT=3331`。自分で 作った 名前の 小さな プロジェクト（`cz-tunnel-probe`、`network_mode: none`）で、トークン ファイルが 無くても **プロファイル なしの `up` は ふつうに 通る**（プロファイル ありでは 警告だけ）ことを 見て、`down` で 消した。

### 2. 外から 届いて よい 道（見分け方と その 理由）
- 見分けの 主は **ポート**（前から）: cloudflared が つなぐのは app の 3331 だけ。3331 は お客の 道だけ（/・/apply と その 送信・/my・/api/kakao/skill・お客の 画面の 静的ファイル）。ほかは 404。管理画面（/admin と その API）は 404。社内の 10.10.10.3:3330 は 今までどおり。
- ヘッダー（`Cf-Connecting-Ip`）と Host は、**しぼる ほうにだけ** 使う: 社内の 入口に それらが 付いて いたら お客の 道だけに する。付いて いないからと いって ゆるめる ことは しない。
- 理由: `Cf-Connecting-Ip` も Host も、LAN の 中からなら だれでも 付けられる。「ヘッダーが 無ければ 社内」と すると、外の 人も ヘッダーを けずる だけで 社内 あつかいに なりうる。ポートなら、外からの 道（Cloudflare → cloudflared → 3331）では 変えられない。公開の 入口では Host が `PUBLIC_BASE_URL` の 名前と 同じで ある ことも 見る。
- 偽装の テスト（`tests/tunnel-ready.test.ts`、本物の ソケット）: 公開の 入口で、Host を `10.10.10.3:3330`・`localhost` に、`x-intake-entry: internal`・`x-intake-client`・`x-forwarded-for`・`x-forwarded-host`・`x-original-url` を つけても /admin・/admin/login・/admin/calendar・/admin/reply-draft は 404 で、Next まで とどかない。社内の 入口に `Cf-Connecting-Ip`（大文字の 形も）・`Cf-Ray`・公開の Host（`:443`・最後の 点 つきも）を つけると /admin/login は 404。middleware も public の /admin・/api/admin は 404。

### 3. 公開用の 設定の 形
- `PUBLIC_BASE_URL`: `https://<名前>` だけ（最後の / 1 つは よい）。http・大文字の HTTPS・ポート・パス・クエリ・#・ユーザー名・IP・`\` は 起動を とめる。メッセージに 値は 入れない（どの 値でも 同じ 文）。前の 名前 `PUBLIC_HOSTNAME` も 読む。両方 あって ちがえば とめる。お客の リンク・FAQ の 申し込み URL も これから 作る。
- Cookie の secure: **変えて いない**。管理画面の クッキーは 社内の http（10.10.10.3:3330）だけで 使い、外では 404 なので `ADMIN_COOKIE_SECURE=false` の まま。true に すると 社内で ログインできなく なる。お客の 画面は クッキーを 使わない。
- `TRUSTED_PROXY_HOPS`: 社内の 入口は 0 の まま。公開の 入口は `PUBLIC_PROXY_HOPS=1`（cloudflared 1 段。XFF の 右はし = Cloudflare が 付けた お客の IP）。
- 送信の 回数制限（`src/lib/rate-settings.ts`。書かなければ 今と 同じ。おかしな 値は 起動を とめる）:
  - フォーム: `SUBMIT_LIMIT_MAX`・`SUBMIT_LIMIT_WINDOW_MINUTES`（既定は intake-options.json の 10 分 5 回）
  - スキル: `KAKAO_RATE_PER_USER_PER_MINUTE`（6）・`KAKAO_RATE_TOTAL_PER_MINUTE`（60、新しい）・`KAKAO_AUTH_FAIL_PER_10_MINUTES`（10、新しい）

### 4. カカオの スキルの 口
- 入力の 大きさ: 64KiB（前から）に くわえ、発話が 1000 字を こえたら AI を よばず 決まった 返事（상담 연결）。
- 時間切れ: 体を 読む 時間を 10 秒 → **3 秒**（カカオは 5 秒）。AI を 待つ 時間は、**要求が 来た 時から** はかって 4 秒の のこりだけ（読むのに 時間を つかったら すぐ 決まった 返事か コールバック）。
- AI が おそい とき: コールバック URL が あれば「답변을 준비하고 있어요」→ あとで 送る、無ければ 決まった 返事（前から）。
- カカオ以外からの よびだし:
  - 秘密ヘッダー `x-cleancare-skill-secret`（前から。時間が 一定の 比べ方）。
  - **新しい**: 同じ 所（`x-intake-client` = server.mjs が きめた IP）から 秘密を 10 分に 10 回 まちがえたら、正しい 秘密でも 429（比べもしない）。まちがいは ログに 1 行（値・IP は 出さない）。
  - **新しい**: `KAKAO_BOT_ID`（えらべる）。書けば、体の `bot.id` が 同じ ときだけ 答える（ちがえば 403、AI は よばない）。秘密が もれても ほかの ボットからは よべない。
  - **新しい**: 全体で 1 分 60 回。ユーザーキーを かえながら 送っても AI を しめつけられない。
  - できない こと: カカオは 要求に 署名を 付けず、送り元の IP の 公式な 一覧も ない（と 理解して いる。今回 外は 見て いない）。だから IP の 許可リストは 入れて いない。代わりが 上の 3 つ。

### 5. テスト
- 新しい `tests/tunnel-ready.test.ts`（37）: PUBLIC_BASE_URL の 形・前の 名前との 関係・入口の 設定・リンク / ヘッダー偽装（上の 2.）/ カカオ（ボット ID・字数・全体の 回数・のこり時間・3 秒）/ ルートの 429 ロック / 回数制限の 設定。
- `tests/nas-compose.test.ts`: compose.public.yml の 所を 書きかえ。プロファイル なしでは cloudflared が 無い・ある ときは `profiles: ["tunnel"]`・トークンは `--token-file` と secrets で env は 空・既定の 場所は `secrets-tunnel/`（app は secrets を 受けとらない）・cap_drop・PUBLIC_BASE_URL が 無ければ PUBLIC_PORT は 空・3331 は どこにも 開かない・TUNNEL.md の 中身（オーナーは 2 つだけ、`nas-chatbot-cloudflared-existing` には さわらない）。
- `tests/kakao-faq-only.test.ts`: 設定の キーに `botId` が 増えたので 1 行 直した（`replyMode` が 無い ことは そのまま 見て いる）。

### 6. TUNNEL.md（韓国語）
コーディネーターからの 追加の 連絡（Cloudflare は もう 使える。トンネル `cleancare` と DNS は コーディネーターが あとで 作る。`nas-chatbot-cloudflared-existing` には さわらない）に あわせて、**オーナーの 手順は「トークンの ファイルを NAS に 置く」と「OpenBuilder の 設定」の 2 つだけ** に した。トンネル・Path・Docker の 版・`.env`・起動・確かめは「작업자가 할 일」に 分けた。README-ko 4 章は TUNNEL.md を さすだけに した。

## テストの 結果
- vitest 全部: **28 ファイル・1061 件 すべて 通った**（76 秒）。1 回目は tsc と 同時に 走らせて、PGlite の テスト 7 件が 52 秒で 時間切れに なった。ひとりで 走らせ なおして 全部 通った。
- tsc: エラー なし（exit 0）。
- next build: 成功（exit 0、Middleware 34.7 kB）。
- 変異の ためし（コミットしてから こわし、逆の 編集で もどす）: 12 中 10 を 殺した（429 ロック・ボット ID・字数・全体の 回数・のこり時間・社内の 入口の Cloudflare しぼり・profiles・`${PUBLIC_BASE_URL:+3331}`・`--token-file`・ロックの env）。のこった 2 つは https の チェック 2 か所（形の 正規表現と `u.protocol`）で、おたがいに 守りあう ため。2 つ 同時に こわすと 殺せた。最後の `git diff` は ソースは 空（`tsconfig.tsbuildinfo` だけ。コミット して いない）。

## 守れなかった こと（正直に）
- リポジトリ 全体を grep した とき、`deploy/nas/.env.example` の 2 行（`CLOUDFLARE_TUNNEL_TOKEN=`・`PUBLIC_HOSTNAME=`、どちらも 値は 空）が 出力に 出て しまった。わざとでは ない。その あとの 検索は すべて `.env*` を はずした。
- `.env.example` は 読まずに、`>>` で 新しい 名前（`PUBLIC_BASE_URL=` など、値は 空）を 足した。テストが「compose の 名前が 全部 ある」を 見るため。古い `CLOUDFLARE_TUNNEL_TOKEN=` の 行が のこって いるはず（読めないので 消して いない。使われない だけ）。

## のこり
- `--token-file` は cloudflared 2025.4 から ある と 理解して いるが、イメージを 引いて いないので 動かして たしかめて いない。最初の 起動で `docker logs cleancare-cloudflared` を 見る。
- トークンの ファイルは cloudflared の ユーザー（65532 と 理解）が 読める 必要が ある（compose の file secret は bind なので uid・mode が 効かない）。TUNNEL.md で `chown 65532:65532`・`chmod 400` に した。ちがえば 読めずに 再起動が つづく。
- Docker での e2e（fakeedge）は まわして いない。
- `.env.example` の 古い 行の かたづけ（読める 人が）。
- 社内の 入口に Cloudflare の ヘッダーで 来た 要求は お客の 道だけに なる。ほかの 社内の 道具が 同じ ヘッダーを 付けて 3330 を よぶと 管理画面が 404 に なる（わざと）。
- 別の レビュー（verifier）は して いない（「サブエージェントを 使わない」と いう 指示の ため）。

## commit の 数（さいしょ）
`git rev-list --count master..feat/tunnel-ready` → この REPORT の コミットを 入れて 2。

---

# 追記: 検収 REVIEW-tunnel の Medium 2 つと Low 4 つ

同じ ブランチ・同じ worktree で つづけた（718e086 と この REPORT の commit）。`.env` 系は 読んで いない（git grep も して いない）。

| | なにを | どう 直したか |
|---|---|---|
| M1 | ひみつ まちがいの ロックが、正しい ひみつより 先に 見られて、カカオ共通の 出口 IP ごと 止められる | `route.ts`: **ひみつを 先に 比べる**（時間が 一定の 比べ方なので 安い）。正しければ ロックは 見ない。まちがいの ときだけ 数え、10 分に 10 回を こえたら 401 の かわりに 429（ログも 出さない）。ほかの ボットが カカオ経由で まちがった ひみつを 送りつづけても、ほんものの オープンビルダーの 呼び出しは 通る |
| M2 | PUBLIC_BASE_URL が 空で トンネルが 立ち、Service を 3330 に した とき /admin が 出る | 2 枚。(1) `entry-server.mjs`: 公開の 設定が 無くても、`Cf-Connecting-Ip`・`Cf-Ray` の ある 要求は しぼる 側に まわす。設定が 無いので **すべて 404**（安全な 側）。(2) compose: cloudflared の `--token-file` の 名前を `/run/secrets/${PUBLIC_BASE_URL:+cloudflared_tunnel_token}` に した。空なら `/run/secrets/`（フォルダ）に なり、トークンが 読めず つながらない（起動の ときに ことわる 形）。`${PUBLIC_BASE_URL:?}` は、profile が 切れて いても compose 全体を 止める ことを 小さな 試し（cz-probe2、config だけ）で 見たので 使わなかった |
| L1 | お客の IP が XFF の 右はし だけ | 公開の 入口では **`Cf-Connecting-Ip` を 先に**（IP の 形の ときだけ。IPv6 は /64）。無ければ XFF。どちらも 無ければ ソケット（全員 1 つ）に なるので、1 回だけ 警告を 出す（拒むと サイトが 全部 止まるので、それは しなかった）。社内の 入口では `Cf-Connecting-Ip` を 見ない |
| L2 | edge が internal で なく、設定が ダッシュボード | **コードでは 直せない 所が ある**: cloudflared は Cloudflare へ 出る ために internal で ない ネットワークが 要る。ダッシュボードで 作る トンネルは 手元の ingress を 読まない（と 理解して いる）。LAN への 行き先を しぼるには NAS の ファイアウォールが 要り、それは NAS の 設定変更なので して いない。かわりに TUNNEL.md に「터널의 설정을 지키는 사람」の 節を 足した: Public hostname は 1 つ・Service は `cleancare-app:3331` だけ・Private network を 足さない・2 段階認証・入れる 人を へらす。M2 の 直しで、3330 に つないでも /admin は 出ない |
| L3 | `.env.example` に 古い `CLOUDFLARE_TUNNEL_TOKEN=` | **消して いない**。`.env` 系は 読まない 決まりで、`sed -i` でも 中を 読む ことに なるため。かわりに TUNNEL.md に「その 行が 見えても 비워 둡니다（トークンは ファイルだけ）」を 1 行 足し、テストで「TUNNEL.md で この 名前が 出るのは その 1 行だけ」と 見る。消すのは 読める 人に たのみたい |
| L4 | `--token-file`・65532 が 未確認、digest なし | TUNNEL.md の 起動の 手順の すぐ あとに `docker logs cleancare-cloudflared 2>&1 \| grep -c "Registered tunnel connection"` が 1 以上かを 見る、0 なら 持ち主・権限・PUBLIC_BASE_URL を 見る、を 足した。**digest では とめて いない**: digest を 知るには レジストリに つなぐか イメージを 引く 必要が あり、外への 送信に なるため。最初に 引いた 人が `docker image inspect` で 見て 書きこむのが よい |

## テスト（追記ぶん）
- `tests/tunnel-ready.test.ts`（37 → 43）: M1（まちがい 3 回の あとも 正しい ひみつは 200、まちがいは 429、ほかの IP は 401）、M2（publicCfg なしで `cf-connecting-ip`・`cf-ray`・大文字の 形 → /admin・/admin/login・/apply・/api/kakao/skill すべて 404 で Next に 届かない、ヘッダー なしの 社内は 今どおり）、L1（`Cf-Connecting-Ip` が 先・偽の XFF より 強い・IPv6 /64・IP で ない 値は 使わず XFF・無ければ ソケットで 警告 1 回まで・社内では 使わない）。
- `tests/nas-compose.test.ts`: PUBLIC_BASE_URL が 空で profile あり → `--token-file /run/secrets/`、profile なしの compose は 止まらない。TUNNEL.md の 古い 名前は「비워 둡니다」の 1 行だけ。
- vitest 全部: **28 ファイル・1067 件 すべて 通った**
- tsc: exit 0
- next build: exit 0（Middleware 34.7 kB）
- 変異（commit 718e086 の あとで こわし、逆の 編集で もどす）: **7 中 7 を 殺した**（ロックを 先に 見る形に もどす・ロックを 消す・M2 の しぼりを もとに もどす・Cf-Connecting-Ip を 使わない・IP の 形を 見ない・社内でも Cf-Connecting-Ip を 使う・compose の 名前を 固定に もどす）。最後の `git status` は `tsconfig.tsbuildinfo` だけ（commit して いない）。`REVIEW-tunnel.md` は 検収の 人の ファイルなので commit して いない。

## のこり（追記ぶん）
- L3 の 行の 削除（`.env.example` を 読める 人）。
- L2 の LAN への 行き先の しぼり（NAS の ファイアウォール）。
- L4 の digest と、ほんものの cloudflared での 起動の 確認。
- 「カカオの 出口 IP は ボット共通」は 検収の 人も わたしも 外を 見て いないので 未確認。直しは その 前提が どちらでも 正しく 動く。

## commit の 数（追記 1）
`git rev-list --count master..feat/tunnel-ready` → この REPORT の コミットを 入れて 4。

---

# 追記 2: 再検収の L5（公開の ときの カカオの ひみつは 32 字 以上）

f43f447。L2・L3・L4 は 指示どおり 今の まま。

## なにを どう 変えたか
- `src/lib/ai/kakao.ts`: `kakaoConfigFromEnv` に `secretTooShort` を 足した。**スキルが 有効**で、**公開して いる**（`PUBLIC_BASE_URL` か 前の 名前 `PUBLIC_HOSTNAME` に 何か 書いて ある）のに、`KAKAO_SKILL_SECRET` が 32 字（`PUBLIC_SECRET_MIN_CHARS`）より 短い ときに true。空も 短い に 入る。`handleKakaoSkill` は その とき 503。
- `app/api/kakao/skill/route.ts`: 有効の チェックの すぐ あとで `secretTooShort` なら **ひみつを 比べずに 503**（体は 読まずに 捨てる、`cache-control: no-store`）。有効で ない ときは 今までどおり 404。
- `src/lib/ai/runtime.ts` の `validateAiEnv`（起動の とき 1 回）: `secretTooShort` なら 1 行だけ 警告: `kakao skill: KAKAO_SKILL_SECRET is shorter than 32 characters while PUBLIC_BASE_URL is set; /api/kakao/skill answers 503 until it is replaced`。名前 だけで、値・長さは 出さない。**起動は 止めない**（申し込みと 管理画面は 動かす。カカオの 口 だけ 止める）。
- 公開して いない とき（社内 だけ）は 今までどおり 16 字 以上で 動く。
- README-ko 11 章 1 段・TUNNEL.md に「공개했을 때는 32자 이상、짧으면 503」を 書いた。README-ko の 作り方（`randomBytes(24)` の base64url）は ちょうど 32 字。

## テスト
- `tests/tunnel-ready.test.ts`（43 → 47）: 公開 + 31 字・空・前の 名前 → true、32 字 → false、社内 だけ・無効 → false / 起動の ログに 名前・32・503 が あり、値は 無い、32 字や 社内 だけでは 出ない、起動は 止まらない / route: 31 字の ひみつを 正しく 送っても、まちがって 送っても 503（体は 空）、空の ひみつも 503、32 字は 200、無効は 404 / `handleKakaoSkill` も 503 で AI を よばない。
- `tests/kakao-faq-only.test.ts`: 設定の キーに `secretTooShort` を 足した（`replyMode` が 無い ことは そのまま 見る）。
- vitest 全部: **28 ファイル・1071 件 すべて 通った**
- tsc: exit 0
- next build: exit 0（Middleware 34.7 kB）
- 変異（f43f447 の あと、こわして もどす）: **7 中 7 を 殺した**（32 → 31、有効の チェックを とる、PUBLIC_BASE_URL を 見ない、PUBLIC_HOSTNAME を 見ない、handleKakaoSkill の 503 を とる、route の 503 を とる、起動の ログを とる）。最後の `git status` は `tsconfig.tsbuildinfo` だけ。

## のこり
- 32 字は 長さ だけ。文字の 種類（`aaaa…` など）は 見て いない（決まった 形を 人が えらぶと 弱い まま。README-ko の 命令で 作れば だいじょうぶ）。
- L2・L3・L4 は 前の 節の とおり。

## commit の 数
`git rev-list --count master..feat/tunnel-ready` → この REPORT の コミットを 入れて 6。
