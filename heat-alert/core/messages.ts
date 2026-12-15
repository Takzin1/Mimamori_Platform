// heat-alert/core/messages.ts
// ⑤ 固定文言テーブル。
//    バナーの文言は「すべてここで管理する固定文言」です。
//    LLM / 生成AI による文言生成・要約・言い換えは行いません（従量課金も発生しません）。
//    文言を変えたいときは、このファイルだけを編集します。

import type { HeatLevel } from './types';

export interface LevelCopy {
  label: string;     // 見出し
  message: string;   // 本文（高齢者向け：短く・読みやすく・怖すぎない）
  color: string;     // 背景色
  textColor: string; // 文字色（コントラスト確保）
}

// レベル別の固定文言。none は表示しないのでテーブルに含めない。
export const LEVEL_COPY: Record<Exclude<HeatLevel, 'none'>, LevelCopy> = {
  extreme: {
    label: '熱中症 特別警戒級',
    message: '非常に危険な暑さです。外出や屋外作業を避け、涼しい場所で過ごしてください。',
    color: '#7A0019',
    textColor: '#ffffff',
  },
  danger: {
    label: '熱中症 危険',
    message: '熱中症リスクが高いです。外出を控え、こまめに水分・塩分を補給してください。',
    color: '#B00020',
    textColor: '#ffffff',
  },
  severe: {
    label: '熱中症 厳重警戒',
    message: '暑さに注意が必要です。長時間の外出や運動を避け、休憩を増やしてください。',
    color: '#E8540B',
    textColor: '#ffffff',
  },
  warning: {
    label: '熱中症 警戒',
    message: 'こまめに水分補給し、無理をせず休憩してください。',
    color: '#E0A000',
    textColor: '#1A1A1A', // 黄系背景には濃い文字でコントラスト確保
  },
};

// 注意喚起であることの明記（医療判断ではない）。
export const DISCLAIMER = 'これは熱中症予防の注意喚起です（医療判断ではありません）。';

// 取得失敗時の控えめな表示文言。
export const ERROR_NOTICE = '暑さ情報を取得できませんでした。';

// 既定の出典表記（環境省データ利用規約で明記が必須）。
export const SOURCE_DEFAULT = '環境省 熱中症予防情報サイト';

// Q&A / 注記。READMEやヘルプ画面、バナー下の「くわしく」などに使う。
// 緊急時の優先行動（119番・家族・近隣）を必ず含めること。
export const FAQ: ReadonlyArray<{ q: string; a: string }> = [
  {
    q: 'これは医療のアドバイスですか？',
    a: 'いいえ。熱中症に気をつけるための注意喚起の表示で、診断や医療判断ではありません。',
  },
  {
    q: '具合が悪くなったら、どうすればいい？',
    a: 'がまんせず、すぐに家族や近所の人に連絡してください。意識がない・けいれん・呼びかけに反応しないなどの緊急時は、ためらわず119番に電話してください。',
  },
  {
    q: '表示されている数字は何ですか？',
    a: '環境省が出している「暑さ指数(WBGT)」の予測値です。気温だけでなく湿度なども考えた、熱中症の危険度の目安です。',
  },
];
