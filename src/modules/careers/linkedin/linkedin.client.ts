import { config } from "../../../config/index.js";
import { HttpError } from "../../../utils/http.error.js";
import logger from "../../../utils/logger.js";

/**
 * LinkedIn API calls used by Careers: sign the member in (OAuth 2.0 + OpenID Connect), list the
 * company Pages they administer, and publish a post about a job (Posts API, `POST /rest/posts`).
 *
 * LinkedIn's Job Posting API (real "Jobs" listings) is only for approved Talent Solutions
 * partners, so jobs are shared as posts with a link to the job page. Posting as the member needs
 * the self-serve "Share on LinkedIn" product (w_member_social); posting as a company Page needs
 * LinkedIn to approve the "Community Management API" (w_organization_social), switched on here
 * with LINKEDIN_ORG_POSTING=true.
 *
 * Env: LINKEDIN_CLIENT_ID, LINKEDIN_CLIENT_SECRET (required to connect),
 *      LINKEDIN_REDIRECT_URI (default <BACKEND_URL>/api/public/careers/linkedin/callback),
 *      LINKEDIN_ORG_POSTING (default false), LINKEDIN_API_VERSION (YYYYMM, default: found automatically).
 */

const AUTH_URL = "https://www.linkedin.com/oauth/v2/authorization";
const TOKEN_URL = "https://www.linkedin.com/oauth/v2/accessToken";
const API = "https://api.linkedin.com";

export const linkedinConfig = {
  get clientId() {
    return (process.env.LINKEDIN_CLIENT_ID || "").trim();
  },
  get clientSecret() {
    return (process.env.LINKEDIN_CLIENT_SECRET || "").trim();
  },
  get redirectUri() {
    const fromEnv = (process.env.LINKEDIN_REDIRECT_URI || "").trim();
    if (fromEnv) return fromEnv;
    return `${String(config.url.backendUrl || "").replace(/\/+$/, "")}/api/public/careers/linkedin/callback`;
  },
  get orgPosting() {
    return /^(1|true|yes)$/i.test(String(process.env.LINKEDIN_ORG_POSTING || ""));
  },
  get apiVersion() {
    return (process.env.LINKEDIN_API_VERSION || "").trim();
  },
  get configured() {
    return Boolean(this.clientId && this.clientSecret);
  },
  scopes() {
    const base = ["openid", "profile", "email", "w_member_social"];
    return this.orgPosting ? [...base, "w_organization_social", "r_organization_admin"] : base;
  },
};

export function assertLinkedinConfigured() {
  if (!linkedinConfig.configured) {
    throw new HttpError(503, "LinkedIn isn't set up on this server yet. Ask Kyra to add the LinkedIn app keys.", undefined, "LINKEDIN_NOT_CONFIGURED");
  }
}

export function authorizeUrl(state: string) {
  const params = new URLSearchParams({
    response_type: "code",
    client_id: linkedinConfig.clientId,
    redirect_uri: linkedinConfig.redirectUri,
    state,
    scope: linkedinConfig.scopes().join(" "),
  });
  return `${AUTH_URL}?${params.toString()}`;
}

export type TLinkedinTokens = {
  accessToken: string;
  expiresIn: number;
  refreshToken?: string;
  refreshExpiresIn?: number;
  scopes: string[];
};

async function tokenRequest(body: Record<string, string>): Promise<TLinkedinTokens> {
  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ ...body, client_id: linkedinConfig.clientId, client_secret: linkedinConfig.clientSecret }).toString(),
    signal: AbortSignal.timeout(15_000),
  });
  const data = (await response.json().catch(() => ({}))) as Record<string, any>;
  if (!response.ok || !data.access_token) {
    logger.warn("LINKEDIN_TOKEN_FAILED", { status: response.status, error: data.error, description: data.error_description });
    throw HttpError.badRequest(data.error_description || "LinkedIn didn't accept the sign-in. Try connecting again.", undefined, "LINKEDIN_TOKEN_FAILED");
  }
  return {
    accessToken: String(data.access_token),
    expiresIn: Number(data.expires_in || 0),
    refreshToken: data.refresh_token ? String(data.refresh_token) : undefined,
    refreshExpiresIn: data.refresh_token_expires_in ? Number(data.refresh_token_expires_in) : undefined,
    scopes: String(data.scope || "").split(/[\s,]+/).filter(Boolean),
  };
}

export const exchangeCode = (code: string) => tokenRequest({ grant_type: "authorization_code", code, redirect_uri: linkedinConfig.redirectUri });
export const refreshTokens = (refreshToken: string) => tokenRequest({ grant_type: "refresh_token", refresh_token: refreshToken });

/** The signed-in member (OpenID Connect userinfo). */
export async function fetchMember(accessToken: string) {
  const response = await fetch(`${API}/v2/userinfo`, { headers: { Authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(15_000) });
  const data = (await response.json().catch(() => ({}))) as Record<string, any>;
  if (!response.ok || !data.sub) throw HttpError.badRequest("Couldn't read your LinkedIn profile. Try connecting again.", undefined, "LINKEDIN_PROFILE_FAILED");
  return {
    id: String(data.sub),
    name: String(data.name || [data.given_name, data.family_name].filter(Boolean).join(" ") || "LinkedIn member"),
    email: String(data.email || ""),
    picture: String(data.picture || ""),
  };
}

// ── Versioned REST API ──
// LinkedIn retires each monthly version after about a year. Unless LINKEDIN_API_VERSION is set,
// try recent months (newest first) and remember the first one LinkedIn accepts.

let workingVersion: string | null = null;

function recentVersions(now = new Date()) {
  const list: string[] = [];
  for (let back = 1; back <= 14; back++) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1));
    list.push(`${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}`);
  }
  return list;
}

const isVersionProblem = (status: number, text: string) => status === 426 || (status === 400 && /version/i.test(text));

async function restCall(path: string, init: { method?: string; accessToken: string; body?: unknown }) {
  const candidates = linkedinConfig.apiVersion ? [linkedinConfig.apiVersion] : workingVersion ? [workingVersion, ...recentVersions().filter((v) => v !== workingVersion)] : recentVersions();
  let last: { status: number; text: string; headers: Headers } | null = null;
  for (const version of candidates) {
    const response = await fetch(`${API}${path}`, {
      method: init.method || "GET",
      headers: {
        Authorization: `Bearer ${init.accessToken}`,
        "LinkedIn-Version": version,
        "X-Restli-Protocol-Version": "2.0.0",
        ...(init.body ? { "Content-Type": "application/json" } : {}),
      },
      body: init.body ? JSON.stringify(init.body) : undefined,
      signal: AbortSignal.timeout(20_000),
    });
    const text = await response.text();
    if (response.ok) {
      workingVersion = version;
      return { status: response.status, text, headers: response.headers };
    }
    last = { status: response.status, text, headers: response.headers };
    if (!isVersionProblem(response.status, text) || linkedinConfig.apiVersion) break;
  }
  return last!;
}

const readMessage = (text: string) => {
  try {
    const data = JSON.parse(text) as { message?: string };
    return data.message || "";
  } catch {
    return "";
  }
};

/** Company Pages the member is an administrator of (only with LINKEDIN_ORG_POSTING). */
export async function fetchAdminOrganizations(accessToken: string): Promise<{ urn: string; name: string }[]> {
  if (!linkedinConfig.orgPosting) return [];
  const acl = await restCall("/rest/organizationAcls?q=roleAssignee&role=ADMINISTRATOR&state=APPROVED&count=50", { accessToken });
  if (acl.status >= 400) {
    logger.warn("LINKEDIN_ORGS_FAILED", { status: acl.status, message: readMessage(acl.text) });
    return [];
  }
  const urns = ((JSON.parse(acl.text) as { elements?: { organization?: string; organizationTarget?: string }[] }).elements ?? [])
    .map((e) => e.organization || e.organizationTarget || "")
    .filter((urn) => urn.startsWith("urn:li:organization:"));
  const unique = [...new Set(urns)].slice(0, 20);
  return Promise.all(
    unique.map(async (urn) => {
      const id = urn.split(":").pop();
      const org = await restCall(`/rest/organizations/${id}`, { accessToken });
      let name = "";
      if (org.status < 400) {
        try {
          name = String((JSON.parse(org.text) as { localizedName?: string }).localizedName || "");
        } catch {
          name = "";
        }
      }
      return { urn, name: name || `Company Page ${id}` };
    }),
  );
}

/** Publishes a public post with a link card; returns the post URN and its public URL. */
export async function createPost(input: { accessToken: string; author: string; text: string; link?: string; title?: string; description?: string }) {
  const body: Record<string, unknown> = {
    author: input.author,
    commentary: input.text,
    visibility: "PUBLIC",
    distribution: { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] },
    lifecycleState: "PUBLISHED",
    isReshareDisabledByAuthor: false,
  };
  if (input.link) {
    body.content = { article: { source: input.link, title: (input.title || "").slice(0, 200), description: (input.description || "").slice(0, 250) } };
  }
  const result = await restCall("/rest/posts", { method: "POST", accessToken: input.accessToken, body });
  if (result.status >= 400) {
    const message = readMessage(result.text);
    logger.warn("LINKEDIN_POST_FAILED", { status: result.status, message });
    if (result.status === 401) throw HttpError.unauthorized("LinkedIn signed Kyra out. Reconnect LinkedIn in Careers › Settings.", undefined, "LINKEDIN_RECONNECT");
    if (result.status === 403) {
      throw HttpError.forbidden(
        input.author.includes(":organization:")
          ? "LinkedIn didn't allow posting as this company Page. You must be a Page admin and Kyra's LinkedIn app must have the Community Management API."
          : "LinkedIn didn't allow this post. Reconnect LinkedIn and allow sharing.",
        undefined,
        "LINKEDIN_FORBIDDEN",
      );
    }
    if (result.status === 422 && /duplicate/i.test(message)) throw HttpError.conflict("LinkedIn says this exact post was already shared. Change the text a little and post again.", undefined, "LINKEDIN_DUPLICATE");
    throw HttpError.badRequest(message ? `LinkedIn: ${message}` : "LinkedIn couldn't publish the post. Try again in a minute.", undefined, "LINKEDIN_POST_FAILED");
  }
  const urn = result.headers.get("x-restli-id") || result.headers.get("x-linkedin-id") || "";
  return { urn, url: urn ? `https://www.linkedin.com/feed/update/${urn}/` : "" };
}
