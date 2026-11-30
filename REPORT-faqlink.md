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
