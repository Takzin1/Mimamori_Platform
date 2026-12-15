# MimamoriPlatform — 見守りくん

**技術によって、人間の時間を取り戻す。**
Technology for Humanity.

[English](README.en.md) · [デモ操作ガイド](docs/USER_GUIDE.md) · [設計](ARCHITECTURE.md) · [ロードマップ](ROADMAP.md)

## 介護・福祉事業者のための制度改定対応

見守りくんは法令や通知の改定に伴う業務文書の更新を支援します。改定前後の条文を比較し、運営規程、業務マニュアル、重要事項説明書などから確認が必要な箇所を探します。担当者は変更案と根拠を同じ画面で確認でき、独立した検証を経て権限を持つ担当者が承認します。

制度改定への対応では原文の差分を調べ、自事業所への適用を判断し、既存文書から該当箇所を見つける必要があります。見守りくんは確認範囲を絞り、修正を必要な段落に限ることで意図しない変更を避けます。原本、未変更箇所、判断履歴が残るため、後から判断をたどれます。

> Retrieve comprehensively. Rewrite minimally. Verify independently. Preserve evidence.

必要な情報を広く探し、根拠がそろった箇所だけに修正案を示します。修正の検証と最終判断は、それぞれ独立した仕組みと権限を持つ人が担います。

## 操作の流れ

```mermaid
flowchart LR
  A["公式法令・通知の取得"] --> B["版の保存と差分検出"]
  B --> C["業務文書への影響分析"]
  C --> D["必要箇所の修正案"]
  D --> E["根拠と構造の独立検証"]
  E --> F["権限を持つ担当者による承認"]
  F --> G["改訂済み文書と監査証跡"]
```

| 状態 | 内容 |
| --- | --- |
| Layer A／実装済み | e-Gov法令API v2・指定の厚労省公式PDF・ファイル登録、原文保存とSHA-256、条・項・号や附則・別表の構造差分、引用・語句・文字ベクトルを使う影響検索、時間軸、文書の依存関係、適用前の試算 |
| Layer A／実装済み | 段落単位の修正案、複数runにまたがるDOCX修正、未変更構造の保持、文書の版競合・重複反映の防止、文書単位の閲覧・編集・承認、自己承認の拒否、JSON・CSV監査出力 |
| Layer A／試験 | 義務、期限、条件・例外の抽出と意味差分、根拠を使う候補の絞り込み、永続差分索引、文書間整合性の確認候補、同意制の操作計測。従来の影響分析が既定 |
| 今後の検証 | 施設の実業務文書での精度と修正箇所の確認、Supabase・Bedrockの本番接続、実際の作業時間と費用。定期取得には承認済みのスケジューラ設定が必要 |
| Layer B／将来構想 | 自治体別の取得Adapterと規制オーバーレイ、外部API、MCP、介護SaaS連携 |

実稼働環境ではSupabase AuthとPostgreSQLを使う構成です。AWS Bedrockは公開の根拠条文を検査したうえで利用できる任意連携で、合成デモは外部推論を呼びません。旧LINE安否確認、家族通知、支援機関のケース管理、AWS SAMによる雪害支援の構成も保っています。 [設計とディレクトリ構成](ARCHITECTURE.md)

## クイックスタート

Node.js 22以上とnpmを用意してください。合成デモで使うSupabaseの設定値は、起動時の初期化を通すためのダミーです。

```bash
git clone --branch feat/regulatory-workspace-phase-iv https://github.com/Takzin1/Mimamori_Platform.git
cd Mimamori_Platform
npm ci

cat > .env.local <<'ENV'
NEXT_PUBLIC_SUPABASE_URL=https://db.test.invalid
NEXT_PUBLIC_SUPABASE_ANON_KEY=synthetic-build-only
SUPABASE_SERVICE_ROLE_KEY=synthetic-build-only
REGULATORY_DEMO=true
ENV
npm run dev -- --port 3000
```

`http://localhost:3000/regulatory` を開き、「デモを開始」を選びます。架空の点検要領の保存期間を30日から60日に変更する例で、直接影響と間接影響を比較し、修正案を作って承認後に出力できます。「監査証跡」からハッシュの照合と出力ができます。 [デモ操作ガイド](docs/USER_GUIDE.md)

![架空の制度改定を分析した見守りくんの画面](docs/images/regulatory-demo.png)

```bash
npm ci --prefix aws/normalizer
npm ci --prefix aws/escalator
npm run lint
npm test
npm run test:aws
npm run build
```

PostgreSQL 17の移行試験は `bash scripts/test-regulatory-db.sh` で実行できます。本番ビルドとChromiumの試験手順は操作ガイドに記載しています。 [設定例](.env.example) · [デモ操作ガイド](docs/USER_GUIDE.md)

## 比較評価

| フェーズ | 対象 | 結果 |
| --- | --- | --- |
| I | 合成8ケース | 影響検出F1 1.00、未変更セグメント保持率100% |
| II | 合成12ケース・公開8クエリ×8資料 | 合成F1 0.688、公開F1 0.533。増分と全件は30/30試行で一致し、文字ベクトル再計算は15,120回から30回 |
| III | 新規公開8クエリ×8資料、合成10ケース | 公開の候補Recall 1.00、試験方式の最終F1 0.400、同一セットの従来方式は0.842。合成の未変更セグメント保持4/4、未承認の反映0件 |

Phase IIの既報はWeb 77件、AWS 4件が成功し、分析p95は6.50 msから4.42 msでした。Genesisで再実行したPhase IIのp95は全件7.88 ms、増分5.65 msです。Phase IIIでは全件24.03 ms、保存データの復元込み49.06 msでした。公開評価は暫定ラベルを使用し、現場での作業時間は未測定です。 [Phase Iの実装報告](IMPLEMENTATION_REPORT.md) · [Phase II評価](BENCHMARK_REPORT.md) · [Phase III評価](BENCHMARK_REPORT_PHASE_III.md) · [Colab](evaluation/phase-iii/regulatory_v3_colab.ipynb)

### Phase IVの確認キュー（試験）

「確認キューのデモ」では、文書ごとの修正候補・要確認・参考候補を選び、改定前後の制度原文、現行文、修正案を比較できます。短い条項参照は確認対象に残し、修正案は根拠と適用条件が揃う箇所に限ります。

新規公開30組では候補検索Recallが1.00、最終F1が0.667でした。目標の0.85に届かなかったため、従来方式を既定としています。合成4件では未変更箇所をすべて保持し、未承認の反映は0件でした。 [操作ガイド](docs/regulatory/phase-iv/WORKSPACE.md) · [Phase IV評価](BENCHMARK_REPORT_PHASE_IV.md)

## データ保護と承認

テナントと文書の権限はサーバーとDBで確認します。旧版へ向けた反映、同じ修正案の再反映、根拠不足や未承認の反映を拒否します。文書中の命令は資料の一部として扱います。資料からの操作実行や権限変更は許可せず、個人情報や機密文書を外部モデルへ渡す処理は既定で無効です。ローカルのPostgreSQL、合成デモ、モック応答で確認した範囲は報告書に記載しています。 [脆弱性報告](SECURITY.md) · [Phase IIIの検証](SECURITY_REPORT_PHASE_III.md)

## 開発史と研究

| 時期 | Git・公開文書で確認した出来事 |
| --- | --- |
| 2026年6月 | LINEによる安否確認を開始。地域向けに住民・自治体の体験デモを整備 |
| 2026年7月〜11月 | 家族・支援機関への連携、雪害ケース管理、独立したCase Core構想へ展開 |
| 2026年12月 | Phase Iで制度改定差分・局所修正・承認、Phase IIで時間軸・独立検証、Phase IIIで義務抽出・根拠検索・評価を追加 |
| Genesis | 既存アプリとLayer Aを、フェーズごとの由来を追える統合ブランチに整理 |

過去の地域実証や現場ヒアリングは、公開可能な一次記録を確認できた時点で追記します。今後は介護・福祉事業者と文書確認にかかる時間と判断の精度を測り、事業として支援を続ける条件を検証します。そこで得た知見を国内での論文発表、制度と文化の違いを踏まえた国際的な共有、厚生労働省や自治体への政策提言に生かします。 [Case Coreの開発史](docs/history/case-core.md) · [ロードマップ](ROADMAP.md)

### Founder & Project Lead

弓田 隆仁（Takahito Yumita）。福島大学大学院 地域デザイン科学研究科 経済経営専攻。研究領域は生成AIによる意思決定支援、経営学、社会イノベーション、RegTech、技術の社会実装です。

## 利用と参加

本プロジェクトは法令情報の整理、影響箇所の特定、業務文書の更新を支援します。法的助言、制度適合性、監査適合性を保証するものではありません。最終判断と承認は、権限を持つ担当者が行ってください。

リポジトリ全体のライセンスは未設定です。再利用・再配布の範囲は権利者にご確認ください。 [開発への参加](CONTRIBUTING.md) · [引用](CITATION.cff) · [変更履歴](CHANGELOG.md)
