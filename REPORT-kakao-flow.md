# REPORT: カカオ と フォーム を つなぐ 流れ（feat/kakao-flow, 案 A の S1〜S4）

- ブランチ: `feat/kakao-flow`（`feat/term-capup` cb714c7 から `--no-track`。作業 は 別 の worktree `move-in-intake-kflow` で した。`feat/term-capup` の 作業場所 には さわっていない）。push なし。NAS・トンネル・3090 には さわっていない
- 設計: `DESIGN-kakao-flow.md`。案 B（Event API）・알림톡 は 作っていない
- 使った スキル（Skill で よみこみ）: fullstack-guardian・secure-code-guardian・frontend-design・test-master。api-designer は 読みこんで いない（外 から 呼ばれる 形 は 設計 §5 で もう 決まって いて、それ に したがった）。web-design-guidelines は 外 の URL を 読む ので 使って いない。supabase 系 は Supabase で ない ので 使って いない

## 1. できた こと

### 流れ（S1）
카톡 상담 → 신청 → 견적 발행 → 견적 동의（웹・카톡）→ 배송일 확정（최종 승인・カレンダー）→ 입금 대기 → 입금 확인 → 납품 완료 → 거래 완료

- DB（SCHEMA v8）: `applications` に `ref_no`（`CC`＋6 字、まぎらわしい 字 なし）、`payment_status`（none/awaiting/confirmed/refund_pending/refunded）、請求額・しめきり・入金額・入金日・メモ、`delivered_at`・`completed_at`・`cancel_fee_amount`・`refund_amount`・`refunded_at`・`access_epoch`。status に `completed`。表 `kakao_links`・`kakao_link_codes`。前 の 申込 には 起動 の とき 番号 を つける（`backfillRefNos`）
- 段 は 列 から 関数 で 出す（`src/lib/flow.ts` の `flowStage`）
- 承認（同意 の あと だけ）で 請求額 = 見積り 合計、しめきり = 配送日 の 3 日 前（`PAYMENT_DUE_DAYS_BEFORE`。すぎて いたら 今日）。見積り なし の 前 の 流れ は いま と 同じ（入金 の 段 に 入らない）
- **入金確認 の 前 は 납품 완료 を 押せない**（サーバ で ことわる。画面 にも ボタン が 出ない）。거래 완료 は 납품 の あと、代表 が 押す
- 入金確認: 金額 が ちがえば メモ 必須（差額 を 記録）、2 回 押しても 1 回、version の ぶつかり、未来 の 日付 は ことわる。管理画面 だけ（シート から は 変えない）
- 入金 の あと: /my で 内容 を 変えられない（카톡 상담 へ）。取り消し 요청 は できる。取り消し 承認 で 代表 が 手数料 を 毎回 入れる（0 も 可）→ 返金 대기（入金 − 手数料）→ 「환불 완료」。납품 の あと は 取り消し・거절 不可
- 入金 前 に お客 が 内容 を 変えた とき: 입금 대기 を とりけし、見積り やり直し → 再 承認 で 新しい 合計
- カレンダー: 題 に `[미입금]`（入金確認 で とれる）、説明 に「입금: 대기（기한・금액）／확인」。名前・口座 は 入れない。거래 완료 では 消さない
- シート: 右 に 8 列 足した（신청 번호・진행 단계・입금 상태・입금 기한・청구액・입금액·일・납품 완료일・카카오 연결。どれ も 読む だけ）。「상태 ✎」の 字 は 前 の まま（승인됨 など）＋ `거래 완료`。シート から 変えられる の は 前 と 同じ 3 つ だけ
- 保存 期間: 거래 완료 は 完了 した 日 から。입금 대기・환불 대기 は 消さない
- 振込先: 管理 の「입금 계좌」（`/admin/settings`）。はじめ は 空 → 文 は「계좌는 별도 안내」。お客 には 입금 대기 の 自分 の 申込 だけ に 見える

### 복사 の 文（S2）
- 詳細 画面 に「카톡 안내 문구」。段 ごと に 文（견적 발행／다시 발행・동의 확인・배송일 확정·입금 안내・입금 기한 안내・입금 확인・납품 완료・거래 완료・취소 처리 완료・환불 완료・접수 불가）
- 頭 は `[클린케어] 신청 CC… (김○○ 님)`（名前 は 1 字 だけ）。入金 案内 には 金額・しめきり・口座・振込名義「번호 + 성함」・「이체 수수료는 고객님 부담」
- リンク 入り: `/my#v=…`（**보기 링크**。番号・期限・世代 に HMAC の 署名、7 日、**見る こと と 見積り 同意 だけ**、取り消し・変更 は できない）。もと の 長い 鍵（`#t=`）や 6 けた は 入れない。同じ 日 に 開き直して も 同じ リンク（複写 の あと に 再読み込み しても こわれない）。「링크 다시 만들기」で 全部 無効
- 「복사」は 1 タップ。社内 の http でも 動く よう に、まず えらんだ 文 を `execCommand("copy")`、だめ なら Clipboard API、それも だめ なら 文 を えらんだ まま「길게 눌러 복사」と 出す
- 見積り を 送った とき の 文 を「카톡 안내 문구 を 복사…」に かえた

### カカオ の むすび と「내 신청」（S3）・カカオ で 동의（S4）
- 新しい 入口 `POST /api/kakao/account?op=apply|my|estimate|agree|link`（AI は 呼ばない。DB だけ）。門 は `/api/kakao/skill` と 同じ（合言葉 ヘッダ・bot.id・64KiB・3 秒・まちがい の 回数）。`KAKAO_LINK_KEY`（32 字 以上）が なければ 503
- むすぶ 道 は 2 つ だけ: (1)「신청하기」が 出す 1 回きり の 申込 リンク `/apply#k=…`（30 分）、(2) /my（本当 の 鍵 で 開いた 人）の「연결 코드 받기」の 6 けた（10 分・1 回）を チャット の「신청 연결」で 打つ。番号・名前・電話 では むすばない
- カカオ の ユーザー キー は 保存 しない（HMAC-SHA256 だけ）。ログ に キー・コード・HMAC を 出さない（テスト で 確認）
- 6 けた の 総当たり: 1 人 10 分 5 回、全体 10 分 50 回 で 止める（止まって いる 間 は 正しい コード も 受けない）
- 동의: 見積り カード ＋ 바로연결 `[동의합니다]`（extra に 番号・版）。**extra は 信じない**: その 人 に むすばれた 申込 か・今 の 版 か・stale でない か を DB で 見る。ほか の 人 の 番号・古い 版・ボタン なし の 文字 は ことわる（文字 の とき は 見積り と ボタン を もう 一度）。2 回 押して も 記録 は 1 回
- **AI の 答え（3090）は 変えて いない**。폴백 の `/api/kakao/skill` の 答え の 下 に、むすびが ある 人 だけ「내 신청 CC… · 단계」の カード（보기 링크 2 時間）と `[내 신청]` を つける（読む だけ、800ms で あきらめる）
- /my: 申込 番号・입금 の カード・「카카오톡 연결」（コード／연결 해제）。`#v=` で 開いた とき は 見る・同意 だけ、申込書 の 値（住所 など）は 送らない
- 公開 の 道 に `/api/kakao/account` を 足した（`public-entry.mjs`・`cloudflared/ingress.yml`・TUNNEL.md の 行）

### 管理画面 を スマホ で（375px）
- 一覧・詳細・見積り・入金確認・設定・복사 を 375px で 横 に はみださない（e2e で `scrollWidth` を 見る）。ボタン は 44〜56px
- せまい 画面 では 押す もの（복사・입금·납품・승인）を 申込 の 中身 より 上 に
- 一覧: 番号 で さがす（小文字 も 可）、「입금 기한 지남」を 上 に 赤 で（自動 で 取り消さない）

### Cloudflare Access の 二重 の 守り
- `CF_ACCESS_TEAM_DOMAIN`・`CF_ACCESS_AUD` が ある とき だけ。**社内 の 入口 3330** で「外」から の 呼び出し は `Cf-Access-Jwt-Assertion` を Cloudflare の certs（`https://<team>/cdn-cgi/access/certs`、1 時間 おく、知らない kid は 1 分 に 1 回 まで 取り直し、取れなければ ことわる）で 確かめる。見る もの: RS256 だけ（none・HS256 は ことわる）、kid、署名、aud、iss（`https://<team>`）、exp・nbf・iat（60 秒 の ゆとり）
- 「外」の 見分け（なりすまし できない 形）: **ソケット の 相手 の 住所 が `ADMIN_LAN_CIDRS`（既定 `10.10.10.0/24`、と この 機械 127.0.0.0/8・::1）に ない**、**または Cloudflare の 見出し（Cf-Ray・Cf-Connecting-Ip・Cf-Access-Jwt-Assertion）が ある**。X-Forwarded-For は 見ない。cloudflared が 同じ 機械 や LAN の 住所 から つないで も、Cloudflare の 見出し で 外 と 数える。LAN の 人 が 見出し を わざと つけて も JWT が 要る よう に なる だけ
- 答え: JWT が 正しい → 管理画面 まで（回数 制限 の 単位 は Cf-Connecting-Ip）。**Cloudflare を 通った もの で JWT なし・ちがう → 今 と 同じ 404**（コーディネーター の 指示 12/01）。LAN の 外 から の 直接（Cloudflare の 見出し なし）で JWT なし → 403。JWT なし でも 公開 の 名前＋お客 の 道 は 今 の まま
- 値 が ない とき は 今 と まったく 同じ（Cloudflare の 見出し つき は 404、LAN 直 は そのまま）。片方 だけ・形 が ちがう 値 は 起動 を 止める（値 は メッセージ に 出さない）
- 拒否 の ログ は 理由 の 種類 だけ、1 分 に 1 行

## 2. オーナー の 設定 の 手順

### 反映 の とき に 入れる env の 名前（NAS の `.env`。値 は ここ に 書かない）
| 名前 | 中身 |
|---|---|
| `CF_ACCESS_TEAM_DOMAIN` | `package-lab.cloudflareaccess.com` |
| `CF_ACCESS_AUD` | Access アプリ の Application Audience (AUD) Tag（代表 側 で 入れる） |
| `ADMIN_LAN_CIDRS` | 既定 `10.10.10.0/24`（compose の 既定 も 同じ）。下 の 注意 を 見る |
| `KAKAO_LINK_KEY` | 32 字 以上 の ランダム（例 `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`）。かえる と 今 の むすび は 全部 使えなく なる |
| `PAYMENT_DUE_DAYS_BEFORE` | 空 で 3（配送日 の 3 日 前） |
| `PUBLIC_BASE_URL` | すでに ある もの。카드・문구 の リンク に 使う（なければ リンク を 入れない） |

- `deploy/nas/docker-compose.yml` と `.env.example` に 名前 を 足した（`.env.example` は 読まず に 行 を 足した だけ）
- **注意（LAN の 見分け）**: Docker の ポート 公開 で、LAN の 人 の 住所 が コンテナ に そのまま 見える こと を 前提 に して いる。反映 の あと、LAN から `http://10.10.10.3:3330/admin` が 403 に なったら、住所 が Docker の 橋（172.x）に かわって いる。その とき は `ADMIN_LAN_CIDRS` に その 橋 を 足す（Cloudflare 経由 は 見出し で 外 と 数える ので、それ でも Access は 効く）

### オープンビルダー（ブロック と スキル、1 つずつ）
スキル の ヘッダ は どれ も 今 の スキル と 同じ `x-cleancare-skill-secret`。URL の `<公開>` は PUBLIC_BASE_URL。

1. スキル を 5 つ 作る: `https://<公開>/api/kakao/account?op=apply`・`?op=my`・`?op=estimate`・`?op=agree`・`?op=link`
2. ブロック「신청하기」: 발화「신청하기」「신청할래요」→ スキル `op=apply`、응답 は「스킬데이터 사용」
3. ブロック「내 신청」: 발화「내 신청」「진행 상황」→ `op=my`
4. ブロック「견적 확인」: 발화「견적 확인」→ `op=estimate`
5. ブロック「동의」: 발화「동의합니다」と「CC7K3M 동의」の 形（申込 が 2 つ 以上 の とき の ボタン）→ `op=agree`
6. ブロック「신청 연결」: 발화「신청 연결」→ `op=link`。파라미터 `code`（엔티티 は `sys.text` か 数字。必須、되묻기「내 신청 화면에서 받은 6자리 코드를 입력해 주세요」）
7. 폴백 ブロック は 今 の まま `/api/kakao/skill`（AI。変えない）
8. 채팅방 메뉴: 「내 신청」「신청하기」「상담원 연결」（상담원 연결 は 1:1 チャット へ の 기본 기능）
9. 배포 を 押す
10. 開発 の チャンネル で 1 回: 신청하기 → 申込 → 내 신청 → 견적 확인 → 동의、を ためす（本物 の `user.id` の 形 は ここ で しか わからない）

### 管理画面
- 「입금 계좌」に 振込先 を 入れる（入れる まで は「계좌는 별도 안내」）
- 1:1 チャット に 貼る ときは、文 の 頭 の 番号 で 部屋 を もう 一度 たしかめる

## 3. 確かめ

| 確かめ | 結果 |
|---|---|
| `npx vitest run` | **2367/2367**（47 ファイル。新しい `tests/kakao-flow.test.ts` 30 件・`tests/cf-access.test.ts` 28 件。前 の テスト は シート の 列 の 数・compose・入口 の 設定 の 形 に 合わせて 4 ファイル 直した） |
| `npx tsc --noEmit` | エラー なし |
| `next build` | とおった |
| `e2e.py`（ESTIMATE_REQUIRED=off） | **34/34**（승인 後 の 取り消し に 手数料 0 を 入れる 1 行 を 足した。`screenshots.py` も 同じ 1 行、走らせて いない） |
| `e2e_schedule.py`（off） | **21/21** |
| `e2e_estimate.py`（on） | **24/24** |
| `e2e_form_v3.py`（on、e83d168 の build で 前 の 申込 を 作り、同じ DB で この ブランチ。v8 の 移り変わり も ここ で 通る） | **38/38** |
| `e2e_term_capup.py`（on、55a32a9 の build で 前 の 申込。※ ローカル の `master` が cb714c7 に 進んで いた ため） | **29/29** |
| `e2e_kakao_flow.py`（新、on、カカオ と Access の 値 あり） | **46/46** |
| Access を 本物 の ソケット で（curl） | LAN 直 → 200、`cf-ray` だけ → 404、`cf-ray`＋形 の ちがう JWT → 404 |

ためし の 中身:
- 流れ の 全部 の 段、入金 前 に 납품 できない、납품 前 に 거래 완료 できない、入金確認 の 規則、入金 後 の ロック、入金 後 取り消し → 返金、입금 前 の 取り消し、前 の 流れ、しめきり、保存 期間、番号 の 後づけ
- カカオ: 申込 リンク（1 回・30 分・ちがう 形）、6 けた（1 回・10 分・ほか の 人 に むすばれて いる・総当たり）、なりすまし（ほか の 人 の 番号 の extra・むすびなし）、古い 版・stale の 동의、文字 の「동의합니다」、bot.id・JSON・ユーザー キー なし、ログ に キー が 出ない、答え の 上限（ボタン 3・題 50・本文 230・바로연결 10・ラベル 14）、AI の 答え に つける／つけない
- Access: JWT 正しい／なし／別 の 鍵／aud・iss ちがい／期限 切れ／alg=none／HS256／知らない kid／形 が ちがう／本文 を 書きかえ、Next-Action を 別 の 道 で、公開 の 名前 の お客 の 道、LAN 直、X-Forwarded-For で LAN の ふり → 403、値 なし は 今 と 同じ、certs の 取り方
- スマホ: 375px で 一覧・詳細（各 段）・設定 が 横 に はみださない、복사 ボタン 44px 以上、1 タップ で クリップボード と 一致
- Postgres（5432〜5434）には つないで いない（PGlite だけ）。本物 の お客 の 値・本物 の シート は 使って いない

## 4. スクリーンショット（架空 の 値）

`screenshots/kakao-flow/`
- 管理（375px）: `kf_02_admin_list_phone.png`（一覧・番号 で さがす）、`kf_03_admin_notice_estimate_phone.png`（복사 の 文・見積り）、`kf_04_admin_awaiting_phone.png`（입금 대기・入金確認 の 欄）、`kf_05_admin_bank_phone.png`（입금 계좌）、`kf_07_admin_paid_phone.png`（입금 확인・납품 완료 ボタン）、`kf_10_admin_completed_phone.png`（거래 완료）、`kf_12_admin_list_phone_end.png`
- /my: `kf_01_phone_apply_done.png`（申込 完了・番号・카카오 연결）、`kf_06_my_awaiting.png`（입금 안내）、`kf_08_my_paid_locked.png`（입금 後 の ロック）、`kf_09_my_view_link.png`（보기 링크）、`kf_11_my_link_code.png`（6 けた）

## 5. コミット

`git rev-list --count feat/term-capup..feat/kakao-flow` = **1**。先頭 は この ファイル を ふくむ commit（自分 の ハッシュ は ここ に 書けない ので worker の 報告 に 書く）。

## 6. のこり・気 を つける こと

- **同意 の 文（개인정보）は 変えて いない**。設計 §6 は「카카오 채널 이용자 식별값（암호화 해시）」を 足して 版 を 上げる と して いる。版 を 上げる と 前 の 申込 は 直す とき に 同意 し直し に なる ので、代表 の 決め が 要る。カカオ の むすび を 本番 で 使う 前 に 決めて ほしい
- 設計 から の ずれ: (1) カカオ から 開く /my は DB の 短い 鍵 で なく **署名 した 보기 링크（`/my#v=`）**に した（表 と 交換 API が 要らない。取り消し は 링크 다시 만들기 で 世代 を 上げる）。(2) 交換 用 の `/api/customer/exchange` は 作って いない（同じ 理由）。(3) 見積り カード は itemCard で なく textCard
- 복사 の 文 の リンク（7 日）は 見る・同意 だけ だが、ほか の 部屋 に 貼る と その 人 に 状態 と 金額 が 見える。頭 の 番号 で 部屋 を たしかめる よう 画面 に 書いた
- Access の 404/403: 指示 の 文（JWT なし・ちがう → 403）と コーディネーター の 12/01 の 連絡（Cloudflare 経由 は 今 と 同じ 404）が ちがった ので、Cloudflare 経由 は 404、LAN 外 の 直接 は 403 に した
- 管理 の ログイン（ADMIN_COOKIE_SECURE=false）は そのまま。https（Access 経由）でも 動く
- `tsconfig.tsbuildinfo` の 変更 は build の もの で、commit に 入れて いない
- 別 の レビュー は して いない（ほか の ワーカー を 使わない 指示 の ため）。セキュリティ の 点検 は 別 の 人 に して ほしい（特に Access と 6 けた の 回数）
