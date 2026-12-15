# Phase II の再現

## 合成デモ

```bash
npm ci
REGULATORY_DEMO=true NEXT_PUBLIC_SUPABASE_URL=https://db.test.invalid \
NEXT_PUBLIC_SUPABASE_ANON_KEY=synthetic-build-only SUPABASE_SERVICE_ROLE_KEY=synthetic-build-only \
npm run dev -- --port 3000
```

1. `/regulatory` の「デモを開始」から、登録済みの2版と業務文書を開く。
2. 「適用前に試算」を選び、影響・不整合の確認候補、作業時間の仮定を見る。制度上の基準日を変更して施行前の扱いも比較できる。
3. 「影響を分析」で直接・間接影響と根拠を見る。直接影響を選び「修正案を作成」。根拠と構造の独立検証結果を確認する。
4. 承認欄を選択し、承認内容を文書に反映。Markdownの改訂版を出力する。
5. 「監査証跡」で5件のデモイベントの照合を確認する。試算・タイムライン・再検証は原本や承認状態を変えず、デモの業務イベントを追加しない。
6. 「制度の時間軸」で基準日を指定し、施行日カレンダーと旧版・後継版を見る。

ブラウザE2Eは `CHROMIUM_PATH=/usr/bin/chromium REGULATORY_TEST_URL=http://127.0.0.1:3000 npm run test:regulatory:e2e`。デモには実組織のアカウント・資料を入力しない。

## テスト用組織での構成

PR #169のマイグレーションに続いて `db/20261215_regulatory_phase_ii.sql` を適用する。実環境に適用する場合は承認済み変更手順を使う。旧PRから移行した組織では文書権限が既定で空なので、DB管理者が Supabase Auth の実際のユーザーIDを使用して必要な関係を登録する。SQL例のIDは置換する。

```sql
insert into public.regulatory_members (org_id,user_id,role) values
  ('org-id','00000000-0000-0000-0000-000000000001','editor'),
  ('org-id','00000000-0000-0000-0000-000000000002','reviewer');
insert into public.regulatory_document_grants (org_id,user_id,document_id,access) values
  ('org-id','00000000-0000-0000-0000-000000000001','manual-id','edit'),
  ('org-id','00000000-0000-0000-0000-000000000002','manual-id','approve');
```

## 任意の監視スケジューラ

承認担当者が e-Gov法令IDまたは厚労省公式PDFを監視対象に登録する。タイムラインの「公式資料の取得状況」で初回確認や失敗時の再試行日時を確認できる。1時間程度の周期で次のコマンドを呼ぶ場合、専用承認アカウントの短命アクセストークンを、運用側の安全な取得・更新経路から渡す。

```bash
REGULATORY_API_URL=https://your-authorized-environment.example \
REGULATORY_ORG=your-test-org npm run poll:regulatory
```

`REGULATORY_AUTH_TOKEN` は環境から注入する。CLIは期限到来の監視だけを順序実行する。ステータス、取得エラー、次回期限を出力する。公式資料のダウンロードと保管のみを行い、LLMの呼出しや業務文書の承認は行わない。既存環境にスケジュールを設定する変更は含まない。

保存される分析のバックグラウンド実行を試す場合は `analysis_queue` APIでジョブを作成し、そのアカウントで `npm run poll:regulatory -- index` を実行する。改定・文書・ACLの変更によって古くなった予約は、新しい条件で予約し直す。
