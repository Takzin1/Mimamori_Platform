# 制度改定管理 API

`POST /api/regulatory`。JSONリクエスト上限3 MB。実組織へのアクセスには `Authorization: Bearer <Supabase Auth access_token>` と `X-Regulatory-Org: <組織ID>` が必要。すべての応答に `Cache-Control: private, no-store` を付与する。ユーザーとロールはサーバーで決定する。

## リクエスト

| action | 必須のリクエストフィールド | 利用者 |
| --- | --- | --- |
| view | 任意で `runId` | 所属ユーザー |
| egov_revisions | `lawId`。公式履歴一覧から版IDと施行日を取得 | 管理者 |
| ingest | `input` の形式は下記 | 管理者 |
| upload | `input` に `document_id, title, format, jurisdiction, service, content`。初版以降は `expectedVersion` を指定 | 管理者 |
| analyze | `before, after` に同一制度文書の版ID | 所属ユーザー |
| propose | `runId, changeId, segmentId`。設定済み管理者は e-Gov版の組に `assist:"bedrock"` を指定可能 | 所属ユーザー |
| review | `proposalId, decision, reason, decisionHash`。承認は `confirmed:true`、手動編集は `text` | 管理者 |
| apply | `proposalId` | 管理者 |
| rollback | `proposalId, reason` | 管理者 |
| output | `proposalId`。PDFは確認用JSON、他の形式は検証済み改訂版を添付 | 管理者 |
| source | `versionId`。登録時の原本を添付 | 管理者 |
| audit | `format: "json"\|"csv"`。ハッシュ検証済みの証跡を添付 | 管理者 |

`decision` は `approve, reject, hold, edit`。修正案ハッシュ `decisionHash` は直前の `view` から取得する。版競合の際は `view` で現在の版と分析結果を再確認する。PDF確認出力はページ番号とオフセットを含む。

### ingest の input

- e-Gov。 `{adapter:"egov", revision:"<法令履歴ID>", scope:{jurisdiction:"全国", services:["通所介護"], conditions:""}}`。法令IDだけを指定して最新版を取得する使い方は採用していない。
- 厚労省PDF。 `{adapter:"mhlw", meta:{...}}`。報酬資料は `adapter:"fee"`。公式サイトのHTTPS直リンクを `meta.source_url` に指定する。許可ホストは `www.mhlw.go.jp`。パスは `/content/`、`/stf/` または `/file/` 配下のPDF。
- ファイル登録。 `{adapter:"upload", source:"upload", meta:{...}, format:"txt", content:"<Base64>"}`。 `source` は `upload, mhlw, fee, municipal`。保存済みファイルは最大1.5 MB、形式は `docx, pdf, txt, md`。
- `meta` は `document_id, version_id, title, document_type, scope` が必須。 `source_url, law_number, effective_date, promulgation_date, publication_date` は省略または `null` が可能。日付形式はYYYY-MM-DD。 `scope` は `jurisdiction, services, conditions` で構成する。

### 応答

`view` は文書・版のメタデータ、文字列の検索スコア、根拠、適用区分、修正案、グラフを返す。分析結果は歴史的な版を参照する。更新系の成功は処理詳細をJSONで返す。エラーは `{"error":"CODE"}` が基本。適用時の版競合では監査された `status:"CONFLICT"` と競合した版を409で返す。

| HTTP | 例 |
| --- | --- |
| 400 | `INVALID_INPUT`, `REVERSED_VERSIONS`, `HUMAN_CONFIRMATION_REQUIRED` |
| 401 / 403 | `AUTH_REQUIRED`, `ORG_MEMBERSHIP_REQUIRED`, `REVIEWER_REQUIRED` |
| 404 | `NOT_FOUND`。対象組織外のIDも同様 |
| 409 | `APPROVAL_REQUIRED`, `PROPOSAL_VERSION_CONFLICT`, `CONCURRENT_UPDATE_RETRY`, `AUDIT_CHAIN_INVALID` |
| 422 | `COMPLEX_DOCX_PATCH`, `PDF_TEXT_LAYER_REQUIRED`, `WORKSPACE_QUOTA` |
| 502 / 503 | `SOURCE_UNAVAILABLE`, `EGOV_REVISION_MISMATCH`, `STORAGE_UNAVAILABLE` |

## デモAPI

`REGULATORY_DEMO=true` の環境でのみ、`demo_start` が無認証で合成データのセッションを作成する。後続は発行されたセッショントークンと `X-Regulatory-Demo: 1` を使う。有効期間は30分。デモの原本登録や自由記載の編集は制限される。実組織とは認証情報・保存先が別。
