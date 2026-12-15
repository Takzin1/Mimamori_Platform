import { timingSafeEqual } from "node:crypto";

/**
 * Compare server-side secrets without data-dependent early equality.
 * Length is still observable to the local process, but contents are not compared with ===.
 */
export function secretMatches(value: unknown, expected: string): boolean {
  if (typeof value !== "string" || !expected) return false;
  const supplied = Buffer.from(value);
  const configured = Buffer.from(expected);
  return supplied.length === configured.length && timingSafeEqual(supplied, configured);
}

export function isPlaceholderSecret(value: string): boolean {
  const normalized = value.trim().toUpperCase();
  return (
    normalized.startsWith("CHANGE-ME") ||
    normalized.includes("YOUR_") ||
    normalized.includes("YOUR-") ||
    normalized.includes("入力")
  );
}
