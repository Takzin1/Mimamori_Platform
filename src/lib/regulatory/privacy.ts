/** Display masking for summary exports. Authoritative evidence is retained for reviewer access. */
export function maskContact(text: string) {
  return text.replace(/((?:利用者氏名|利用者名|入所者氏名|氏名|住所|被保険者番号)[：:]\s*)([^\r\n、。，,;；]+)/g, "$1[個人情報]")
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, "[メールアドレス]")
    .replace(/(?<!\d)0\d{1,4}[-‐―]\d{1,4}[-‐―]\d{3,4}(?!\d)/g, "[電話番号]");
}
