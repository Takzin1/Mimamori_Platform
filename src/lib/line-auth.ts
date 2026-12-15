import type { NextApiRequest } from "next";

export class LineAuthError extends Error {
  constructor(public readonly statusCode: 401 | 403 | 503, message: string) {
    super(message);
    this.name = "LineAuthError";
  }
}

function bearerToken(req: NextApiRequest): string {
  const authorization = req.headers.authorization;
  if (!authorization?.startsWith("Bearer ")) {
    throw new LineAuthError(401, "missing_access_token");
  }
  const token = authorization.slice("Bearer ".length).trim();
  if (!token || token.length > 4096) {
    throw new LineAuthError(401, "invalid_access_token");
  }
  return token;
}

async function lineFetch(url: string, init?: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch {
    throw new LineAuthError(503, "line_auth_unavailable");
  } finally {
    clearTimeout(timer);
  }
}

export async function verifyLineUser(req: NextApiRequest): Promise<string> {
  const token = bearerToken(req);
  const verifyResponse = await lineFetch(
    `https://api.line.me/oauth2/v2.1/verify?access_token=${encodeURIComponent(token)}`
  );
  if (!verifyResponse.ok) throw new LineAuthError(401, "invalid_access_token");
  const verified = (await verifyResponse.json()) as {
    client_id?: unknown;
    expires_in?: unknown;
    scope?: unknown;
  };
  const expectedChannelId = process.env.LINE_LOGIN_CHANNEL_ID;
  if (!expectedChannelId) {
    throw new LineAuthError(503, "line_auth_not_configured");
  }
  if (verified.client_id !== expectedChannelId) {
    throw new LineAuthError(403, "wrong_line_channel");
  }
  if (typeof verified.expires_in !== "number" || verified.expires_in <= 0) {
    throw new LineAuthError(401, "expired_access_token");
  }

  const profileResponse = await lineFetch("https://api.line.me/v2/profile", {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!profileResponse.ok) throw new LineAuthError(401, "profile_unavailable");
  const profile = (await profileResponse.json()) as { userId?: unknown };
  if (typeof profile.userId !== "string" || !profile.userId) {
    throw new LineAuthError(401, "profile_missing_user_id");
  }
  return profile.userId;
}


/**
 * Verify the LIFF access token and bind the request to the claimed LINE user.
 * Callers should validate the claimed id's shape before invoking this helper.
 */
export async function verifyLineSubject(
  req: NextApiRequest,
  claimedUserId: string
): Promise<string> {
  const verifiedUserId = await verifyLineUser(req);
  if (verifiedUserId !== claimedUserId) {
    throw new LineAuthError(403, "user_mismatch");
  }
  return verifiedUserId;
}
