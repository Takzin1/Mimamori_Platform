// heat-alert/core/levels.ts
// ② WBGT 値 → 警戒レベル。
//    判定は定数テーブル＋単純比較のみ。生成AIには一切問い合わせません。

import type { HeatLevel } from './types';

// 高い順に並べ、最初に min を超えたレベルを採用する。
// 目安: 33=特別警戒級 / 31=危険 / 28=厳重警戒 / 25=警戒 / 25未満=非表示
export const THRESHOLDS: ReadonlyArray<{ level: Exclude<HeatLevel, 'none'>; min: number }> = [
  { level: 'extreme', min: 33 },
  { level: 'danger', min: 31 },
  { level: 'severe', min: 28 },
  { level: 'warning', min: 25 },
];

/** WBGT(℃) から警戒レベルを返す純粋関数。 */
export function levelFromWbgt(wbgt: number): HeatLevel {
  for (const t of THRESHOLDS) {
    if (wbgt >= t.min) return t.level;
  }
  return 'none';
}
