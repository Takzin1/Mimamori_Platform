# Phase II API

PR #169の [API](../API.md) を引き継ぐ。実組織には `Authorization: Bearer <Supabase access token>` と `X-Regulatory-Org: <組織ID>` が必要。 `POST /api/regulatory` はJSON、最大3MB、応答は `private, no-store`。トークンの検証後、DBに所属と文書ごとの権限を照会する。同一組織・ユーザーの上限はUTCの各分に90認証済み照会。429は `Retry-After: 60` を返す。

## 時間・依存・検証

| 操作 | JSONフィールド | アクセス |
| --- | --- | --- |
| `timeline` | `validOn` は制度日、`knownAt` はISO 8601の記録参照日時。ともに任意 | 所属 |
| `temporal_record` | `versionId, window` | 承認担当者 |
| `analyze` | `before, after, validOn?, knownAt?` | 編集者、承認担当者。取得できる文書を対象にする |
| `simulate` | `pairs: [{before,after}]` を1〜5組、`validOn?, knownAt?` | 所属。応答のみ |
| `dependency` | `input:{from,to,evidence}` | 承認担当者。文書側の両方に `approve` が必要 |
| `verify` | `proposalId` | 対象文書の閲覧権限 |
| `upload`, `propose`, `review/decision:edit` | Phase Iと同形 | 編集者と文書の `edit`。新規登録の作成者には `edit` が付与される |
| `review/approve`, `review/reject`, `review/hold`, `apply`, `rollback`, `output` | Phase Iと同形 | 承認担当者と文書の `approve` |
| `audit` | `format: "json" \| "csv"` | 承認担当者。実組織の出力はチェーンをサーバーで検証した後、メタデータに射影する |

`window` の必須キーは `applicationFrom, applicationUntil, transitionFrom, transitionUntil, evidence`。日付の未知値は `null`。終了日は排他的。経過措置の始期・終期は対で指定する。根拠を確認した日付の補記には `effectiveOn?, promulgationOn?, publicationOn?` を使用する。同じ版への更新は、登録日時付きの新しい記録となる。

依存の端点は `{kind:"document",id,segmentId?}` または `{kind:"clause",id,path}`。条項の `id` は制度文書ID。手入力の辺は `CONFIRMED`、抽出した参照は `EXPLICIT`、類似による候補は `INFERRED`。

Phase IIで作成・編集したアカウントは、権限が後から変わっても同じ案を承認できない。承認後の `apply` は、原本と引用を再抽出・再照合する。 `INDEPENDENT_VERIFICATION_BLOCKED`、 `PRESERVATION_CHECK_FAILED` や `COMPLEX_DOCX_PATCH` が返る場合、別の版は作られない。PDFの `output` はページと位置を持つマスキング済みの確認データを返す。

### 改訂版の署名付きダウンロード

任意の `REGULATORY_DOWNLOAD_SECRET` を32バイト以上で設定し `{action:"download_link",proposalId}` を送ると、60秒後に失効する相対URL、`method:"POST"`、`body:{action:"signed_download"}` を返す。URLの有効性、テナント、ユーザー、成果物ハッシュ、現在の承認権限を受け取り時に照合する。同じ認証ヘッダーが必要。永続公開URLは発行しない。従来の認証済み `output` は引き続き利用できる。

### 公式資料の監視

- `monitor_register` の `input` は `{source:"egov",lawId,scope}` または `{source:"mhlw"|"fee",meta}`。PDFは登録時点でも取得先の許可リストを確認する。
- `monitor_view` は最後の観測、直近の成功日時、次回予定、遅延フラグを返す。
- `monitor_poll` の `watchId` は登録時に返る。不変データの取得、版重複の確認と観測記録を行う。次回予定より前の要求は `WATCH_NOT_DUE`。
- いずれも承認担当者向け。合成デモからの公式監視は無効。

[運用・デモ](DEMO.md) · [設計](ARCHITECTURE.md)

### 増分分析のバックグラウンド実行

`analysis_queue` の `input:{before,after,validOn?,knownAt?}` で分析を予約する。 `analysis_jobs` は現在のアカウントで登録した処理の状態と再試行時刻を返す。 `analysis_job_run` の `jobId` は、期限到来の予約を実行する。予約時の版や文書ACLが変わった場合は `STALE`。一時失敗での再試行は1、2、4分後で最大4試行。版競合で保存できなかった場合は次の照会からやり直す。同一予約は重複登録されない。ワーカーは `npm run poll:regulatory -- index` で、予約したアカウントと同じ認証を使う。
