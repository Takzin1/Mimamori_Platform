# 見守りくん 制度改定対応デモ — 字幕・ナレーション台本

最終稿の原本は `copy/script-final.md`（字幕とナレーション）と `copy/screen-texts-final.md`（そのほかの画面の文言）。この文書は、その内容と、映像での時刻、確認の記録をまとめたもの。

## 字幕（45秒版。焼き込み字幕。`MIMAMORI_DEMO_SUBTITLES.srt` と同じ）

| # | 表示 | 字幕 |
|---|---|---|
| 1 | 0:00.85–0:06.9 | 制度改定の差分を検出 |
| 2 | 0:07.3–0:16.8 | 影響を受ける書類と箇所を特定 |
| 3 | 0:17.3–0:28.8 | 必要な箇所だけ、根拠付きで修正 |
| 4 | 0:29.3–0:39.0 | 最終判断は人間が行う |

30秒版も同じ4行（時刻は `MIMAMORI_DEMO_SUBTITLES_30S.srt`）。

## ナレーション（ナレーション版。`MIMAMORI_DEMO_NARRATION.srt` と同じ）

| # | 開始 | 長さ | ナレーション |
|---|---|---|---|
| n1 | 0:00.7 | 5.9秒 | 見守りくんは、制度の改定前と改定後を比べて、変わった箇所を見つけます。 |
| n2 | 0:07.7 | 4.0秒 | どの書類の、どの箇所に影響するのかを特定します。 |
| n3 | 0:17.7 | 4.9秒 | 必要な部分だけの修正案を、根拠の条文とともに提示します。 |
| n4 | 0:29.7 | 4.3秒 | 人間が確認し、承認した内容を文書へ反映します。 |
| n5 | 0:40.4 | 3.0秒 | 技術によって、人間の時間を取り戻す。（終わりの画面） |

ナレーション版では、画面下の字幕（大）の下にナレーションの文を小さく表示する（終わりの画面では表示しない。画面の文字と同じため）。

## そのほかの画面の文言

- 右上の表示（全編）：説明用デモ・架空の制度改定
- 下の注記（全編）：実際の操作画面を録画し、操作の間の時間を編集で詰めたり延ばしたりしています。処理速度の実測ではありません。
- 工程の表示：差分を検出／影響範囲を特定／根拠付きで修正／検証・承認／出力・監査証跡
- 終わりの画面：（ロゴ）／見守りくん／技術によって、人間の時間を取り戻す。／MimamoriPlatform／Technology for Humanity.
- ロゴ：見守りくんのキャラクターのロゴ（文字なし）。製品のサイドバー、映像上部の左端、終わりの画面、サムネイルに表示。以前の「見」の文字マークを置き換えた。
- 終わりの画面の注記：説明用デモ・架空の制度改定です。実在の法令の改定ではありません。画面は開発中の製品を実際に操作して録画しました。
- ナレーション版の注記（追加）：ナレーション：Open JTalk・HTS Voice「Mei」© Nagoya Institute of Technology（CC BY 3.0）
- サムネイル：制度改定の差分から、必要な修正と承認まで。／実際の製品画面で見る見守りくんの制度改定対応デモ

## 原案からの変更（yomiyasu の確認を受けて）

| 箇所 | 原案 | 最終稿 | 理由 |
|---|---|---|---|
| n1 | 制度が変わったら、見守りくんが改定箇所を見つけます。 | 見守りくんは、制度の改定前と改定後を比べて、変わった箇所を見つけます。 | デモは改定を自動で見張る機能を見せていない（登録済みの改定前後の版を比べる）。「変わったら」は自動監視と受け取られるため、実際の動作に合わせた。「改定箇所」は耳で聞いて分かりにくいので「変わった箇所」に。 |
| n3 | 必要な部分だけの修正案を、根拠とともに提示します。 | 必要な部分だけの修正案を、根拠の条文とともに提示します。 | 画面で示す根拠は条文（改定前後の第3条）。何が根拠かを具体的に。 |
| 注記 | （ブリーフ）処理待ち時間を編集で短縮する場合は、処理速度の実測ではないことを明記 | 実際の操作画面を録画し、操作の間の時間を編集で詰めたり延ばしたりしています。処理速度の実測ではありません。 | 実際には詰めるだけでなく、読ませる画面を延ばしてもいるため、両方を書いた。 |

字幕（4行）、n2、n4、n5 は原案のまま。

## yomiyasu の記録

nanaism/yomiyasu 3.5.1（commit `f0b626fd7f7a4d466e0f6c6abb31dcd282c1164b`）の公式CLI `yomiyasu_check.py` を使用。記録は作業用の `.yomiyasu/runs/` にあり、リポジトリには含めない。

- 字幕とナレーション（書き直し、`copy/script-source.md` → `copy/script-final.md`、資料 `copy/facts.md`）
  - run：lint 0→0件、資料との食い違い 0件、意味のずれの危険 0件。見直し候補は意図した変更（上の表）と、ブランドの一文を言い切りの形のままにしたこと。
  - verify（`--replay`）：
    `yomiyasu-check: executed via=verify run=20261215T112037Z-b0986b95 attempt=1 final=sha256:e57f58d1298f mode=rewrite doc_type=script reader=general checks=lint,diff,materials meaning_risk=0 replay=ok`
- 画面の文言（新規作成、`copy/screen-texts-final.md`）
  - run：lint 0件。残った2件は「CC」「BY」（クリエイティブ・コモンズの表示として必要な略記）。
  - verify（`--replay`）：
    `yomiyasu-check: executed via=verify run=20261215T112057Z-c5ab5204 attempt=1 final=sha256:da8fa1a3310e mode=compose reader=general checks=lint,materials meaning_risk=2 replay=ok`

verify は「必要な検査を実行した記録があり、最終稿が記録と一致する」ことの確認で、文章の合格判定ではない。

## 音声

- 合成：Open JTalk 1.11（Ubuntu パッケージ）＋ HTS Voice「Mei」（mei_normal）。オフラインで合成。声の複製（クローン）は使っていない。BGM なし。
- 読みの確認：Open JTalk が実際に使った音素列を `out/audio/n*.phonemes.txt` に出力して確認（例：見守りくん＝m i m a m o r i k u N、箇所＝k a sh o、文書へ＝b u N sh o e、改定前＝k a i t e e m a e）。
- 音量：ffmpeg loudnorm（2パス）で −16 LUFS、トゥルーピーク −1.5 dBTP に合わせ、AAC 192 kbps・48 kHz・ステレオで収録。

### クレジット（CC BY 3.0 の表示）

HTS Voice "Mei" © 2009–2018 Nagoya Institute of Technology, Department of Computer Science（released by MMDAgent Project Team、Creative Commons Attribution 3.0）。ナレーション版の終わりの画面に表示している。全文は `copy/voice-license.txt`。
