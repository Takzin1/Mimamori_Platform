# MimamoriPlatform Genesis 統合報告

## リポジトリと統合結果

公開の `Takzin1/Mimamori_Platform` を統合先とした。既存のREADMEが同リポジトリを正式なMimamoriPlatformと明記している。旧紹介サイト `mimamori-platform` と `MimamoriPlatform_rolechanges` は別リポジトリ。統合先は `origin/main` の `8543d1fcca36c3c9050d235d12f95495f0a01dad` から専用ブランチ `integration/mimamori-platform-genesis` を作成した。 [リポジトリ](https://github.com/Takzin1/Mimamori_Platform)

| 取り込んだ成果 | 元の履歴 | 統合コミット |
| --- | --- | --- |
| 基盤アプリ、安否確認、家族通知、支援機関・ケース管理、AWS SAM | `mimamori-kun/main` の `62c2263a82812ed93950db0dbd7c3f60b093d196` | `898e6d6` |
| Phase I の版・影響分析・承認付き局所修正 | `mimamori-kun#169`、`codex/surgical-regulatory-rag`、`ec7c2233633ac289939d19481c6ca9aa045b1bca` | `d7f389b` |
| Phase II の時間軸・依存関係・独立検証・文書認可 | `mimamori-kun#170`、`codex/mimamori-phase-ii`、`123f2a902a7d84e823cecd50e1648ff9f08dba5c` | `cca95c5` |
| Phase III の義務抽出・試験検索・永続索引・評価 | `mimamori-kun#171`、`codex/mimamori-phase-iii`、`23e9fd6af97adb86ddbfe044ed60f53fc5c51e3b` | `f26e1c2` |
| 日英README、実デモ画面、運用・研究文書 | Genesis | `1d6135a` |
| ベンチマーク回帰、秘密情報スキャン、Dependabot | Genesis | `6c29fb3` |

#169 → #170 → #171 は積み重ね型として到達性とGit差分を確認し、共通変更は一度だけ取り込んだ。RegTechエンジン、API、メイン画面、Phase III評価のGitツリー／Blobは元の#171と一致。元の非公開履歴を公開先につなげず、監査対象の基盤とPhase別の差分を出典SHA付きの別コミットとした。旧PRや元の作業ツリーを変更していない。

監査時点の統合先にはREADMEのみの `main` と、Case Coreおよびイベント整合性のドラフトPR #1・#2のブランチが存在した。Actionsでは既存のCore contract checksが有効だった。マージや既存ブランチの削除は行っていない。既存Tag・Release・リポジトリRulesetは0件。GitHubのブランチ一覧では `main` は `protected=false`。詳細の保護設定は接続権限によりHTTP 403で取得できなかった。両リポジトリでプロジェクトのLICENSEは見つからなかった。

## 検証

| 検査 | 結果 |
| --- | --- |
| Web / AWS | Web 85件、AWS normalizer 4件成功。既存テストは維持 |
| 型・ビルド・デモ | Node 24.22.3。TypeScriptとNext.js本番ビルド、Chromium E2Eの承認・出力・監査・テナント分離、開発サーバーの2ルートを確認 |
| DB | 使い捨てPostgreSQL 17.12で、キャッシュ、文書権限、版競合、同じ索引を2ワーカーで保存した場合の冪等性を確認 |
| 依存関係 | Web、normalizer、escalatorの本番依存を監査。3件の監査コマンドで脆弱性の報告0件 |
| Phase I再実行 | 合成8ケース。影響検出F1 1.00、未変更セグメント保持率100% |
| Phase II再実行 | 合成F1 0.688、公開F1 0.533、増分と全件30/30一致。文字ベクトル15,120回 → 30回、p95 7.88 → 5.65 ms |
| Phase III再実行 | 新規公開8クエリ×8資料で候補Recall 1.00、最終F1 0.400、既存方式は0.842。全件と保存索引を復元した結果が30/30一致し、p95は全件24.03 ms、復元込み49.06 ms |

GitHub CIでは型・単体・ビルド・Chromium・依存監査・SAM検証と、PostgreSQL移行と、公開履歴の秘密検査を実行する。評価は `node scripts/check-regulatory-benchmarks.mjs` で再現できる。候補と最終判定を分け、公開・合成データと現場データを区別した。ローカル計算の測定値から実務時間や費用の改善を推定していない。 [GitHub CI](https://github.com/Takzin1/Mimamori_Platform/actions/workflows/ci.yml) · [比較評価](BENCHMARK_REPORT_PHASE_III.md)

## 公開前の検査

Gitleaks v8.30.1を公式配布のチェックサムで検証した。元の非公開リポジトリの参照を含む670コミットで、2件の固定値を検知した。値がテスト内だけで使われることをコードで確認し、実認証情報として扱う必要のある検知はなかった。公開側は対象テストの既知の合成値1行に限定して除外を設定した。作業環境に生成されたNext.jsのプレビュー用キーはGitの対象外。公開候補の履歴と、Gitから展開したファイルのみを検査した。

元の本番アプリ・LINEへの固定リンクは環境変数から設定する形に変更した。由来が確定していない画像、元リポジトリの履歴にあったZIP、旧運用手順、元の本番AWSデプロイワークフローは公開候補に含めなかった。評価は合成データと利用条件・抜粋位置を記録した公式資料。介護利用者データ、施設内文書、地域ヒアリング記録は含めていない。既存の公開設定を保持し、OSSライセンスは追加していない。 [セキュリティ報告窓口](SECURITY.md) · [公開評価の出典](evaluation/phase-iii/public-final.json)

## ドキュメントとyomiyasu

日英READMEの主題を制度改定対応へ更新した。従来の安否確認とCase Coreは開発史に残した。日本語README・設計・ロードマップ・操作ガイドは、公式 `nanaism/yomiyasu` 3.5.1（`f0b626fd7f7a4d466e0f6c6abb31dcd282c1164b`）のlint、推敲前後のdiff、最終稿のハッシュ照合を実行した。数字に関する差分は評価の生出力、Git履歴、テスト、著者の記載を照合した。指定のタイトル、制度文書の「版」など意味のある語は保持した。 [日本語README](README.md) · [English README](README.en.md) · [操作ガイド](docs/USER_GUIDE.md)

## GitHubでの運用とリリース

既存Issueを照会して重複がないことを確認し、Milestone 5件とIssue 10件を登録した。Repository DescriptionとTopicsは接続の管理権限不足（GitHub API HTTP 403）で更新できなかった。候補の説明文は「介護・福祉事業者向けの制度改定比較、根拠付き局所修正、承認・監査の研究開発基盤。」。候補のTopicsは `regtech`、`long-term-care`、`document-intelligence`、`rag`、`human-in-the-loop`、`audit-trail`、`nextjs`、`supabase`。 [マイルストーン](https://github.com/Takzin1/Mimamori_Platform/milestones) · [Issues #3–#12](https://github.com/Takzin1/Mimamori_Platform/issues?q=is%3Aissue) · [ロードマップ](ROADMAP.md)

Genesisの候補タグは `v0.1.0-alpha.1`。正式発行は、統合PRの承認、CI、公開資料とライセンス範囲の確認を経て行う。Supabase・Bedrock本番実測、施設の実業務文書に基づく精度、現場の作業時間、定期取得の運用は未検証。次期開発は短い条項参照の取りこぼし、施設文書のラベル、独立検証の精度を優先する。 [リリース候補](docs/release/genesis.md) · [再現手順](docs/USER_GUIDE.md)

## GitHubでの実行結果

- 統合ブランチをPushし、`main` を基点にDraft PR #13を作成した。公開先の `main` と既存ドラフトPR #1・#2は変更していない。 [統合ブランチ](https://github.com/Takzin1/Mimamori_Platform/tree/integration/mimamori-platform-genesis) · [Draft PR #13](https://github.com/Takzin1/Mimamori_Platform/pull/13)
- 検証したリリース候補コードは `de72dfb670853c79cfdb3e1092dc87dde38f2ddb`。GitHub CIで型・テスト・ビルド・依存監査、PostgreSQL、Gitleaksの3ジョブが成功した。公開候補の履歴スキャンと書き出しファイルのスキャンはいずれも検知0件だった。 [GitHub CI 実行結果](https://github.com/Takzin1/Mimamori_Platform/actions/runs/49517626719)
- 同じSHAを指定し、`MimamoriPlatform — Genesis` の `v0.1.0-alpha.1` をプレリリースの下書きとして保存した。正式ReleaseとGitタグは未発行。 [Draft Release](https://github.com/Takzin1/Mimamori_Platform/releases/tag/untagged-30f84cdc050b45293cec)

| yomiyasuで検査した最終稿 | lintの候補数（前 → 後） | 最終稿のハッシュ照合 |
| --- | --- | --- |
| 日本語README | 11 → 8 | 一致 |
| 設計 | 4 → 3 | 一致 |
| ロードマップ | 4 → 3 | 一致 |
| 操作ガイド | 3 → 2 | 一致 |

候補数は読みやすさの点数ではない。「版」と「ロードマップ」は文書の内容とGitHub上の管理項目を正確に指すため残した。READMEに追加したF1、テスト件数、p95は既報とGenesis再実行値を個別に照合した。
