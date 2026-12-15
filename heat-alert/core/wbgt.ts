// heat-alert/core/wbgt.ts
// ① WBGT 値を取得する関数群（取得＋解析＋ステータス組み立て）。
//    - React にも DB にも依存しない純ロジック（サーバー/テストから呼べる）。
//    - 本番ランタイムで LLM / 生成AI API は一切呼びません。
//
//    データ源：環境省「熱中症予防情報サイト」電子情報提供サービスの
//    都道府県別 予測CSV（例 yohou_saitama.csv）。公開データでAPIキー不要。
//    （本番URLは利用規約同意後の「利用案内ページ」で確認。出典明記が必須。）

import { levelFromWbgt } from './levels';
import { LEVEL_COPY, SOURCE_DEFAULT } from './messages';
import type { HeatStatus } from './types';

export interface FetchOptions {
  url: string;                 // 都道府県別予測CSVのURL
  point: string;              // 地点番号（例：秩父）
  source?: string;            // 出典表記（既定：環境省）
  now?: Date;                 // テスト用に現在時刻を差し替え可能
  fetchImpl?: typeof fetch;   // テスト用に fetch を差し替え可能
}

/** JST の当日を YYYYMMDD で返す。 */
export function jstYmd(d: Date = new Date()): string {
  const jst = new Date(d.getTime() + 9 * 3600 * 1000);
  return (
    jst.getUTCFullYear().toString() +
    String(jst.getUTCMonth() + 1).padStart(2, '0') +
    String(jst.getUTCDate()).padStart(2, '0')
  );
}

/**
 * 予測CSV本文から、指定地点の「今日の最高WBGT(℃)」を取り出す。
 * CSV仕様：1行目は先頭2列が空、3列目以降が対象時刻 YYYYMMDDHH。
 *          2行目以降は 1列目=地点番号 / 2列目=作成時刻 / 3列目以降=予測値(×10)。
 * 取得できなければ null。
 */
export function parseTodayMaxWbgt(csv: string, point: string, now: Date = new Date()): number | null {
  const lines = csv.trim().split('\n').filter(Boolean);
  if (lines.length < 2) return null;

  const header = lines[0].split(',');
  const row = lines
    .slice(1)
    .map((l) => l.split(','))
    .find((c) => c[0].trim() === point);
  if (!row) return null;

  const today = jstYmd(now);
  let maxRaw = -1;

  // 今日(JST)に該当する列の最大値
  for (let i = 2; i < header.length; i++) {
    if ((header[i] ?? '').trim().slice(0, 8) !== today) continue;
    const v = parseInt((row[i] ?? '').trim(), 10);
    if (!Number.isNaN(v)) maxRaw = Math.max(maxRaw, v);
  }
  // 今日の列が無い場合（早朝で未生成等）はCSV内の全予測の最大で代替
  if (maxRaw < 0) {
    for (let i = 2; i < row.length; i++) {
      const v = parseInt((row[i] ?? '').trim(), 10);
      if (!Number.isNaN(v)) maxRaw = Math.max(maxRaw, v);
    }
  }
  if (maxRaw < 0) return null;
  return maxRaw / 10; // 値は10で割って使う（例 312 -> 31.2）
}

/** CSVを取得し、今日の最高WBGT(℃)を返す。失敗時は throw。 */
export async function fetchWbgtToday(opts: FetchOptions): Promise<number | null> {
  const f = opts.fetchImpl ?? fetch;
  const res = await f(opts.url, { headers: { 'User-Agent': 'heat-alert/1.0' } });
  if (!res.ok) throw new Error(`WBGT fetch failed: ${res.status}`);
  const text = await res.text();
  return parseTodayMaxWbgt(text, opts.point, opts.now);
}

/** WBGT(℃) → 表示用 HeatStatus（固定文言テーブルを適用）。 */
export function buildStatus(
  wbgt: number | null,
  source: string = SOURCE_DEFAULT,
  now: Date = new Date()
): HeatStatus {
  const date = jstYmd(now);
  if (wbgt == null) return errorStatus(source, now);

  const level = levelFromWbgt(wbgt);
  if (level === 'none') {
    return { available: true, wbgt, level, show: false, label: '', message: '',
      color: '', textColor: '', source, date };
  }
  const c = LEVEL_COPY[level];
  return { available: true, wbgt, level, show: true, label: c.label, message: c.message,
    color: c.color, textColor: c.textColor, source, date };
}

/** 取得失敗を表す HeatStatus（バナー側で非表示 or 控えめ表示に使う）。 */
export function errorStatus(source: string = SOURCE_DEFAULT, now: Date = new Date()): HeatStatus {
  return { available: false, wbgt: null, level: 'none', show: false, label: '', message: '',
    color: '', textColor: '', source, date: jstYmd(now), error: true };
}

/** 取得→判定→ステータスまで一括。失敗時は errorStatus を返す（throwしない）。 */
export async function getHeatStatus(opts: FetchOptions): Promise<HeatStatus> {
  try {
    const wbgt = await fetchWbgtToday(opts);
    return buildStatus(wbgt, opts.source, opts.now);
  } catch {
    return errorStatus(opts.source, opts.now);
  }
}
