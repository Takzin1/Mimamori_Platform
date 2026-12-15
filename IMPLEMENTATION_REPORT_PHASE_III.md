# 見守りくん Phase III 実装報告

Draft PR #169 → #170 → Phase III独立ブランチ `codex/mimamori-phase-iii`。起点の #170 は `123f2a902a7d84e823cecd50e1648ff9f08dba5c`。既存PRのマージと本番への反映は行っていない。[基準の実測](docs/regulatory/phase-iii/BASELINE.md)

| 実装状態 | 項目 |
| --- | --- |
| 実装済み | 失敗分析と比較画面、根拠範囲付き義務抽出、義務単位の改定差分、検索経路と確認理由の表示、出典付き用語辞書、読み取り専用試算、同じ条件で比較する文書間不整合検出、永続差分索引、同意制の操作計測、固定データでのA–H比較 |
| 試験モード | 検索と根拠判定のPhase III統合方式。最終公開セットで既存方式のF1を下回ったため、利用者が明示して選択する |
| 部分実装 | 義務と文書の関係グラフは参照と抽出の来歴を持つ読み取りモデル。複雑な複合条件・表・否定の義務は要確認。モデル埋め込みは検証付き入力インターフェースまで。確認計測は本人の集計まで |
| モック | Bedrockの成功・応答不正・根拠不一致・タイムアウト |
| 未実装・未測定 | Cross-encoder実接続、人手による関係確認の編集画面、永続索引の単独バックグラウンド回収、施設文書を含む公開ゴールドと実務者の確認、公開資料の修正精度と現場の所要時間。Supabase・Bedrockの本番実測および個人情報を含む運用は範囲外 |

## ファイルと設計

| 範囲 | 主なファイル |
| --- | --- |
| 抽出、分類、検索 | `src/lib/regulatory/{obligations,semantic-diff,terminology,retrieval}.ts` |
| グラフ、時点付き試算、整合性 | `src/lib/regulatory/{knowledge,twin,consistency}.ts` |
| 認可済み索引、同意制計測 | `src/lib/regulatory/{persistent-index,telemetry}.ts`、`db/20261216_regulatory_phase_iii.sql` |
| 既存フローとの接続 | `src/lib/regulatory/{analysis,workflow,bedrock,views,jobs,model}.ts`、`src/pages/api/regulatory/index.ts` |
| 画面 | `src/pages/{regulatory,regulatory-errors}.tsx`、`src/components/regulatory/ObligationPanel.tsx` |
| テスト、計測、再現 | `tests/regulatory-phase-iii.test.ts`、`tests/e2e/regulatory.mjs`、`scripts/test-regulatory-db.sh`、`evaluation/phase-iii/`、`.github/workflows/ci.yml` |

制度上の時点・取得時点を持つPhase IIのモデルと既存の承認・反映処理を再利用した。義務抽出は引用範囲、数量の単位、期限、根拠源を原文と照合する。確定できない適用条件、原文にない値、近さだけの候補は確認待ちとなる。永続索引は最新文書版に同期する再構築可能な派生データで、改定差分、検索方針と適用条件ごとの順位判定は毎回算出する。[構成図とAPI](docs/regulatory/phase-iii/ARCHITECTURE.md)

## 検証

開始時にWeb 77件、AWS 4件、Chromium E2E、PostgreSQL 17.12、Phase IIの評価を再現した。Phase IIIの試験ではWeb 85件、AWS 4件、Chromiumでの承認・出力・監査・試算・失敗比較、PostgreSQLでのテナント分離・旧版競合・並行保存・同意を検証した。必要な変更のみが反映されるDOCXの複数run試験も維持した。

公開の探索候補Recall 1.00、最終F1 .400。比較対象の既存方式は .842。合成最終はF1 1.00、未変更保持4/4、未承認の反映0。増分と全件の結果は30/30で一致し、文字ベクトル計算15,120回→30回。小規模なローカル計測では索引復元の処理時間が増えた。[比較評価](BENCHMARK_REPORT_PHASE_III.md) · [失敗分析](ERROR_ANALYSIS_REPORT.md) · [セキュリティ](SECURITY_REPORT_PHASE_III.md)

次の検証では、通知と業務文書を横断する確認ラベルを実務者二者で付け、略記・表・条件の見落としを検証する。同時に、実認証情報と別環境が利用できる時点でSupabaseとBedrockの疎通・費用測定を行う。操作時間の短縮は同意を得た現場試験まで保留する。[デモ・再現手順](docs/regulatory/phase-iii/DEMO.md)
