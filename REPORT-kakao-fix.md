# REPORT-kakao-fix: カカオのスキルの 3 つの直し

ブランチ `fix/kakao-skill`（master `21c6ab9` から、`--no-track`）。push・デプロイはしていない。NAS・本番 DB・3090 の llama.cpp にはさわっていない（AI はテストの中のモックだけ）。`.env` / `.env.*` は読んでいない。

## 1. bot.id の照合（`src/lib/ai/kakao.ts`）

- `normalizeBotId(v)`: 文字列のときだけ、前後の空白を消し、末尾の `!` を（いくつでも）落とす。何も残らなければ `null`。
- `botIdMatches(given, expected)`: 両方を `normalizeBotId` してから `===` で比べる。どちらかが `null` なら合わない。
- `kakaoConfigFromEnv` も `KAKAO_BOT_ID` を `normalizeBotId` で読む。オープンビルダーの画面の ID（24 けたの 16 進）をそのまま入れても、カカオが送る `…!` と合う。
- 合わないときは今までどおり 403（AI は呼ばない）。大文字・小文字はそろえない（そろえるのは空白と `!` だけ）。
- `KAKAO_BOT_ID` が空なら、今までどおり確認しない。
- `TUNNEL.md` の 5 番に、画面の ID をそのまま入れてよいこと、合わないときに出るログの形を書きたした。

## 2. 短いログ（`kakao.ts` の `logReject`・`app/api/kakao/skill/route.ts`）

形は `kakao skill: rejected <reason> status=<n>[ (detail)]`（`console.warn`、1 行）。

| 場合 | 行 |
|---|---|
| bot.id ちがい | `rejected bot_id_mismatch status=403 (bot.id len=25 last=bang; KAKAO_BOT_ID len=24 last=digit)` |
| 秘密を何度もまちがえた所の 429（route） | `rejected auth_fail_locked status=429`（1 分に 1 行まで。その間の回数は次の行に `(N more since the last line)`） |
| 体が大きすぎる（route の content-length・読みながら・handleKakaoSkill） | `rejected body_too_large status=413` |
| 体が JSON でない／`utterance` がない | `rejected bad_json status=400` / `rejected no_utterance status=400` |
| 回数制限（お客ごと・全体） | `rejected rate_limited_user status=200` / `rejected rate_limited_total status=200` |

- 回数制限は、カカオには HTTP 200 と「잠시 후 다시…」の文で答えているので、ログの status も本当に返した 200 にした（コードの中で 429 を返すのは route の秘密のロックだけ）。
- bot.id の「形」は、長さと末尾 1 文字の種類（`bang`・`digit`・`hex-letter`・`letter`・`space`・`other`・`none`）だけ。文字列でなければ `missing` か `type=number` など。値そのものは出さない。
- 本文・発話・ユーザーのキー（とそのハッシュ）・ヘッダーの値・IP は出さない。detail に入るのは、コードで決めた形の文字列だけ。
- 429 は外の誰でもいくらでも起こせるので、ログの洪水にならないよう 1 分に 1 行までにした。前は 429 にはログがなかった。

## テストの結果

- 足したもの: `tests/kakao-botid-log.test.ts`（42 件）
  - 照合: `!` あり・なし、両側の空白、`!!`、別の ID（`!` つきも）、ID がない、数字、設定が空、大文字。
  - 画面の ID を設定して `…!` が来ると 200、別の ID は 403 で AI へのリクエストが 0 件。
  - ログ: 各行が上の表のとおり 1 行で、ID の値・ユーザーのキー・発話・秘密・IP（`203.0.113.x`）・64 けたのハッシュが**出ない**こと。route を通した 401→429→413 も見た。429 の 1 分 1 行も見た。
  - 価格の問い（下の 3）: 「가격이 얼마예요?」が入口のチェックを通ること、AI が 0 を選ぶと handoff（`NO_MATCH`）、番号を選ぶとその FAQ の 1 行がそのまま答えになること。
- 全部: `vitest run` 29 ファイル・**1113 件すべて通過**。`tsc --noEmit` エラー 0。`next build` 成功（Compiled successfully）。

## 3. 「가격이 얼마예요?」が handoff になる理由（コードで追った）

カカオの自動の答えは faq-only だけ（`selectFaqReply`、`src/lib/ai/faq-select.ts`）。流れは次のとおり。

1. **入口のチェック（`screenInput`）**: 通る（「사람을 찾는 말」にも「지시를 바꾸려는 말」にも当たらない。テストで確認）。
2. **FAQ**: `content/ai/faq-ko.md` から、空らんでない `- ` の行が **46 件**。イメージにも入っていて、NAS の compose は `content/ai` を読み取り専用でマウントしている。
3. **AI に聞くこと**: 「손님의 질문에 답이 되는 <FAQ> 항목의 번호 하나만… 맞는 항목이 없거나 확실하지 않으면 0」。
   **FAQ の行は、どれも 1 つの品目の値段**（가전렌탈 1년・TV・침대…）で、「品目を言わない値段の問い」に答える行（요금 전체의 안내）が**ない**。だから「가격이 얼마예요?」には 0 が正しい答えになり、`NO_MATCH` で「담당자가 직접 답변드리겠습니다…」になる。**いちばん有力な理由。コードの誤りではなく、指示どおりに動いている。**
4. **締めきり 4 秒**（`DEFAULT_DEADLINE_MS`、体を読んだ時間を引いた残り）: 4 秒をこえると、ブロックの Callback が有効なら「답변을 준비하고 있어요…」を返し、後で callbackUrl に送る。callbackUrl がなければ handoff の文になり、ログに `kakao skill: no callbackUrl (check the block's Callback setting)` が出る。
   AI に送るプロンプトは、FAQ の部分だけで約 6,500 字（ハングル約 4,000 字、14.8 KB）。トークン数はトークナイザーしだいで、ざっと数千（見たて。測っていない）。3090 で毎回プロンプトを最初から処理すると、4 秒に近づくおそれがある。
5. **AI の呼び出しの失敗**: llama-server が 400（たとえばコンテキストの長さが足りない）・タイムアウト（`LLM_TIMEOUT_MS`、ふだん 20 秒）・届かないときは error になり、答えは handoff の文、ログに `kakao skill: llm BAD_RESPONSE 400` のような 1 行が出る。

**NAS のログで見分ける方法**（今回は NAS を見ていない）: その時間に `kakao skill: llm …` が出ていれば 5、`no callbackUrl` なら 4、何も出ていなければ 3（`NO_MATCH`）。

**コードの誤りは見つからなかったので、ここでは直していない。** 値段もコードに書いていない。

### 値段の答えに要るデータ（どこに置けば読まれるか）

- 置き場所は `content/ai/faq-ko.md`（`AI_FAQ_FILE` で変えられる。NAS では `<저장소>/content/ai/faq-ko.md` がコンテナの `/app/content/ai` に読み取り専用でマウントされ、質問ごとに読み直すので再起動はいらない）。
- 読まれる条件: `## 요금` などの下の、**`- ` で始まる 1 行**。`<!-- -->` の中、`(여기에 …)` のある行、`{{ }}` が残った行は読まれない。この 1 行がそのままお客への答えになるので、完成した文で書く。
- 足すとよいもの: 「品目を言わない値段の問い」に答える**全体の案内の 1 行**。たとえば、主な品目の「안내 기준 금액」を FAQ にある額だけで並べ、「어떤 서비스의 요금이 궁금하신지 알려 주세요」でしめる。金額は数字と単位（`45,000엔`）で書く。ほかの行と同じく、세금 별도…確定の文でしめる（`faq-content.test.ts` の決まり）。
- 値段の中身（今の正しい価格表）は代表が決める。今の FAQ の金額はカフェの昔の書きこみから写したもので、確定の価格表ではない（FAQ の中のメモにも書いてある）。

## のこり

- NAS でたしかめること（ここではしていない）:
  - 画面の ID を `KAKAO_BOT_ID` に入れて、カカオからの要求が 200 になるか。403 になったら、ログの `bot.id len=… last=…` を見る。`!` 以外にちがいがあれば、そろえ方を足す。
  - 価格の問いのとき、上の 3・4・5 のどれのログが出るか。
- 価格の全体の案内の 1 行を FAQ に足すかどうかは、代表の判断（値段のデータが要る）。
- 4 秒の締めきりが本当に足りているかは、3090 の速さしだい（見たて）。ブロックの Callback 設定がオンかどうかも NAS 側で見る。
- handoff になった理由（`NO_MATCH`・`DEADLINE` など）は今はログに出ない。出すなら次の直しで、理由の種類だけを 1 行で出せる（今回はたのまれていないので入れていない）。
- 作業ツリーの `tsconfig.tsbuildinfo`（ビルドで変わったもの）と `REVIEW-tunnel.md`（前からあった、追跡していないファイル）は commit していない。

---

## 検収（REVIEW-kakao-fix.md）の直し: M1・L1・L2・L3

1 つの直しに 1 つの commit。L1 にはテストの直しの commit がもう 1 つある。

| 項目 | commit | 何をどう変えたか |
|---|---|---|
| M1 | `1364181` | `normalizeBotId` の `/!+$/` をやめた。まず長さを見て、`MAX_BOT_ID_CHARS` = 64 字をこえたら、そろえずに `null` を返す（＝合わない、403）。そのあとで `trim()` し、末尾から `!` を数えて落とすループにした。 |
| L1 | `9077523`・`146abd1` | `KAKAO_BOT_ID` が空でないのに、そろえると空になる値（`"!"`・`"!!"`・`" ! "`）や 64 字をこえる値は、設定のまちがいとした。`botIdInvalid: true` になり、すべての要求が 403（ログは `rejected bot_id_config_invalid status=403`）。確かめを切る側には、もうたおれない。起動のときに、名前だけの警告 `BOT_ID_INVALID_LOG` を 1 行出す（値は出さない。起動は止めない）。空・空白だけ・未設定は、前と同じく確かめない。`146abd1` は、設定のキーを固めている `kakao-faq-only.test.ts` に `botIdInvalid` を足したもの。 |
| L2 | `4e739ad` | 間引きを `logReject` そのものに入れた。理由の種類ごとに 1 分に 1 行までで、その間の数は次の行に `N more since the last line` で出る。429 と同じように、400・403・`rate_limited_user`・`rate_limited_total` にも効く。たのまれた分をこえて 413 にも効く（ほかと同じ形にしたほうが簡単なため）。状態は、決まった理由の種類ごとに 2 つの数だけなので、ふえつづけない。 |
| L3 | `ae46a6e` | 403 の行は `rejected bot_id_mismatch status=403 (bot.id len=… last=…)` だけにした。設定の ID の形は出さない。`TUNNEL.md` の手順 5 の説明も、新しい行の形・間引き・`bot_id_config_invalid` に合わせて直した。 |

### テスト

- 足したもの（`tests/kakao-botid-log.test.ts`、42 → 52 件）:
  - M1:
    - ちょうど 64 字なら合う。65 字は合わない。
    - 「`!` が 65,000 個のあとに `x`」を `normalizeBotId` に 20 回通しても 50ms 未満。
    - 同じ値を体に入れて `handleKakaoSkill` に 3 回送ると、すぐ 403。100ms 未満で、AI へのリクエストは 0 件。
  - L1:
    - `"!"`・`"!!"`・`" ! "`・65 字のとき、`botIdInvalid` になる。
    - 正しい ID・`ID!`・`!`・bot.id なしのどれを送っても 403 で、AI は呼ばない。ログは `bot_id_config_invalid`。
    - 起動のときの警告は名前だけ。正しい ID なら警告は出ない。
    - 空・空白だけ・未設定では、`botIdInvalid` にならない。
  - L2:
    - 400・403・rate_limited_user・rate_limited_total を、それぞれ 1 分のうちに 3 回出しても 1 行ずつ。1 分たつと次の行が出て、`2 more since the last line` が付く。理由ごとに別々に数える。
    - 全体の上限をこえたあと、30 人の客が送ってもログは 1 行。
  - L3: 403 の行に `KAKAO_BOT_ID`・`len=24` が出ない。
- 変異のためし（M1）: 前の `/!+$/` に一時的にもどすと、新しいテストが 3 件落ちた（`$S/kakao.ts.bak` から元に戻し、`git diff` でもどったことを確かめた）。
- 全部:
  - `vitest run`: 29 ファイル・**1123 件すべて通過**。
  - `tsc --noEmit`: エラー 0。
  - `next build`: 成功（`ƒ /api/kakao/skill`）。
  - 一度目の全部の実行では、`kakao-faq-only.test.ts` の設定キーのテストが `botIdInvalid` で 1 件落ちた。L1 で意図して足したキーなので、`146abd1` でテストを直した。

### のこり

- NAS では、まだ何もたしかめていない（前の節の「のこり」と同じ）。
- 間引いている 1 分のあいだは、2 行目からの detail（403 の bot.id の形）が出ない。数だけが次の行に出る。
