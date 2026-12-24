import { OAuth2Client } from "google-auth-library";

import { HttpError } from "../../utils/http.error.js";
import { adminConfig } from "./admin.config.js";

// Kyra admins sign in with Google only. The dashboard's "Sign in with Google" button (Google
// Identity Services) hands the browser a signed ID token; it is posted to /api/admin/auth/google
// and checked here: Google's signature, expiry, issuer, and that it was made for our client ID.
// No password is ever stored for an admin.

export type GoogleIdentity = {
  /** Google's stable account ID ("sub"). An admin is tied to it on first sign-in. */
  googleId: string;
  email: string;
  emailVerified: boolean;
  name: string;
  picture: string;
  /** Google Workspace domain ("hd"), when the account belongs to one. */
  hostedDomain: string;
};

let client: OAuth2Client | null = null;

const notConfigured = () =>
  new HttpError(503, "Google sign-in is not set up on this server (ADMIN_GOOGLE_CLIENT_ID).", undefined, "ADMIN_GOOGLE_NOT_CONFIGURED");

/** For a local end-to-end run only (see adminConfig.googleTestMode): `e2e:<email>:<googleId>`. */
function testIdentity(credential: string): GoogleIdentity | null {
  const match = /^e2e:([^:\s]+@[^:\s]+):([\w-]+)$/.exec(credential);
  if (!match) return null;
  return { googleId: match[2], email: match[1].toLowerCase(), emailVerified: true, name: "", picture: "", hostedDomain: match[1].split("@")[1] };
}

export async function verifyGoogleCredential(credential: string): Promise<GoogleIdentity> {
  if (adminConfig.googleTestMode) {
    const fake = testIdentity(credential);
    if (fake) return fake;
  }
  const audience = adminConfig.googleClientIds;
  if (!audience.length) throw notConfigured();
  client ??= new OAuth2Client();
  try {
    const ticket = await client.verifyIdToken({ idToken: credential, audience });
    const payload = ticket.getPayload();
    if (!payload?.sub || !payload.email) throw new Error("No account in the Google token");
    return {
      googleId: payload.sub,
      email: payload.email.toLowerCase(),
      emailVerified: payload.email_verified === true,
      name: payload.name || "",
      picture: payload.picture || "",
      hostedDomain: (payload.hd || "").toLowerCase(),
    };
  } catch {
    throw HttpError.unauthorized("Google couldn't confirm this sign-in. Try again.", undefined, "ADMIN_GOOGLE_INVALID");
  }
}
