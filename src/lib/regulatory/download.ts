import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { id, RegError } from "./model";

const claims = z.object({
  org: id, actor: id, proposalId: id, contentHash: z.string().regex(/^[a-f0-9]{64}$/),
  expiresAt: z.number().int().nonnegative(),
}).strict();
const TTL = 60_000;
type Claims = z.infer<typeof claims>;

export function issueDownload(secret: string, target: Omit<Claims, "expiresAt">, now: number) {
  if (Buffer.byteLength(secret) < 32) throw new RegError(503, "DOWNLOAD_SIGNING_NOT_CONFIGURED");
  const data = Buffer.from(JSON.stringify(claims.parse({ ...target, expiresAt: now + TTL }))).toString("base64url");
  const signature = createHmac("sha256", secret).update(data).digest("base64url");
  return { ticket: data + "." + signature, expiresAt: new Date(now + TTL).toISOString() };
}

export function verifyDownload(secret: string, ticket: string, org: string, actor: string, now: number) {
  const deny = () => new RegError(403, "DOWNLOAD_TICKET_INVALID");
  if (Buffer.byteLength(secret) < 32 || !/^[A-Za-z0-9_-]{1,768}\.[A-Za-z0-9_-]{43}$/.test(ticket)) throw deny();
  const [data, signature] = ticket.split(".");
  const supplied = Buffer.from(signature, "base64url");
  const expected = createHmac("sha256", secret).update(data).digest();
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) throw deny();
  try {
    const target = claims.parse(JSON.parse(Buffer.from(data, "base64url").toString()));
    if (target.org !== org || target.actor !== actor || target.expiresAt <= now || target.expiresAt > now + TTL) throw deny();
    return target;
  } catch {
    throw deny();
  }
}
