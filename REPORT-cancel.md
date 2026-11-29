# REPORT-cancel: 取り消しのルール ＋ NAS の配置の文書

ブランチ `feat/cancel-rule`（master `6c71e6c` から）。push・デプロイ・NAS への書きこみはしていない。

## 1. 取り消しのルール（オーナーの決め）

「代表が一度承認したものは、お客が取り消せない。承認の前なら取り消せる。」

| いつ | お客が「取り消し」を押すと | 手数料 | カレンダー |
|---|---|---|---|
| 承認の前（`approved_at` なし） | すぐ `cancelled`。履歴 `cancelled_by_customer {fee:false}` | なし | 何もしない（呼び出し 0 回） |
| 承認のあと（承認後に変更して再承認待ちのものもふくむ） | 申し出だけ（`cancel_requested`）＋`cancel_fee=true`。履歴 `cancel_requested {fee:true}` | あり（金額は決めない、代表から連絡） | 予定は残る。題に `[취소 요청·확인 대기]`、説明に手数料の文 |
| 申し出のあと、代表が承認 | `cancelled`、予定を消す。`cancel_fee` は記録として残る。履歴 `cancel_approved {fee}` | — | 消す |
| 申し出のあと、お客が取りさげ | 申し出・手数料の印・申し出中の印を消す。履歴 `cancel_withdrawn` | — | **予定は消さない**（承認ずみのまま、印だけ外す） |

- 「承認の前／あと」は `approved_at`（一度でも承認したか）で分ける（コーディネーターの返事で決めた）。
- 取りさげは今のコードに無かったので、新しく足した（コーディネーターの返事 A）。
- 変更の申し出の動きは変えていない。
- DB: `applications.cancel_fee boolean not null default false` を足した（`src/lib/db.ts` の v4、`add column if not exists`）。この規則の前の申し出は `false` のまま（あとから手数料をつけない）。前からある「承認待ち＋申し出中」の行は、今までどおり代表が取り消しを承認できる。
- 画面の文: `src/lib/cancel-fee.ts` の `CANCEL_FEE_NOTICE`（お客むけ・代表むけ）。
  - お客の画面（`app/my`）: 承認前は「취소하기 → 바로 취소, 수수료 없음」、承認後は「취소 요청하기」と手数料の文。申し出中は手数料の文と「취소 요청 거두기」ボタン。
  - 代表の画面（`app/admin/[id]`）: 申し出の欄に手数料の文。お客が承認前に自分で取り消したものは「고객이 승인 전에 직접 취소 (수수료 없음)」。履歴の名前に `cancelled_by_customer`・`cancel_withdrawn` を足した。
- `README.md` の取り消しの説明を新しい規則に直した。

### テスト（新しい: `tests/cancel-rule.test.ts`、14 件）
- 承認の前: 承認待ちで取り消すと、すぐ cancelled になり、申し出・手数料の印はつかない ／ カレンダーには何も入らない ／ 履歴は cancelled_by_customer (fee: false)、代表の取り消し承認は要らない・できない ／ 取り消したあとは変更も代表の承認もできない
- 承認のあと: 承認ずみで取り消すと申し出だけになり、手数料ありの印がつく、予定は残る ／ 申し出の履歴に fee: true ／ 一度承認したあと変更して承認待ちに戻ったものも承認ずみあつかい ／ 代表が承認すると cancelled、予定が消え、手数料の印は記録として残る ／ カレンダーの説明にも手数料の文
- 取りさげ: 申し出・手数料の印が消え、**予定は承認ずみのまま残る（消さない）** ／ 履歴 cancel_withdrawn、代表に知らせる、取りさげのあとは取り消し承認できない ／ 取りさげたあとはまた変更も申し出もできる ／ 申し出なし・取り消しずみ・まちがったリンクでは取りさげられない
- 画面の文: 「승인・취소 수수료・대표」をふくみ、数字（金額）をふくまない

古い規則のテストをオーナーの決めに合わせて直した:
- `tests/applications.test.ts`: 「승인 전 신청도 똑같이 요청 → 대표 승인」を消し、「취소 요청 중에는 고객 수정도, 대표의 배송 (재)승인도 막는다」を承認ずみの申し出で確かめる形にした。
- `tests/retention.test.ts`: 承認前の取り消しはすぐ確定になるので `approveCancel` をやめ、状態が cancelled かを見る（日付のテストの中身は同じ）。

## 2. NAS の配置（文書と設定だけ）

- `deploy/nas/docker-compose.yml`（社内むけの本体）: app・postgres・backup だけ。すべて `platform: linux/amd64`。app は `10.10.10.3:3330:3330` だけに出す（0.0.0.0 にしない）。`TRUSTED_PROXY_HOPS: "0"`（あいだにプロキシなし）、`ADMIN_COOKIE_SECURE: "false"`、`APP_BASE_URL` の既定は `http://10.10.10.3:3330`。Cloudflare の token は要らない。
- `deploy/nas/compose.public.yml`（新しい、公開するときだけ足す）: cloudflared をここへうつした。app のポートを `!reset []` で閉じ、`TRUSTED_PROXY_HOPS: "1"`、`ADMIN_COOKIE_SECURE: "true"`。
- `deploy/nas/compose.local-test.yml`: cloudflared の profile をやめ、app のポートを `!override` で 127.0.0.1 だけにし、今までどおり 1 段・secure で試す（fakeedge 経由の e2e と同じ）。
- `deploy/nas/README-ko.md`: DXP4800 Plus・`10.10.10.3`・amd64。バックアップは `\\10.10.10.3\CleanCareClaening\intake-backups`（NAS の中の道は SSH の `ls -d /volume*/CleanCareClaening` で確かめる。`/volume1/...` は見こみ）。Cloudflare の手順は「4. 나중에 공개할 때（지금은 하지 않음）」へうしろに。カカオトークの注意（公開ドメインがないとお客はリンクを開けない）を 3 行。カカオ スキルは公開のあとだけ、と書いた。
- 管理画面の cookie（コーディネーターの返事 A）: `src/lib/cookie.ts` を足した。`ADMIN_COOKIE_SECURE` は `true`/`false` だけ受ける。空なら今までどおり（production は secure）。ほかの値は起動を止める（`src/lib/server.ts` で `validateAiEnv` のあとに確かめる、値はメッセージに出さない）。`false` のとき起動時に警告を 1 行。httpOnly・sameSite は変えていない。
  - テスト `tests/admin-cookie.test.ts`（5 件）: 既定は secure ／ false のときだけ secure なし（httpOnly・sameSite・path・expires は同じ）／ 開発で値なしは今までどおり ／ へんな値で起動が止まる ／ false のときだけ警告 1 行
- `tests/nas-compose.test.ts` を新しい構成に合わせた（30 件）: app・postgres・backup だけ ／ すべて amd64 ／ token なしで動く ／ ホストのポートは 10.10.10.3:3330 だけ ／ hops 0・cookie false ／ public では ポートなし・hops 1・cookie true・token 必須 ／ README に NAS の機種・amd64・共有フォルダは CleanCareClaening だけ・カカオトークの注意・ADMIN_COOKIE_SECURE の説明。

## 確かめ

- vitest（並列、ふつうの実行）: 650 件中 644 通る、2 件が時間切れ、worker 1 つが落ちた。このとき load average が 3 → 64 に上がった（ほかの worker も動いていた）。時間切れは `applications.test.ts`（거절）と `auth.test.ts`（19번까지는 잠그지 않는다）で、どちらも単独では通る。
- vitest `--no-file-parallelism`: **23 ファイル、650 件すべて通る**（165 秒、はじめの load 60）。
- `tsc --noEmit`: エラー 0。
- `next build`: 通った。

## 残り

- 機械で確かめていないこと:
  - UGOS の Docker で、ポートを出したときにお客の本当の IP がそのまま見えるか（hops 0 は socket の IP を使う）。README 3 章の 2 台の PC で確かめる手順に書いた。
  - NAS の中の共有フォルダの道（`/volume1/CleanCareClaening` は見こみ）。
  - 画面（`app/my`・`app/admin`）はブラウザで見ていない。`scripts/e2e.py`・`screenshots.py` は走らせていない（承認のあとの取り消しの流れなので、ボタンの文「취소 요청하기」はそのまま合う）。
- `deploy/nas/.env.example` は読まない決まりなので開いていない。中の説明に「`CLOUDFLARE_TUNNEL_TOKEN` は必須」とあれば古くなっている。名前の一覧はテストで合っている。
- カカオトークからお客がフォームを開くには公開ドメイン（README 4 章）が要る。
- 自分のコードのレビューを別の担当にはまわしていない（このタスクでは helper を使わない決まりのため）。

## なおし M1（検収のあと）

- `deploy/nas/docker-compose.yml`: `${BACKUP_DIR:-./backups}` → `${BACKUP_DIR:?…}`。書きわすれると compose が止まり、文で専用の共有フォルダ `CleanCareClaening` の中の道（例 `/volume1/CleanCareClaening/intake-backups`）を案内する。
- `tests/nas-compose.test.ts`: 「BACKUP_DIR 가 없으면 compose config 가 거절한다」（本体・公開用の両方。ことわりの文に CleanCareClaening が出る、`:-` の既定が無い、backup の `/backups` に渡した道がそのまま入る）。テストの必須の値に BACKUP_DIR（リポジトリの中の仮の道）を足した。先に赤（2 件失敗）を見てから直した。
- `README-ko.md` 2 章・6 章、`compose.local-test.yml` の説明に「BACKUP_DIR は必ず書く」をそろえた。
- 確かめ: vitest 並列（load 4〜10）で 23 ファイル 651/651 通る。tsc 0 エラー。Low は直していない。
