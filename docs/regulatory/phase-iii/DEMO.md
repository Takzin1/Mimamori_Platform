# Phase III のデモと再現

```bash
npm ci
NEXT_PUBLIC_SUPABASE_URL=https://db.test.invalid \
NEXT_PUBLIC_SUPABASE_ANON_KEY=synthetic-build-only \
SUPABASE_SERVICE_ROLE_KEY=synthetic-build-only REGULATORY_DEMO=true \
npm run dev -- --port 3000
```

1. `http://localhost:3000/regulatory` の「デモを開始」を選ぶ。
2. 「義務と文書の整合性を試算」を押し、原文の根拠、適用条件、確認候補を見る。
3. 「義務・根拠で比較（試験）」を選び、改定前後の義務、候補の抽出理由、保留理由を確認する。「公開資料での評価と失敗例」から公開最終・検証・合成の比較を開く。
4. 「影響を分析」に戻り、直接影響の段落から修正案を作る。独立検証を確認し、承認後に反映する。
5. 改訂済み文書を出力し、「監査証跡」からハッシュを照合する。

デモは架空資料の専用セッション。公開資料の評価画面は実験用の別画面で、デモの架空制度と関係しない。操作計測は既定では無効で、デモでも無効。

```bash
npm run lint
npm test
npm run test:aws
bash scripts/test-regulatory-db.sh
REGULATORY_TEST_URL=http://127.0.0.1:3000 CHROMIUM_PATH=/usr/bin/chromium npm run test:regulatory:e2e
npm run evaluate:regulatory:v3
npm run validate:regulatory:bedrock
```

DB検査はDocker上で使い捨てのPostgreSQL 17を起動する。評価は収録した資料だけを読み、標準出力にJSONを出す。比較明細も更新するには `npm run evaluate:regulatory:v3 -- --save-errors` を使う。実験用の環境変数を付けないBedrock検査はモック。データ出典、公開セットの暫定ラベル、実験の制約は[ベンチマーク報告](../../../BENCHMARK_REPORT_PHASE_III.md)を参照。
