# 制度改定管理デモ

デモでは架空の点検要領を使う。改定前の保存期間は30日、改定後は60日。業務文書は点検マニュアル、関連チェックリストと、語句が似ている研修記録で構成する。

```bash
npm ci
REGULATORY_DEMO=true \
NEXT_PUBLIC_SUPABASE_URL=https://db.test.invalid \
NEXT_PUBLIC_SUPABASE_ANON_KEY=synthetic-build-only \
SUPABASE_SERVICE_ROLE_KEY=synthetic-build-only \
npm run dev -- --port 3000
```

1. `http://localhost:3000/regulatory` で「デモを開始」。架空の制度文書の新旧版と業務文書3件が登録される。
2. 「影響を分析」を選ぶ。第3条の保存期間と、改定前後の差分を確認する。
3. 点検業務マニュアルの「直接影響」を選ぶ。関連する月次チェックリストは「間接影響」、似た語句を含む研修記録の段落は「要確認」と表示される。
4. 「修正案を作成」を選び、根拠条項と下線・打消し表示を確認する。
5. 確認欄を選び「承認する」。続いて「承認内容を文書に反映」を選ぶ。
6. 「改訂済み文書を出力」。出力Markdownの該当段落に60日、別段落に元の内容があることを確認する。
7. 「監査証跡」から「証跡を確認」し、分析、修正案、承認、反映の記録を確認する。JSONとCSVで保存できる。

デモは30分で失効し、プロセス再起動で初期化される。「終了」後、新しいセッションで再実行できる。

Chromiumでの再現には、起動中のデモに対して次を実行する。

```bash
CHROMIUM_PATH=/usr/bin/chromium REGULATORY_TEST_URL=http://127.0.0.1:3000 npm run test:regulatory:e2e
```
