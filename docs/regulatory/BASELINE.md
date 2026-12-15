# Phase 0 実装前監査

対象は `Takzin1/mimamori-kun` の main、`62c2263a82812ed93950db0dbd7c3f60b093d196`。対象チェックアウトに AGENTS.md は見つからなかった。

- Next.js Pages Router / React / TypeScript。UI と API は `src/pages`、Vercel の設定は `vercel.json`。既存の安否確認、家族連携、支援機関、雪害対応を別領域のまま維持する。
- Supabase/PostgreSQL。ベースは `supabase-schema.sql`、追加マイグレーションは `db/`。組織は `mimamori_orgs`。各種業務データとサービスロール限定のRPCがあり、既存の組織キーは共有鍵。
- LIFFのトークン検証と組織キー方式が併存する。本機能では Supabase Auth の個人アカウントと組織所属によって承認者を特定する。
- Bedrock Converse は AWS Lambda の雪害自由記述正規化用。HMAC署名付きAPIとルールベースフォールバックがある。規制文書向けのRAG、索引、文書版管理は見つからなかった。雪害用プロンプトおよび権限を流用しない。
- 既存の組織監査ヘルパーは追記失敗を許容する。文書反映ではデータと証跡を一括コミットする必要がある。
- GitHub Actions は Node 22 の型検査・テスト・ビルド・依存監査、SAM検証、PostgreSQL 17のSQL検証を実行する。AWSデプロイ用の個別ワークフローもある。

## 実装前の実測

Cloud、Node v24.22.3、2026-12-14。既存ロックファイルから `npm ci` を実行。

| コマンド | 結果 |
| --- | --- |
| `npm run lint` | 成功 |
| `npm test` | 50成功 / 0失敗、2.44秒 |
| `npm run test:aws` | 4成功 / 0失敗、0.20秒 |
| `npm run build` | 成功、既存の全ルート生成。DB環境変数に合成のビルド専用値を使用 |

実装前の PostgreSQL 17、SAM、外部サービス結合テストは環境に実行環境・資格情報がなく未実施。
