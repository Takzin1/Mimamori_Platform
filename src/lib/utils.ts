/** 時刻を HH:MM 形式でフォーマット */
export function formatTime(date: string | Date): string {
  const d = new Date(date);
  return d.toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" });
}

/** 日付を「○月○日（曜日）」形式でフォーマット */
export function formatDate(date: string | Date): string {
  const d = new Date(date);
  return d.toLocaleDateString("ja-JP", {
    month: "long",
    day: "numeric",
    weekday: "short",
  });
}

/** 経過時間を「○時間○分前」形式で返す */
export function getElapsedText(ms: number): string {
  if (ms < 0) return "";
  const hours = Math.floor(ms / 3600000);
  const mins = Math.floor((ms % 3600000) / 60000);
  if (hours > 0) return `${hours}時間${mins}分前`;
  if (mins > 0) return `${mins}分前`;
  return "たった今";
}

/** 招待コード生成（6桁英数字） */
export function generateInviteCode(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // 紛らわしい文字を除外
  let code = "";
  for (let i = 0; i < 6; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}
