// heat-alert/ui/HeatBanner.tsx
// ③ 警戒レベルに応じて表示するバナーUI（再利用可能なコンポーネント）。
//
// 使い方は2通り：
//   (A) 自分で取得：  <HeatBanner endpoint="/api/heat" />
//   (B) status直渡し：<HeatBanner status={someStatus} />  ← テストや別データ源
//
// 高齢者向け：大きい文字・高コントラスト・短い文。文言は固定（messages.ts）。
// 文言・注記・出典はここでは生成せず、core から受け取るだけ（LLM不使用）。

import React from 'react';
import { useHeat } from './useHeat';
import { DISCLAIMER, ERROR_NOTICE } from '../core/messages';
import type { HeatStatus } from '../core/types';

export interface HeatBannerProps {
  status?: HeatStatus | null; // 直接渡す場合（省略時は endpoint から取得）
  endpoint?: string;          // 取得APIパス（既定 /api/heat）
  intervalMs?: number;        // ポーリング間隔（既定10分）
  showErrorNotice?: boolean;  // 取得失敗時に控えめ表示するか（既定 false=非表示）
  showDisclaimer?: boolean;   // 注記＋出典を出すか（既定 true）
  className?: string;
}

const bannerBase: React.CSSProperties = {
  padding: '16px 18px',
  borderRadius: 14,
  margin: '0 0 16px',
  boxShadow: '0 2px 8px rgba(0,0,0,0.12)',
};

const noticeStyle: React.CSSProperties = {
  padding: '10px 14px',
  borderRadius: 10,
  margin: '0 0 16px',
  background: '#EEE',
  color: '#555',
  fontSize: 14,
};

export function HeatBanner({
  status,
  endpoint = '/api/heat',
  intervalMs = 10 * 60 * 1000,
  showErrorNotice = false,
  showDisclaimer = true,
  className,
}: HeatBannerProps) {
  // status を渡された場合はポーリングしない（hookは常に呼ぶ＝enabledで制御）
  const fetched = useHeat(endpoint, intervalMs, status === undefined);
  const heat = status !== undefined ? status : fetched;

  if (!heat) return null;

  // ④ 取得失敗
  if (heat.error || !heat.available) {
    if (!showErrorNotice) return null;
    return (
      <div role="status" style={noticeStyle} className={className}>
        {ERROR_NOTICE}
      </div>
    );
  }

  // 警戒未満は非表示
  if (!heat.show) return null;

  return (
    <div
      role="alert"
      aria-live="polite"
      className={className}
      style={{ ...bannerBase, background: heat.color, color: heat.textColor }}
    >
      <div style={{ fontSize: 22, fontWeight: 800, lineHeight: 1.3 }}>
        ☀️ {heat.label}
        {heat.wbgt != null && (
          <span style={{ fontSize: 15, fontWeight: 600, marginLeft: 8 }}>
            暑さ指数 {heat.wbgt}
          </span>
        )}
      </div>
      <p style={{ fontSize: 18, lineHeight: 1.5, margin: '6px 0 0' }}>{heat.message}</p>
      {showDisclaimer && (
        <p style={{ fontSize: 12, opacity: 0.85, margin: '8px 0 0', lineHeight: 1.5 }}>
          {DISCLAIMER}　出典: {heat.source}
        </p>
      )}
    </div>
  );
}

export default HeatBanner;
