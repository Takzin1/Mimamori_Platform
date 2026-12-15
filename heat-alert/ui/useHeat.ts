// heat-alert/ui/useHeat.ts
// クライアント側フック。/api/heat を一定間隔でポーリングして HeatStatus を返す。
// status を外から直接渡す使い方のときは enabled=false で停止できる。

import { useEffect, useState } from 'react';
import type { HeatStatus } from '../core/types';

export function useHeat(
  endpoint: string = '/api/heat',
  intervalMs: number = 10 * 60 * 1000, // 10分
  enabled: boolean = true
): HeatStatus | null {
  const [heat, setHeat] = useState<HeatStatus | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const poll = async () => {
      try {
        const r = await fetch(endpoint);
        const j = (await r.json()) as HeatStatus;
        if (alive) setHeat(j);
      } catch {
        /* 失敗時は前回値を維持。UI側で控えめ表示/非表示を判断 */
      }
    };
    poll();
    const t = setInterval(poll, intervalMs);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [endpoint, intervalMs, enabled]);

  return heat;
}
