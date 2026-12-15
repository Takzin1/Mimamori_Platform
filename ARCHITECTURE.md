# MimamoriPlatformの構成

## 版と根拠を追跡する

制度の原文は上書きせず、版ごとに保存します。取得元、原文のハッシュ、条項と文書内位置が判断の根拠です。制度が適用される時点とシステムが把握していた時点を区別し、適用条件が不足する場合は確認待ちにします。影響分析には文字と語句による照合、条文参照、深さを制限した依存関係の探索を使います。

| 構成 | 実装場所と責務 |
| --- | --- |
| Next.js Pages Router / React / TypeScript | `src/pages/regulatory.tsx` と `src/components/regulatory/`。影響と根拠、改訂案、承認、監査の画面 |
| API | `src/pages/api/regulatory/index.ts`。認証済み主体の権限と文書の版を検査し、分析・試算・反映・監査を提供 |
| 分析とパッチ | `src/lib/regulatory/`。取得、文書の解析、時間軸、影響検索、独立検証、局所反映 |
| PostgreSQL / Supabase | `supabase-schema.sql` と `db/`。Auth、組織および文書権限、原文の版、監査証跡、永続索引の保存 |
| AWS、LINE、Vercel | `aws/` は旧アプリの雪害支援のSAM。Bedrockを使う任意の検査は公開根拠に限定。LINEの安否通知は旧アプリ。Vercel設定には旧アプリのcron定義を保持 |
| 評価と再現 | `tests/`、`evaluation/`。合成デモや回帰試験、出典付き公開評価、Colab |

## 書き換えと停止条件

```mermaid
flowchart TB
  O["公式原文・版・根拠"] --> S["構造差分と適用条件"]
  D["文書の最新版と閲覧権限"] --> S
  S --> R["根拠付きの局所修正案"]
  R --> V["原文と未変更構造を独立検証"]
  V --> A["別の権限を持つ担当者が承認"]
  A --> C["最新版を再確認して反映"]
  C --> E["改訂版・監査ハッシュ"]
```

DOCXは安全に置換できる段落と書式runに対応します。保護、電子署名、複雑なフィールドなどを検出した場合は手動確認が必要です。PDFは原本を保ったまま、位置付きの確認結果を出せます。Phase IIIの索引を復元できない場合は原文から再計算します。

合成デモはメモリ内の架空データで動作します。GitHub CIはローカルのPostgreSQL、Chromium、合成環境変数を使います。このリポジトリから本番Supabase・AWS・LINEの設定を変更する手順はありません。

Layer Bは将来の構想です。国と自治体の基準がどう適用されるかは、上下関係だけで決めず、委任、例外、経過措置を確認します。 [Phase I API](docs/regulatory/API.md) · [Phase IIの設計](docs/regulatory/phase-ii/ARCHITECTURE.md) · [Phase IIIのAPI](docs/regulatory/phase-iii/ARCHITECTURE.md)


## Phase IVの根拠と文字範囲

確認キューは従来方式の候補を引き継ぎ、義務構造化と短い条項参照から得た候補を加えます。修正候補、要確認、参考に分け、順位が低いだけで明示参照を失わないようにします。文書を修正するには、一意な旧条文引用、条項参照、現在の適用条件と人による承認が必要です。

修正範囲は元の段落内のUTF-16座標として管理します。適用時には結合文字の境界、文書全体と範囲のハッシュを検証します。候補の確認状態と監査証跡はPostgreSQLで同じ処理として保存します。差分索引のメモリ再利用は、テナント・利用者・権限ごとに範囲を制限します。 [APIと操作](docs/regulatory/phase-iv/WORKSPACE.md)
