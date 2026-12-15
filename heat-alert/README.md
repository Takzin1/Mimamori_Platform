# heat-alert — 熱中症アラートバナー（LLM不使用・再利用可能）

環境省「熱中症予防情報サイト」の暑さ指数(WBGT)予測を取得し、しきい値判定して**固定文言**のバナーを表示する独立コンポーネント。見守りくん / NaFT など複数プロダクトに、このフォルダごとコピーして流用できます。

## 実装方針
- **本番ランタイムで LLM / 生成AI API（Claude / OpenAI / Gemini 等）を一切呼びません。** 生成AIは開発支援にのみ使用。本番動作は「WBGT取得 → しきい値判定（if/定数）→ 固定文言表示」だけで完結します。従量課金は発生しません。
- 文言は**固定文言テーブル**（`core/messages.ts`）で一元管理。要約・言い換え・生成はしません。
- データは**公開データ（APIキー不要）**。環境省の都道府県別 予測CSVを取得。
- 取得結果は**サーバー側で10分キャッシュ**（環境省への高頻度アクセスを回避）。
- **取得失敗時はバナー非表示**（既定）、または控えめに「暑さ情報を取得できませんでした」と表示（`showErrorNotice`）。
- 高齢者向けに**短く・高コントラスト・怖すぎない**文言。
- **注意喚起UIであり医療判断ではない**旨を明記。緊急時は119番・家族・近隣への連絡を優先する旨を Q&A に記載。
- **UIロジックは分離**（core＝純ロジック / api＝サーバー / ui＝React）。流用が容易。
- **モックで実データ無しでも動作確認可**。

## ファイル構成
```
heat-alert/
├─ core/                 純ロジック（React/DB/LLM非依存）
│  ├─ types.ts           HeatLevel / HeatStatus 型
│  ├─ levels.ts          ② しきい値テーブル＋ levelFromWbgt()
│  ├─ messages.ts        ⑤ 固定文言テーブル・注記・Q&A・出典
│  ├─ wbgt.ts            ① 取得・解析・ステータス組み立て
│  ├─ mock.ts            テスト用モックデータ
│  └─ index.ts           barrel
├─ api/
│  └─ heat.ts            ④ Next.js API ルート（10分キャッシュ＋失敗fallback＋mock）
└─ ui/
   ├─ useHeat.ts         クライアントフック（ポーリング）
   ├─ HeatBanner.tsx     ③ バナーUI（再利用可能）
   └─ index.ts           barrel
```

## 関数ごとの説明
- **`levelFromWbgt(wbgt)`**（levels.ts）：WBGT(℃)を受け取り `extreme/danger/severe/warning/none` を返す純関数。判定は `THRESHOLDS` 定数のみ。
- **`parseTodayMaxWbgt(csv, point, now?)`**（wbgt.ts）：予測CSV本文から指定地点の「今日の最高WBGT(℃)」を抽出。値は×10で入っているので/10。取れなければ `null`。
- **`fetchWbgtToday(opts)`**（wbgt.ts）：CSVを取得して上記を実行。`fetchImpl`/`now` を差し替えてテスト可能。失敗時 throw。
- **`buildStatus(wbgt, source?, now?)`**（wbgt.ts）：WBGT値→表示用 `HeatStatus`（固定文言を適用）。`none` は `show:false`。
- **`errorStatus(source?, now?)`**（wbgt.ts）：取得失敗を表す `HeatStatus`（`available:false, error:true`）。
- **`getHeatStatus(opts)`**（wbgt.ts）：取得→判定→ステータスまで一括。失敗時は throw せず `errorStatus` を返す。
- **`getMockStatus(key)`**（mock.ts）：`'extreme'|'danger'|'severe'|'warning'|'none'|'error'` から擬似ステータスを返す。
- **`useHeat(endpoint?, intervalMs?, enabled?)`**（useHeat.ts）：APIを定期ポーリングして `HeatStatus|null` を返す。
- **`<HeatBanner />`**（HeatBanner.tsx）：③ バナー本体。`endpoint` で自動取得、または `status` 直渡し。`warning` 以上のみ表示。

## 導入（見守りくん / NaFT 共通、3ステップ）
1. `heat-alert/` をリポジトリにコピー（例：プロジェクト直下）。`pages/api/heat.ts` を作って、パッケージ内ハンドラを**1行で再export**する（こうすると `api/heat.ts` の相対import `../core/...` がそのまま解決される）。
   ```ts
   // pages/api/heat.ts
   export { default } from '../../heat-alert/api/heat';
   ```
2. 環境変数を設定（`.env.local` / Vercel）。
   ```
   WBGT_FORECAST_URL=<本番の都道府県別予測CSVのURL>   # data_service.php で規約同意後に取得
   WBGT_POINT=43241                                  # 横瀬町最寄り=秩父の想定。要確認
   # HEAT_ALLOW_MOCK=1                                # 本番でモックを許可したい時のみ
   ```
   ※ `WBGT_FORECAST_URL` 未設定時は環境省サンプル(過去日付)にフォールバック。
   ※ `WBGT_POINT` は埼玉8地点 `43051 43056 43126 43156 43171 43241 43256 43266` のいずれか。`wbgt_data.php` の地点選択で確定。
3. 画面の先頭にバナーを置く。
   ```tsx
   import { HeatBanner } from '../heat-alert/ui';
   // ...
   <HeatBanner />            {/* 取得失敗時は非表示 */}
   // 控えめ表示にしたい場合: <HeatBanner showErrorNotice />
   ```

## テスト用モックデータ
- API 経由：`GET /api/heat?mock=danger`（`extreme|danger|severe|warning|none|error`）。dev では既定で有効、本番は `HEAT_ALLOW_MOCK=1` の時のみ。
- UI 直接：
  ```tsx
  import { getMockStatus } from '../heat-alert/core';
  <HeatBanner status={getMockStatus('extreme')} />
  ```
- 代表値（`core/mock.ts`）：特別警戒級=34.2 / 危険=31.5 / 厳重警戒=29.0 / 警戒=26.1 / 非表示=22.0 / 失敗=null。

## しきい値の目安
| WBGT | レベル | 表示 |
|---|---|---|
| ≥33 | 特別警戒級 | あり（最大警告） |
| ≥31 | 危険 | あり |
| ≥28 | 厳重警戒 | あり |
| ≥25 | 警戒 | あり |
| <25 | （注意以下） | 原則なし |

## Q&A / 注記（緊急時の優先行動）
- これは熱中症予防の**注意喚起**であり、**医療判断ではありません**。
- 具合が悪いときは**がまんせず、家族や近所の人に連絡**してください。
- **意識がない・けいれん・呼びかけに反応しない等の緊急時は、ためらわず119番**に電話してください。
- 表示の数字は環境省の**暑さ指数(WBGT)予測値**（熱中症危険度の目安）です。

---

## GitHub 公開時に README へ書く注意文（コピペ用）
> **本番ランタイムで生成AI（LLM）APIは使用していません。** 熱中症バナーの判定・文言はすべて固定のしきい値と固定文言で構成され、Claude / OpenAI / Gemini 等のAPIを本番で呼び出すことはありません（LLMは開発時の補助のみ）。
>
> **データ出典：** 環境省「熱中症予防情報サイト」（暑さ指数WBGT予測値）。本ソフトは同サイトの公開データを利用しています。データの再配布・転記時は出典明記が必要です。詳細は環境省の利用規約（https://www.wbgt.env.go.jp/tos.php ）をご確認ください。表示は参考情報であり、アラートの正式発表は環境省の発表が正となります。
>
> **免責：** 本表示は熱中症予防の注意喚起を目的とした情報提供であり、医療上の助言・診断ではありません。体調不良時や緊急時は、医療機関の受診や119番通報など適切な行動を優先してください。本ソフトの利用により生じたいかなる結果についても、提供者は責任を負いません。
>
> **秘密情報の扱い：** APIキー等の秘密情報は `.env`（`.env.local` 等）に分離し、**リポジトリにコミットしないでください**（`.gitignore` に追加）。本コンポーネントが利用する環境省データは公開データで**APIキーは不要**です。`WBGT_FORECAST_URL` / `WBGT_POINT` は秘密情報ではありませんが、運用URLは環境変数管理を推奨します。

### .gitignore（最低限）
```
.env
.env.local
.env.*.local
```
