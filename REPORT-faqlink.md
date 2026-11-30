# REPORT-faqlink: FAQ に 受付時間・申し込みリンク・문의하기 を入れた

ブランチ `feat/faq-link`（master から）。worktree `/home/hermes/cleancare/move-in-intake-faqlink`。push・デプロイはしていない。

## やったこと

1. **申し込みリンクは 手で書かない**: `content/ai/faq-ko.md` の「(여기에 신청서 링크를 적어 주세요)」を `{{APPLY_URL}}` にした。
   - AI と カカオの 自動の答えに FAQ を わたす所（`src/lib/ai/runtime.ts` の `aiRuntime().reply.faq()`）で `fillFaq()` が おきかえる。
     AI の答え（관리 화면の 下書き）も カカオの faq-only も ここを とおるので、どちらにも 入る。
   - URL のきまり（`src/lib/ai/knowledge.ts` の `applyUrlFromEnv()`）:
     - `PUBLIC_HOSTNAME` があれば `https://<PUBLIC_HOSTNAME>/apply`（コードにあるのは `PUBLIC_HOSTNAME` だけ。`PUBLIC_BASE_URL` は ない）。
     - なければ `APP_BASE_URL` + `/apply`（おわりの `/` は 1 つにする）。
     - どちらもない、または 社内の住所だけ（10.x・172.16–31.x・192.168.x・127.x・localhost・`nas` のように点のない名前・`.local` など）、
       こわれた値、http(s) 以外、ユーザー名・パスワードつきの URL → URL を使わず
       「카카오톡 채팅으로 신청서 링크를 보내 드립니다.」にする。目じるし `{{` は のこらない。社内の `http://10.10.10.3` は お客に出ない。
     - `PUBLIC_HOSTNAME` が おかしくても ここでは とめない（とめるのは 今までどおり server の 起動のとき）。値は ログに 出さない。
2. **受付時間**: 「상담 가능 시간: 평일 10:00~19:00 (일본 시간)입니다. 그 밖의 시간에 보낸 문의는 다음 평일에 답변드립니다.」を 入れた（前の 空らん 2 行と おきかえ）。
   FAQ の 1 行なので、AI の答えが この時間（10:00・19:00）を 言っても 出口の チェックで とめられない（テストで 見た）。
3. **문의하기**: 「문의하기: 카카오톡 채팅 http://pf.kakao.com/_cYxleX/chat 으로 보내 주세요.」を 入れた（固定）。
4. FAQ の `<!-- -->` メモに `{{APPLY_URL}}` の 説明を 足した（この メモは AI に 送らない）。

## 変えた ファイル

| ファイル | 中身 |
|---|---|
| `content/ai/faq-ko.md` | `{{APPLY_URL}}`、상담 가능 시간、문의하기、メモ |
| `src/lib/ai/knowledge.ts` | `applyUrlFromEnv`・`fillFaq`・`APPLY_URL_MARK`・`APPLY_URL_FALLBACK`・`KAKAO_CHAT_URL` |
| `src/lib/ai/runtime.ts` | `faq()` で `fillFaq(loadFaq(file), applyUrlFromEnv(env))` |
| `tests/faq-link.test.ts`（新しい、27） | 下を 見て |
| `tests/faq-content.test.ts` | 「リンクが 1 つも ない」→「リンクは 카카오톡 채팅 1 つだけ」、税の 文で おわらない 行の リストに 3 行 足す |
| `tests/ai-policy.test.ts` | 「신청서 링크は まだ 空らん」→「`{{APPLY_URL}}` が ある・空らん なし」 |
| `README.md` | `APP_BASE_URL` の 行に FAQ の 申し込みリンクにも 使う ことを 1 行 |
| `REPORT-faqlink.md` | これ |

## テスト（TDD）

テストの 場所（どれも プロセスの 中、にせものなし）:
- `applyUrlFromEnv(env)`: どの 設定が 先か・社内の住所を はじくか を 見る。つなぎこみは 見ない。
- `fillFaq(faq, url)`: おきかえと 代わりの 文を 見る。env は 見ない。
- `aiRuntime(env, cwd).reply.faq()` を 本物の `content/ai/faq-ko.md` で: つなぎこみを 見る。HTTP の ルートは 見ない（前からの テストが 見る）。

3 つの 場合（`tests/faq-link.test.ts`）:
- **おきかえ あり**（`PUBLIC_HOSTNAME=apply.example.jp`、かりの 名前）: 申し込みの 行が `…: https://apply.example.jp/apply`。
- **おきかえ なし**（設定 なし）: カカオトーク チャットの 文。`{{`・こわれた URL・`/apply` が AI に 行く 所に ない。
- **社内 URL だけ**（`APP_BASE_URL=http://10.10.10.3:3330`）: `10.10.10.3` が AI に 行く 所に ない、チャットの 文になる。
- 3 つ とも、FAQ の 全部の 行が 出口の チェック（`checkAnswer`）を そのまま とおる。

結果:
- 赤: 書いた すぐ あと `tests/faq-link.test.ts` 24 failed / 3 passed（関数が ない・FAQ に 中身が ない ため）。
- 緑: `tests/faq-link.test.ts` 27 passed。
- 変異の ためし（コミットの あと、逆の 編集で もどした。checkout・restore・stash は 使っていない）:
  - 社内の住所の チェックを 切る → 11 failed。
  - runtime で `fillFaq` を とおさない → 4 failed。
- `vitest run`: **27 files / 987 tests passed**
- `tsc --noEmit`: exit 0
- `next build`: exit 0（build で 変わった `tsconfig.tsbuildinfo` は master の ものに もどし、コミット していない）

## commit の数

`git rev-list --count master..feat/faq-link` = **2**（機能 1、この 報告 1）。

## のこり

- NAS の 本番で 公開の 入口（`PUBLIC_HOSTNAME`）を 入れるまで、お客には 「카카오톡 채팅으로 신청서 링크를 보내 드립니다.」が 出る。
- 受付時間の 文・문의하기の 文は 代表が FAQ で 直せる（`{{APPLY_URL}}` は 消さない）。

---

## 直し: REVIEW-faqlink.md（High 0 / Medium 1 / Low 7）を 全部

すすめの 形で 直した。直しごとに テストを 先に 書いた（`tests/faq-link.test.ts` の「REVIEW-faqlink 의 직し」と、前の テストの 期待値の 書きかえ）。
REVIEW-faqlink.md は コミットしていない。

| 番号 | 直した こと | ファイル |
|---|---|---|
| M1 | 申し込みリンクは **https の ときだけ**。`APP_BASE_URL=http://…` は リンクに せず、「신청서 링크는 카카오톡 채팅으로 보내 드립니다.」に する | `src/lib/ai/knowledge.ts`（`publicHttpsOrigin`） |
| L1 | `::ffff:` の 形の IPv6（`[::ffff:10.10.10.3]` など）、`.arpa`・`.invalid`・`.test`・`.example` の 名前を はじく。`PUBLIC_HOSTNAME` は 名前だけ なので、IP の 形（`0x0a.0.0.3`・`1.2.3.4`）は 使わない。名前は URL で ととのえてから 見る（`0x0a.0.0.3` → `10.0.0.3`） | `src/lib/ai/knowledge.ts` |
| L2 | `APP_BASE_URL` の path は すてて、`<origin>/apply`（`https://cc.example.jp/admin` → `https://cc.example.jp/apply`） | `src/lib/ai/knowledge.ts` |
| L3 | リンクは ハングルの 前で おわる（`…/apply에서`・`…/chat으로` の 助詞を リンクに 入れない）。ほかの リンクは 助詞が ついても これまでどおり とまる | `src/lib/ai/knowledge.ts`（`LINK_RE`） |
| L4 | `{{ APPLY_URL }}`（空白・大文字小文字の ちがい）も おきかえる。それでも `{{…}}` が のこった 行は お客に 出さない（`faqEntries` で はずす、出口の チェックでは `PLACEHOLDER`） | `src/lib/ai/knowledge.ts`、`src/lib/ai/faq-select.ts`、`src/lib/ai/policy.ts` |
| L5 | カカオの リンクを `https://pf.kakao.com/_cYxleX/chat` に（外に つないで たしかめては いない） | `src/lib/ai/knowledge.ts`、`content/ai/faq-ko.md` |
| L6 | 「그 밖의 시간(주말·일본 공휴일 포함)에 보내신 문의는 다음 상담 가능 시간에 답변드립니다.」（朝の 問い合わせは その日の 10:00 から、と 読める） | `content/ai/faq-ko.md` |
| L7 | 「:」の あとに 文が 来ない 形に した。`{{APPLY_URL}}` は **1 文** に おきかわる: 公開 URL あり →「신청서는 https://…/apply 에서 적어 주세요.」、なし →「신청서 링크는 카카오톡 채팅으로 보내 드립니다.」。申し込みの 行は「입주 신청은 신청서로 받습니다. {{APPLY_URL}}」。時間は「상담 가능 시간은 평일 10:00~19:00(일본 시간)입니다.」。見出し「## 문의하기」の 下は「문의는 카카오톡 채팅(https://…/chat)으로 보내 주세요.」で くりかえさない | `content/ai/faq-ko.md`、`src/lib/ai/knowledge.ts` |

ほかに: `README.md` の `APP_BASE_URL` の 行を「https の ときだけ、path は すてる」に 合わせた。FAQ の `<!-- -->` メモも 新しい きまりに 合わせた。

### 変えた ファイル（直し）

`content/ai/faq-ko.md`、`src/lib/ai/knowledge.ts`、`src/lib/ai/faq-select.ts`、`src/lib/ai/policy.ts`、`tests/faq-link.test.ts`、`tests/faq-content.test.ts`（FAQ を `fillFaq(…, null)` で お客に 行く 形に してから 見る）、`README.md`、`REPORT-faqlink.md`

### テストの 結果（直し）

- 赤: テストを 先に 書いた とき `tests/faq-link.test.ts`＋`tests/faq-content.test.ts` で **26 failed** / 266 passed（直す 前の ふるまいの ため）。
- 緑: 直した あと 同じ 2 つで 292 passed。
- 変異の ためし（コミット 8807e59 の あと、逆の 編集で もどした。checkout・restore・stash は 使っていない）:
  - M1: http を また ゆるす → 1 failed
  - L3: `LINK_RE` から ハングルの はじきを 消す → 1 failed
- `vitest run`: **27 files / 1007 tests passed**
- `tsc --noEmit`: exit 0
- `next build`: exit 0（build で 変わった `tsconfig.tsbuildinfo` は HEAD の ものに もどした。コミット していない）

### commit の数

`git rev-list --count master..feat/faq-link` = **4**（機能 1、報告 1、直し 1、この 報告の 足し 1）。

---

## 直し 2: 再検収（REVIEW-faqlink.md の「再検収」）の Low 3 件

直しごとに テストを 先に 書いた（`tests/faq-link.test.ts` の「재검수 R-L1·R-L3·R-L4」）。REVIEW-faqlink.md は コミットしていない。

| 番号 | 直した こと | ファイル |
|---|---|---|
| R-L1 | ホストが IPv6 の 住所なら、いつも 使わない（`[::10.10.10.3]`・`[64:ff9b::…]` の NAT64・`::ffff:` など、中に 社内の IPv4 を もつ 形が 多く、お客むけの リンクに IPv6 の 住所を 使う ことは ない）。IPv6 の 形の `PUBLIC_HOSTNAME` は 前から `parsePublicHostname` が はじく（テストで まもりを 足した） | `src/lib/ai/knowledge.ts`（`isInternalHost`） |
| R-L3 | ゆるされた リンクの すぐ あとが「ハングル ＋ `/`・`?`・`#`・`\`・`%`」なら、助詞ではなく リンクの つづきと 見て、空白まで を 1 つの リンクに する → ゆるされた リンクと ちがうので LINK で とまる（`…/apply가/../admin`）。助詞だけ（`…/apply에서`・`…/chat으로`）は これまでどおり 通る | `src/lib/ai/knowledge.ts`（`findLinks`） |
| R-L4 | `{{`・`}}`・`APPLY_URL`（大文字小文字は 見ない）が のこる 行は お客に 出さない（`faqEntries`）。出口の チェックでも `PLACEHOLDER`。`{{APPLY_URL}`・`{APPLY_URL}}`・`{{ APPLY` など 片かっこの 形も | `src/lib/ai/knowledge.ts`（`LEFTOVER_MARK_RE`）、`src/lib/ai/faq-select.ts`（それを 使う）、`src/lib/ai/policy.ts` |

### 変えた ファイル（直し 2）

`src/lib/ai/knowledge.ts`、`src/lib/ai/policy.ts`、`tests/faq-link.test.ts`、`REPORT-faqlink.md`

### テストの 結果（直し 2）

- 赤: テストを 先に 書いた とき `tests/faq-link.test.ts` で **12 failed** / 50 passed（IPv6 の 形 5・R-L3 1・R-L4 6。IPv6 の 形の PUBLIC_HOSTNAME 3 件は 前から 通る まもり）。
- `…가%2F..%2Fadmin` は `%` が PROMISE でも とまるので、テストは「とまる」と「理由に LINK が ある」（`answerIssues`）を 見る。
- 緑: `tests/faq-link.test.ts` 62 passed。
- 変異の ためし（コミット bd4f5cd の あと、逆の 編集で もどした。checkout・restore・stash は 使っていない）:
  - R-L3: リンクの つづきを 見ない → 1 failed
  - R-L1: IPv6 を ゆるす → 8 failed
  - R-L4: `LEFTOVER_MARK_RE` を 前の `{{…}}` だけに → 6 failed
- `vitest run`: **27 files / 1022 tests passed**
- `tsc --noEmit`: exit 0
- `next build`: exit 0（`tsconfig.tsbuildinfo` は HEAD の ものに もどした。コミット していない）

### commit の数

`git rev-list --count master..feat/faq-link` = **6**（機能 1、報告 1、直し 1、報告 1、直し 2 1、この 報告の 足し 1）。

### のこり

- `10.10.10.3.nip.io` の ように DNS で 社内に もどる 名前は、名前だけ では 見分けられない（再検収でも 件数に 入れていない）。
