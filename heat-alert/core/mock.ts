// heat-alert/core/mock.ts
// テスト用モックデータ。実データが取れない環境でも UI を確認できます。
// 例：/api/heat?mock=danger で「危険」バナーを強制表示（dev時のみ既定で有効）。

import { buildStatus, errorStatus } from './wbgt';
import type { HeatStatus } from './types';

// 各レベルを再現する代表的な WBGT 値（℃）。'error' は取得失敗を再現。
export const MOCK_WBGT: Record<string, number | null> = {
  extreme: 34.2, // 特別警戒級
  danger: 31.5,  // 危険
  severe: 29.0,  // 厳重警戒
  warning: 26.1, // 警戒
  none: 22.0,    // 非表示
  error: null,   // 取得失敗
};

/** キー（'danger' 等）からモックの HeatStatus を返す。未知キーは warning 扱い。 */
export function getMockStatus(key: string): HeatStatus {
  if (key === 'error') return errorStatus();
  const v = MOCK_WBGT[key];
  if (v === null) return errorStatus();
  if (v === undefined) return buildStatus(MOCK_WBGT.warning as number);
  return buildStatus(v);
}
