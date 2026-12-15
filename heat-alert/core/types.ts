// heat-alert/core/types.ts
// 本番ランタイムで LLM / 生成AI API は一切使いません。型定義のみ。

export type HeatLevel =
  | 'none'     // WBGT < 25：原則バナー非表示
  | 'warning'  // >= 25 警戒
  | 'severe'   // >= 28 厳重警戒
  | 'danger'   // >= 31 危険
  | 'extreme'; // >= 33 特別警戒級

export interface HeatStatus {
  available: boolean;      // データ取得に成功したか
  wbgt: number | null;     // 今日の最高暑さ指数(予測, ℃)
  level: HeatLevel;
  show: boolean;           // バナーを表示すべきか（warning 以上で true）
  label: string;           // 表示見出し（固定文言テーブル由来）
  message: string;         // 本文（固定文言テーブル由来。LLM生成ではない）
  color: string;           // 背景色
  textColor: string;       // 文字色
  source: string;          // 出典表記
  date: string;            // 対象日 YYYYMMDD(JST)
  error?: boolean;         // 取得失敗フラグ
}
