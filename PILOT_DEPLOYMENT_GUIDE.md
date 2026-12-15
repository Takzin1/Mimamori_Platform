# Phase IV 検証環境の準備と停止

実データを使用する前に、文書の閲覧・編集・承認権限、外部送信、監査の保管と復元、試験参加者への説明を担当者が確認する。今回の実測は合成デモ・ローカルPostgreSQL・公式公開資料で行った。Supabase、Storage、AWS Bedrockの本番同等環境と現場では未実施。

## ローカルで再現

```bash
npm ci
npm ci --prefix aws/normalizer
npm ci --prefix aws/escalator
npm run lint
npm test
npm run test:aws
bash scripts/test-regulatory-db.sh
```

`.env.local` を作り、既存の安否確認やLINE通知の設定は入れない。以下は架空デモ専用。

```dotenv
NEXT_PUBLIC_SUPABASE_URL=https://db.test.invalid
NEXT_PUBLIC_SUPABASE_ANON_KEY=synthetic-build-only
SUPABASE_SERVICE_ROLE_KEY=synthetic-build-only
REGULATORY_DEMO=true
```

```bash
npm run build
npm run start -- --port 3000
```

`/regulatory` の「確認キューのデモ」から、点検記録の保存期間を確認する。短い条項参照は要確認に残る。修正候補を開くと、改定前後、現行の文書、変更する一文字を比較できる。承認後に改訂版を出力し、監査証跡を照合する。Chromium E2Eは次のコマンドで再実行できる。

```bash
CHROMIUM_PATH=/usr/bin/chromium REGULATORY_TEST_URL=http://127.0.0.1:3000 npm run test:regulatory:e2e
```

## 専用の検証環境で確認する順序

1. 合成資料専用のNext.js環境とSupabaseプロジェクトを、旧安否確認と別に作る。旧CronやLINEの認証情報を持ち込まない。クライアント用とサーバー用のキーを別々に注入する。
2. 新規DBでは `scripts/test-regulatory-db.sh` のマイグレーション適用順に従う。既設のGenesis検証DBでは `db/20261217_regulatory_phase_iv.sql` を適用する。旧環境の管理者・一般利用者とは別の合成アカウントと2つの試験テナントで、閲覧・編集・承認の各権限を検査する。
3. 文書本体は現在の実装ではDB内の版データに保存する。Supabase Storageを新設する手順は対象外。アプリ発行の署名付きダウンロードは、短い期限、利用者と組織の拘束、差し替え後の版競合を試す。
4. e-Gov・厚労省の取得元を管理者が登録する。制度監視の実行者は専用の認証情報を使用する。取得日時が古い状態、更新、エラー、再試行を別々に確認する。分析予約が必要な検証環境だけで `REGULATORY_MONITOR_AUTO_QUEUE=true` を設定する。監視ジョブと `npm run poll:regulatory -- index` は分けて運用する。通知はワークスペースの取得状況と確認候補で確認する。
5. Bedrockは既定で無効。明示的に許可された試験だけでモデル、上限、課金範囲を設定し、公開根拠だけの疎通を実行する。秘密を作業ログやGitに出さない。 [公開資料専用の試験](evaluation/phase-iii/bedrock-smoke.ts)
6. 同意を取得できた検証環境で `REGULATORY_REVIEW_METRICS=true` を有効にする。本人が計測を開始した場合のみ、匿名化されたカテゴリ別のJSON・CSVを出力する。研究利用の同意と審査は運用側で確認する。

## バックアップと停止

DBを作る前に、スナップショットまたはテスト用エクスポートの復元手順を準備し、別環境で行数、文書ハッシュ、監査チェーンを照合する。試験中に異常が出た場合は、専用スケジューラと分析ワーカーを止め、任意のBedrock・計測を無効化する。文書の反映を取り消す場合は旧版を新しい版として記録するアプリの取消処理を使う。アプリの配布を戻す場合は、DB変更の互換性を確認して検証済みのGenesisビルドに切り替える。DBの削除・復元は、既存の監査履歴を確認してから検証環境の管理者が実行する。
