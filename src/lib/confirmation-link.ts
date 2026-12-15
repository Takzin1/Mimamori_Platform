import { createHmac, timingSafeEqual } from "node:crypto";

const DEFAULT_TTL_SECONDS = 24 * 60 * 60;

function payload(
  seniorUserId: string,
  familyUserId: string,
  expiresAt: number,
  nonce?: string
) {
  const base = `${seniorUserId}\n${familyUserId}\n${expiresAt}`;
  return nonce ? `${base}\n${nonce}` : base;
}

export function signConfirmation(
  seniorUserId: string,
  familyUserId: string,
  expiresAt: number,
  secret: string,
  nonce?: string
): string {
  return createHmac("sha256", secret)
    .update(payload(seniorUserId, familyUserId, expiresAt, nonce))
    .digest("hex");
}

export function createConfirmationSignature(
  seniorUserId: string,
  familyUserId: string,
  secret: string,
  nowMs = Date.now(),
  ttlSeconds = DEFAULT_TTL_SECONDS,
  nonce?: string
) {
  const expiresAt = Math.floor(nowMs / 1000) + ttlSeconds;
  return {
    expiresAt,
    signature: signConfirmation(seniorUserId, familyUserId, expiresAt, secret, nonce),
  };
}

export function verifyConfirmationSignature(
  seniorUserId: string,
  familyUserId: string,
  expiresAt: number,
  signature: string,
  secret: string,
  nowMs = Date.now(),
  nonce?: string
): boolean {
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= Math.floor(nowMs / 1000)) {
    return false;
  }
  if (!/^[a-f0-9]{64}$/i.test(signature)) return false;
  const expected = signConfirmation(seniorUserId, familyUserId, expiresAt, secret, nonce);
  const expectedBytes = Buffer.from(expected, "hex");
  const actualBytes = Buffer.from(signature, "hex");
  return expectedBytes.length === actualBytes.length && timingSafeEqual(expectedBytes, actualBytes);
}
