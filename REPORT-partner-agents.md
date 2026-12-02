# REPORT: 제휴 부동산 のドロップダウン（fix/partner-agents）

- ブランチ: `fix/partner-agents`（master `4249e7a` から、`--no-track`）。worktree: `/home/hermes/cleancare/wt-partner-agents`
- master `4249e7a` が本番であることは `DEPLOY-nas-internal.md` の最後の節で確かめた（GitHub の master の先頭 `4249e7a`、NAS のイメージ `revision=4249e7a`）。NAS にはさわっていない。
- 使ったスキル: `fullstack-guardian`（画面〜DB）、`test-master`（vitest・e2e）。どちらも Skill の呼び出しで読みこんだ（`~/.claude/fullstack-skills-guide.md` を読んで選んだ）。ほかのスキルは使っていない（Supabase ではない・新しい API はない・見た目は前のまま）。
- push していない。`fix/term-pricing`（wt-term-pricing）にはさわっていない。

## 1. 前のようす（master 4249e7a）

| どこ | いまの形 |
|---|---|
| 申込フォーム `/apply`・`/my` | 「이용 부동산」は**もうドロップダウン**（form-v3 から）。中身は「골라 주세요」→ リスト（`<optgroup label="부동산">`）→「기타 (목록에 없는 부동산)」→「부동산 없이 직접 신청」。기타のときだけ「부동산 이름」の欄が出て `required`。 |
| リストの中身 | ファイルではなく **DB の表 `real_estate_agencies`**（id・name・sort_order・created_at）。代表が管理画面 `/admin/agencies` で足す・消す。form-v3 では**はじめは空**。本番の DB にいま何が入っているかは見ていない（読まない決まり）。 |
| 申込の保存 | `applications.data`（jsonb）の `realEstateVia`（`agency`／`direct`／前の申込は ""）と `realEstateAgency`（名前の文字そのまま）。リストから消しても、前の申込の名前はのこる。 |
| サーバーの検査 | `validateApplication`: えらんだ名前はリストの中にあること（にせの値はことわる）。기타は名前が必須（100 字まで）。 |
| 管理 | 一覧の表・詳細に `realEstateText`（名前、または「부동산 없이 직접 신청」）。シートにも同じ文。 |
| /my | リストにある名前はそのまま選ばれる。リストにない名前（前の申込など）は「기타」＋その名前。 |
| 見積り | 不動産屋の名前は出ない。 |
| カカオに送る文 | 不動産屋の名前は出ない（`src/lib/kakao*`・`src/lib/ai/*` に realEstate の文字はない）。 |

## 2. 直したところ

コーディネーターの答え（B）: 代表が `/admin/agencies` で足す・消す形はのこす。7 社は「ないときだけ足す」migration で入れる。前からある行は消さない。順番は指示書の順。「부동산 없이 직접 신청」はのこして、いちばん最後。

| ファイル | 中身 |
|---|---|
| `src/lib/partner-agencies.ts`（新） | 7 社のリスト（**社名だけ**、この順）と `seedPartnerAgencies`。リストはここ 1 か所。 |
| `src/lib/db.ts` | 小さい表 `app_seeds (key, applied_at)` を足した。`migrate()` の終わりで `seedPartnerAgencies` をよぶ。 |
| `app/components/ApplicationForm.tsx` | ラベルを 2 つ: `<optgroup label="제휴 부동산">`、「기타 (직접 입력)」。テストのために `RealEstate` を export。 |
| `app/admin/agencies/AgencyForms.tsx` | 空のときの説明の「기타」の名前をあわせた。 |
| `content/ai/faq-ko.md` | 「## 서비스」に 1 行（社名 7 つ・기타 で書けること・제휴 요금は確認してから案内）。**연락처は書いていない。** |
| `vitest.config.ts` | `.tsx` をテストで描くため `oxc.jsx.runtime = "automatic"`（tsconfig は Next 用の `preserve` のまま）。 |
| `tests/form-v3.test.ts`・`scripts/e2e_form_v3.py` | 「はじめは空」を前提にしていた所を 7 社に合わせた。 |

seed のきまり（`seedPartnerAgencies`）:
- 1 つの DB で **1 回だけ**（`app_seeds` に `partner_agencies_20261202` が入ったら、もう動かない）。だから代表が管理画面で 7 社のどれかを消しても、再起動でもどってこない。
- 同じ名前の行がもうあれば足さない（`on conflict (name)`）。ほかの行は消さない・名前を変えない。
- 7 社は、いまのリストの**いちばん前にこの順**で来る（sort_order を前からある行より小さくする。同じ名前の前の行も、この 1 回だけその場所にうつす）。代表があとで足す名前は、いちばん後ろ（前と同じ `max + 1`）。
- migration は前と同じ advisory lock の中、1 つのトランザクション。本番では次の反映で app が起きたときに 1 回だけ動く。それ以外に本番の DB にはなにもしていない。

変えていないこと: 기타 の欄（기타 のときだけ出て必須、サーバーでも必須）は前からあったのでそのまま。料金のしくみは変えていない（3 章）。`fix/term-pricing` と同じファイルは `ApplicationForm.tsx`・`faq-ko.md` の 2 つだが、場所がちがう（`git merge-tree` で衝突 0）。

## 3. 제휴 料金はいまどう決まるか（変えていない）

- 価格の設定（`/admin/prices`、はじめの値は `src/lib/estimate.ts`）: 가전렌탈 1년 の基本は 비제휴 45,000엔・제휴 40,000엔・제휴＋후기 38,000엔（税別）。
- **お客は 제휴 かどうかを直接はえらばない。** 申込でえらぶのは「할인 희망」（`wantsDiscount`、ラベル「제휴 부동산 + 리뷰 작성 7,000엔 할인」）だけ。
- 見積りの下書き（`draftEstimate`）: `wantsDiscount` が はい → 제휴＋후기、いいえ → 비제휴。**제휴（40,000엔）は自動ではえらばれない。** 代表が見積りの画面で基本料金の種類（비제휴／제휴 부동산／제휴 부동산＋후기）を手でえらびなおす。
- **不動産屋のドロップダウンは、料金にまったくつながっていない**（7 社をえらんでも 비제휴 のまま）。
- 指示どおり、不動産屋で料金が自動で変わる形にはしていない。代表に聞くこと: 「7 社をえらんだら下書きを 제휴 にするか（할인 희망なら 제휴＋후기）。기타・直接は 비제휴 のままか」。

## 4. 챗봇

- 前: FAQ に 제휴 の値段はあるが、**제휴 부동산の名前はなかった**。「제휴 부동산이 어디예요?」には社名で答えられなかった。
- 後: FAQ に社名だけの 1 行を足した。AI が FAQ の番号をえらぶ形（faq-only）では、この行がそのままお客に出る。にせの AI のテストで、この行がえらばれれば policy の検査でとめられず、7 社がそのまま出ることを確かめた。
- 本物の AI がこの問いでこの行をえらぶかは、ためしていない（本物の AI・카카오にはつないでいない）。反映のあと、代表に 봇테스트 で「제휴 부동산이 어디예요?」を見てもらう。

## 5. ためしの結果

| ためし | 結果 |
|---|---|
| `vitest run --maxWorkers=2`（全部） | **59 files / 2861 tests 通過**（そのあと 챗봇 のテストを 1 つ足し、`tests/partner-agencies.test.ts` 25/25 を走らせなおした） |
| `tsc --noEmit` | 通過（テストを足したあとも走らせなおした） |
| `next build` | 通過 |
| `tests/partner-agencies.test.ts`（新） | **25/25**: 7 社と順番・社名だけ／新しい DB に 7 社／migrate を 2 回・3 回まわしても行がふえない／前の DB（代表が入れた行・7 社と同じ名前の行）で、同じ名前は 1 つ・ほかの行と id はのこる・7 社が前に順番どおり／代表が消した社は再起動でもどらない／7 社それぞれで申込 → 管理の文／기타＋名前／기타で空・空白だけ・なし → エラー／にせの値はことわる／直接はとおる／前の名前が管理で見える／ドロップダウンの描画（順番・「제휴 부동산」・「기타 (직접 입력)」・直接がいちばん最後・名前の欄は기타だけで `required`）／FAQ の行（社名 7 つ・順番・연락처なし）／にせの AI で 챗봇 の答え |
| `scripts/e2e_partner_agents.py`（新） | **40/40**: master の build で 前の DB を作る（代表が 2 社を入れ、その 1 社で申込・기타 で申込）3/3 → 同じ DB でこのブランチ 36/36（7 社が前に順番どおり・前の行はのこる・同じ名前は 1 つ・ドロップダウンの順・기타 で欄が出て必須・7 社をそれぞれえらんで申込 → 管理の詳細・기타 が空・空白だけならサーバーがことわる・기타＋名前・直接・/my・前の申込の名前が管理と /my でそのまま・代表が 1 社消して 1 社足す）→ 再起動 1/1（行がふえない・消した社はもどらない） |
| `scripts/e2e_form_v3.py run`（7 社に合わせた） | **32/32**（前の申込の部分は、form-v3 より前の build が要るので SKIP。前の申込は上の e2e で見た） |
| `scripts/e2e.py` | **35/35** |

- e2e は scratchpad の新しい DATA_DIR（PGlite）、ポート 3491〜3496、`POSTAL_PROVIDER=fake`・`ESTIMATE_REQUIRED=off`、その場で作ったテスト用のパスワード（表示していない）。名前・番号はみな仮のもの。本物のお客・シート・カレンダーは使っていない。5432〜5434 にはつないでいない。
- ほかの e2e（schedule・estimate・confirm_flow など）は走らせていない（不動産屋の欄を使わない、または `__direct__` をえらぶだけ）。

## 6. のこり

- 代表に聞く: 不動産屋の選択で 제휴 料金を下書きに自動で入れるか（3 章）。
- 反映のあと: `/admin/agencies` で 7 社が前にあるか、前から入れていた行がのこっているかを見る。前の行に同じ社の別の書き方（たとえば「MK 부동산」）があれば、2 つ並ぶので代表が片方を消す。
- 챗봇: 本物の AI で「제휴 부동산이 어디예요?」を 봇테스트 で見る。

## 7. commit

- `git rev-list --count master..fix/partner-agents` = **2**（この REPORT の commit をふくむ）
- 先頭: この REPORT の commit（`git log -1 fix/partner-agents`）。その前が `a62eec6`（コード・テスト）。
