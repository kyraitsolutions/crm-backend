import { createHmac, timingSafeEqual } from "node:crypto";

// The Facebook connect `state`: which workspace the login is for. The callback has no session,
// so the state is signed (HMAC-SHA256) and expires: without it anyone could attach their own
// Facebook (and ad account) to another workspace by editing the ids in the link.

const MAX_AGE_MS = 60 * 60 * 1000; // one hour to finish the Facebook dialog

export type TMetaOAuthState = { accountId: string; organizationId: string };

const sign = (payload: string, secret: string) => createHmac("sha256", `meta-oauth:${secret}`).update(payload).digest("base64url");

export function signMetaState(state: TMetaOAuthState, secret: string, now = Date.now()) {
  const payload = Buffer.from(JSON.stringify({ a: state.accountId, o: state.organizationId, t: now })).toString("base64url");
  return `${payload}.${sign(payload, secret)}`;
}

/** The workspace ids, or null when the state was changed, signed with another key or is too old. */
export function verifyMetaState(value: unknown, secret: string, now = Date.now()): TMetaOAuthState | null {
  const [payload, signature, extra] = String(value ?? "").split(".");
  if (!payload || !signature || extra !== undefined || !secret) return null;
  const expected = Buffer.from(sign(payload, secret));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (typeof data?.a !== "string" || typeof data?.o !== "string" || typeof data?.t !== "number") return null;
    if (now - data.t > MAX_AGE_MS || data.t - now > 60_000) return null;
    return { accountId: data.a, organizationId: data.o };
  } catch {
    return null;
  }
}
