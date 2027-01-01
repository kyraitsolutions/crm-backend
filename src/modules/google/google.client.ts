import { config } from "../../config/index.js";
import { HttpError } from "../../utils/http.error.js";
import logger from "../../utils/logger.js";

/**
 * Google sign-in for Channels › Google (OAuth 2.0 web flow, offline access so Kyra keeps a refresh
 * token). Each Google product is asked for only when the workspace switches it on ("incremental
 * authorization": include_granted_scopes keeps what was granted before).
 *
 * Env: GOOGLE_INTEGRATION_CLIENT_ID, GOOGLE_INTEGRATION_CLIENT_SECRET (the "Kyra AI CRM" web client;
 *      fall back to GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET, the sign-in client),
 *      GOOGLE_INTEGRATION_REDIRECT_URI (default <BACKEND_URL>/api/public/google/callback; must be
 *      listed under the client's Authorised redirect URIs),
 *      GOOGLE_ADS_DEVELOPER_TOKEN (Google Ads API reports; later phase).
 */

const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo";
const SCOPE_BASE = "https://www.googleapis.com/auth/";

/** What a workspace can switch on, and the Google permissions each one needs. */
export const GOOGLE_PRODUCTS = {
  ads: { label: "Google Ads", scopes: [`${SCOPE_BASE}adwords`, `${SCOPE_BASE}datamanager`] },
  analytics: { label: "Google Analytics", scopes: [`${SCOPE_BASE}analytics.readonly`] },
  searchConsole: { label: "Search Console", scopes: [`${SCOPE_BASE}webmasters.readonly`] },
  businessProfile: { label: "Business Profile", scopes: [`${SCOPE_BASE}business.manage`] },
  tagManager: { label: "Tag Manager", scopes: [`${SCOPE_BASE}tagmanager.readonly`] },
} as const;

export type TGoogleProduct = keyof typeof GOOGLE_PRODUCTS;
export const GOOGLE_PRODUCT_KEYS = Object.keys(GOOGLE_PRODUCTS) as TGoogleProduct[];
const IDENTITY_SCOPES = ["openid", "email", "profile"];

export const isGoogleProduct = (value: unknown): value is TGoogleProduct => typeof value === "string" && value in GOOGLE_PRODUCTS;

/** The products whose every scope Google granted. */
export function grantedProducts(scopes: string[]): TGoogleProduct[] {
  const granted = new Set(scopes);
  return GOOGLE_PRODUCT_KEYS.filter((key) => GOOGLE_PRODUCTS[key].scopes.every((scope) => granted.has(scope)));
}

/** Identity scopes plus each product's, once each. */
export function scopesFor(products: TGoogleProduct[]) {
  return [...new Set([...IDENTITY_SCOPES, ...products.flatMap((key) => GOOGLE_PRODUCTS[key].scopes)])];
}

export const googleConfig = {
  get clientId() {
    return (process.env.GOOGLE_INTEGRATION_CLIENT_ID || config.google.clientId || "").trim();
  },
  get clientSecret() {
    return (process.env.GOOGLE_INTEGRATION_CLIENT_SECRET || config.google.clientSecret || "").trim();
  },
  get redirectUri() {
    const fromEnv = (process.env.GOOGLE_INTEGRATION_REDIRECT_URI || "").trim();
    if (fromEnv) return fromEnv;
    return `${String(config.url.backendUrl || "").replace(/\/+$/, "")}/api/public/google/callback`;
  },
  get adsDeveloperToken() {
    return (process.env.GOOGLE_ADS_DEVELOPER_TOKEN || "").trim();
  },
  get configured() {
    return Boolean(this.clientId && this.clientSecret);
  },
};

export function assertGoogleConfigured() {
  if (!googleConfig.configured) {
    throw new HttpError(503, "Google isn't set up on this server yet. Ask Kyra to add the Google app keys.", undefined, "GOOGLE_NOT_CONFIGURED");
  }
}

/**
 * Google's consent page. prompt=consent makes Google send a refresh token every time (it only does
 * on the first consent otherwise); login_hint skips the account chooser on a reconnect.
 */
export function authorizeUrl(state: string, products: TGoogleProduct[], loginHint?: string) {
  const params = new URLSearchParams({
    client_id: googleConfig.clientId,
    redirect_uri: googleConfig.redirectUri,
    response_type: "code",
    scope: scopesFor(products).join(" "),
    access_type: "offline",
    include_granted_scopes: "true",
    prompt: "consent",
    state,
  });
  if (loginHint) params.set("login_hint", loginHint);
  return `${AUTH_URL}?${params.toString()}`;
}

export type TGoogleTokens = {
  accessToken: string;
  expiresIn: number;
  refreshToken?: string;
  scopes: string[];
};

async function tokenRequest(body: Record<string, string>, failure: string): Promise<TGoogleTokens> {
  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ ...body, client_id: googleConfig.clientId, client_secret: googleConfig.clientSecret }).toString(),
    signal: AbortSignal.timeout(15_000),
  });
  const data = (await response.json().catch(() => ({}))) as Record<string, any>;
  if (!response.ok || !data.access_token) {
    logger.warn("GOOGLE_TOKEN_FAILED", { status: response.status, error: data.error, description: data.error_description });
    // invalid_grant: the person removed Kyra's access in their Google account, or it lapsed.
    // 409, never 401: the dashboard signs the user out of Kyra on any 401.
    if (data.error === "invalid_grant") {
      throw HttpError.conflict("Google signed Kyra out of this account. Reconnect Google in Channels › Google.", undefined, "GOOGLE_RECONNECT");
    }
    throw HttpError.badRequest(failure, undefined, "GOOGLE_TOKEN_FAILED");
  }
  return {
    accessToken: String(data.access_token),
    expiresIn: Number(data.expires_in || 0),
    refreshToken: data.refresh_token ? String(data.refresh_token) : undefined,
    scopes: String(data.scope || "").split(/\s+/).filter(Boolean),
  };
}

export const exchangeCode = (code: string) =>
  tokenRequest({ grant_type: "authorization_code", code, redirect_uri: googleConfig.redirectUri }, "Google didn't accept the sign-in. Try connecting again.");

export const refreshAccessToken = (refreshToken: string) =>
  tokenRequest({ grant_type: "refresh_token", refresh_token: refreshToken }, "Couldn't reach Google just now. Try again in a minute.");

/** The signed-in Google account (OpenID Connect userinfo). */
export async function fetchGoogleUser(accessToken: string) {
  const response = await fetch(USERINFO_URL, { headers: { Authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(15_000) });
  const data = (await response.json().catch(() => ({}))) as Record<string, any>;
  if (!response.ok || !data.sub) throw HttpError.badRequest("Couldn't read your Google account. Try connecting again.", undefined, "GOOGLE_PROFILE_FAILED");
  return {
    id: String(data.sub),
    name: String(data.name || data.email || "Google account"),
    email: String(data.email || ""),
    picture: String(data.picture || ""),
  };
}

/** Removes Kyra's access from the Google account. Best effort: a failure never blocks disconnecting. */
export async function revokeToken(token: string) {
  try {
    await fetch(REVOKE_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token }).toString(),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (error) {
    logger.warn("GOOGLE_REVOKE_FAILED", { error: (error as Error).message });
  }
}
