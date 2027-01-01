import jwt from "jsonwebtoken";
import mongoose from "mongoose";

import { config } from "../../config/index.js";
import { AccountModel } from "../../models/accounts.model.js";
import { HttpError } from "../../utils/http.error.js";
import logger from "../../utils/logger.js";
import { SecretBox } from "../../utils/secret-box.util.js";
import {
  assertGoogleConfigured,
  authorizeUrl,
  exchangeCode,
  fetchGoogleUser,
  GOOGLE_PRODUCT_KEYS,
  GOOGLE_PRODUCTS,
  googleConfig,
  grantedProducts,
  isGoogleProduct,
  refreshAccessToken,
  revokeToken,
  type TGoogleProduct,
  type TGoogleTokens,
} from "./google.client.js";
import { GoogleSettingsModel, type TGoogleSettings, type TStoredGoogleConnection } from "./models/google-settings.model.js";

// Channels › Google › Connection: one Google account per workspace. Each product (Ads, Analytics,
// Search Console, Business Profile, Tag Manager) is allowed separately, so the consent page only
// asks for what the workspace uses. Tokens are sealed and never leave the server.

export const GOOGLE_TOKEN_PURPOSE = "google-token";
const STATE_AUDIENCE = "kyra-google-connect";
const STATE_TTL = "15m";

type TStateClaims = { a?: string; o?: string; u?: string };

export async function googleSettingsOf(accountId: string) {
  return GoogleSettingsModel.findOne({ accountId }).lean<TGoogleSettings>();
}

/** What the dashboard shows: never the tokens. */
export function googleStatusDto(settings: Pick<TGoogleSettings, "connection"> | null) {
  const connection = settings?.connection;
  const granted = connection ? grantedProducts(connection.scopes ?? []) : [];
  return {
    configured: googleConfig.configured,
    connected: Boolean(connection?.refreshToken),
    account: connection ? { email: connection.email, name: connection.name, picture: connection.picture } : null,
    connectedAt: connection?.connectedAt ?? null,
    products: GOOGLE_PRODUCT_KEYS.map((key) => ({ key, label: GOOGLE_PRODUCTS[key].label, granted: granted.includes(key) })),
  };
}

export type TGoogleStatus = ReturnType<typeof googleStatusDto>;

/** Products from the request body: unknown names are refused, none means "keep what's granted". */
export function parseProducts(value: unknown): TGoogleProduct[] {
  if (value === undefined || value === null) return [];
  const list = Array.isArray(value) ? value : [value];
  const bad = list.filter((item) => !isGoogleProduct(item));
  if (bad.length) throw HttpError.badRequest("Pick Google products from the list.", { fields: { products: "Unknown product." } }, "GOOGLE_PRODUCT_INVALID");
  return [...new Set(list as TGoogleProduct[])];
}

const expired = (date?: Date | null) => !date || new Date(date).getTime() <= Date.now() + 60_000;

export const googleService = {
  async status(accountId: string) {
    return googleStatusDto(await googleSettingsOf(accountId));
  },

  /**
   * The Google consent address. Asks for the products already granted plus the new ones, so a
   * reconnect never drops access. `state` ties Google's answer to this workspace and person.
   */
  async connectUrl(accountId: string, organizationId: string, userId: string, products: TGoogleProduct[]) {
    assertGoogleConfigured();
    const settings = await googleSettingsOf(accountId);
    const keep = settings?.connection ? grantedProducts(settings.connection.scopes ?? []) : [];
    const state = jwt.sign({ a: accountId, o: organizationId, u: userId } satisfies TStateClaims, config.auth.jwtSecret, {
      audience: STATE_AUDIENCE,
      expiresIn: STATE_TTL,
    });
    return { url: authorizeUrl(state, [...new Set([...keep, ...products])], settings?.connection?.email || undefined) };
  },

  /**
   * Google sends the browser back here (no Kyra sign-in on this request: the signed state says
   * which workspace). Returns the dashboard page to open: the pop-up's callback page, which tells
   * the Connection page how it went and closes.
   */
  async handleCallback(query: { code?: string; state?: string; error?: string }) {
    const front = String(config.url.frontendUrl || "").replace(/\/+$/, "");
    const back = (status: "success" | "error", message?: string) =>
      `${front}/dashboard/settings/google/callback?status=${status}${message ? `&message=${encodeURIComponent(message.slice(0, 200))}` : ""}`;

    let claims: TStateClaims;
    try {
      claims = jwt.verify(String(query.state || ""), config.auth.jwtSecret, { audience: STATE_AUDIENCE }) as TStateClaims;
    } catch {
      return back("error", "invalid_state");
    }
    if (query.error) return back("error", query.error === "access_denied" ? "access_denied" : "google_refused");
    if (!query.code || !claims.a || !claims.o || !mongoose.isValidObjectId(claims.a)) return back("error", "missing_code");

    try {
      // The workspace must still belong to the organisation that started the sign-in.
      const account = await AccountModel.findById(claims.a).select("organizationId").lean<{ organizationId?: unknown }>();
      if (!account || String(account.organizationId) !== String(claims.o)) return back("error", "missing_account");
      const tokens = await exchangeCode(String(query.code));
      await this.saveConnection(claims.a, claims.o, String(claims.u || ""), tokens);
      return back("success");
    } catch (error) {
      logger.warn("GOOGLE_CONNECT_FAILED", { accountId: claims.a, error: (error as Error).message });
      return back("error", (error as Error).message);
    }
  },

  async saveConnection(accountId: string, organizationId: string, userId: string, tokens: TGoogleTokens) {
    const user = await fetchGoogleUser(tokens.accessToken);
    const previous = (await googleSettingsOf(accountId))?.connection;
    const sameAccount = previous?.googleUserId === user.id;
    // Google leaves out the refresh token when it isn't asked to re-consent; keep the old one then.
    const refreshToken = tokens.refreshToken ? SecretBox.seal(tokens.refreshToken, GOOGLE_TOKEN_PURPOSE) : sameAccount ? previous?.refreshToken : "";
    if (!refreshToken) throw HttpError.badRequest("Google didn't give Kyra lasting access. Try connecting again.", undefined, "GOOGLE_NO_REFRESH_TOKEN");

    const connection: TStoredGoogleConnection = {
      googleUserId: user.id,
      email: user.email,
      name: user.name,
      picture: user.picture,
      refreshToken,
      accessToken: SecretBox.seal(tokens.accessToken, GOOGLE_TOKEN_PURPOSE),
      expiresAt: tokens.expiresIn ? new Date(Date.now() + tokens.expiresIn * 1000) : null,
      scopes: tokens.scopes,
      connectedAt: sameAccount && previous?.connectedAt ? previous.connectedAt : new Date(),
      connectedBy: userId,
    };
    await GoogleSettingsModel.updateOne({ accountId }, { $set: { connection }, $setOnInsert: { organizationId } }, { upsert: true });
  },

  /** Removes Kyra's access on Google's side too. The lead form webhook keeps working (it needs no sign-in). */
  async disconnect(accountId: string) {
    const settings = await googleSettingsOf(accountId);
    const refresh = SecretBox.open(settings?.connection?.refreshToken, GOOGLE_TOKEN_PURPOSE);
    if (refresh) await revokeToken(refresh);
    if (settings) await GoogleSettingsModel.updateOne({ accountId }, { $set: { connection: null } });
    return googleStatusDto(null);
  },

  /**
   * A usable access token for a product's API calls (later phases). Renews it from the refresh token
   * when it has run out; refuses when the product wasn't allowed.
   */
  async accessTokenFor(accountId: string, product: TGoogleProduct) {
    const connection = (await googleSettingsOf(accountId))?.connection;
    if (!connection?.refreshToken) throw HttpError.conflict("Connect Google in Channels › Google first.", undefined, "GOOGLE_NOT_CONNECTED");
    if (!grantedProducts(connection.scopes ?? []).includes(product)) {
      throw HttpError.conflict(`Allow ${GOOGLE_PRODUCTS[product].label} in Channels › Google › Connection first.`, undefined, "GOOGLE_PRODUCT_NOT_ALLOWED");
    }
    if (!expired(connection.expiresAt)) {
      const token = SecretBox.open(connection.accessToken, GOOGLE_TOKEN_PURPOSE);
      if (token) return token;
    }
    const refresh = SecretBox.open(connection.refreshToken, GOOGLE_TOKEN_PURPOSE);
    if (!refresh) throw HttpError.conflict("Reconnect Google in Channels › Google.", undefined, "GOOGLE_RECONNECT");
    const tokens = await refreshAccessToken(refresh);
    await GoogleSettingsModel.updateOne(
      { accountId },
      {
        $set: {
          "connection.accessToken": SecretBox.seal(tokens.accessToken, GOOGLE_TOKEN_PURPOSE),
          "connection.expiresAt": tokens.expiresIn ? new Date(Date.now() + tokens.expiresIn * 1000) : null,
        },
      },
    );
    return tokens.accessToken;
  },
};
