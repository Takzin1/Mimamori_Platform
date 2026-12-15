// heat-alert/api/heat.ts
// Next.js (Pages Router) の API ルート。
//   GET /api/heat            -> 今日の熱中症ステータス(JSON)。バナーが使う。
//   GET /api/heat?mock=danger-> dev時のみ：モックを返す（デモ・動作確認用）。
//
// ・サーバー側で 10分メモリキャッシュ（環境省への高頻度アクセスを避ける）。
// ・④ 取得失敗時は errorStatus を返す（HTTPは200のまま。UI側で控えめ表示/非表示）。
// ・本番ランタイムで LLM / 生成AI API は呼びません。
//
// 流用時（見守りくん / NaFT 等）：このファイルを pages/api/heat.ts に置き、
// 環境変数 WBGT_FORECAST_URL / WBGT_POINT を設定するだけ。

import type { NextApiRequest, NextApiResponse } from 'next';
import { getHeatStatus, errorStatus } from '../core/wbgt';
import { getMockStatus } from '../core/mock';
import type { HeatStatus } from '../core/types';

// 公開データ。未設定時は環境省のサンプル(過去日付)にフォールバック。
// 本番は data_service.php で規約同意後の「利用案内ページ」のURLを設定すること。
const WBGT_FORECAST_URL =
  process.env.WBGT_FORECAST_URL ??
  'https://www.wbgt.env.go.jp/data_service_sample/yohou_saitama.csv';

// 横瀬町最寄り（秩父）の地点番号。要確認（埼玉8地点のいずれか）。
const WBGT_POINT = process.env.WBGT_POINT ?? '43241';

// 本番でモックを誤って出さないためのガード。dev か明示フラグ時のみ許可。
const ALLOW_MOCK =
  process.env.NODE_ENV !== 'production' || process.env.HEAT_ALLOW_MOCK === '1';

const TTL_MS = 10 * 60 * 1000; // ④ キャッシュ 10分
let cache: { at: number; data: HeatStatus } | null = null;

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  // デモ/動作確認用モック
  if (ALLOW_MOCK && typeof req.query.mock === 'string') {
    return res.status(200).json(getMockStatus(req.query.mock));
  }

  // キャッシュヒット
  if (cache && Date.now() - cache.at < TTL_MS) {
    res.setHeader('Cache-Control', 's-maxage=600, stale-while-revalidate=300');
    return res.status(200).json(cache.data);
  }

  try {
    const data = await getHeatStatus({ url: WBGT_FORECAST_URL, point: WBGT_POINT });
    cache = { at: Date.now(), data };
    res.setHeader('Cache-Control', 's-maxage=600, stale-while-revalidate=300');
    return res.status(200).json(data);
  } catch (e) {
    console.error('heat api error', e);
    // ④ 失敗しても 200 で控えめ fallback（古いキャッシュ優先、無ければ errorStatus）
    return res.status(200).json(cache?.data ?? errorStatus());
  }
}
