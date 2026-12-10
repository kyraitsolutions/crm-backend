/**
 * Meta error mapping: readable messages, and never a 401 to the browser (it signs the user out).
 *   npx tsx src/scripts/test/meta-error.check.ts
 */
import { AxiosError, AxiosHeaders } from "axios";
import { toMetaHttpError } from "../../modules/whatsapp/shared/utils/meta-error.util.js";

const metaFailure = (status: number, error: Record<string, unknown>) =>
  new AxiosError("Request failed", "ERR_BAD_REQUEST", undefined, undefined, {
    status,
    statusText: "",
    headers: {},
    config: { headers: new AxiosHeaders() },
    data: { error },
  });

const expect = (label: string, cond: boolean, detail: unknown) => {
  if (!cond) throw new Error(`${label}: ${JSON.stringify(detail)}`);
  console.log(`ok  ${label}`);
};

const expired = toMetaHttpError(metaFailure(401, { code: 190, message: "Error validating access token" }));
expect("expired token → 424, not 401", expired.statusCode === 424 && /Reconnect WhatsApp/.test(expired.message), expired);

const window = toMetaHttpError(metaFailure(400, { code: 131047, message: "Re-engagement message" }));
expect("24h window → template hint", window.statusCode === 400 && /template/i.test(window.message), window);

const rate = toMetaHttpError(metaFailure(400, { code: 131056, message: "pair rate limit" }));
expect("pair rate limit → 429", rate.statusCode === 429, rate);

const dup = toMetaHttpError(metaFailure(400, { code: 100, error_user_msg: "Template name already exists" }));
expect("code 100 keeps Meta's detail", dup.message === "Template name already exists", dup);

const unknown = toMetaHttpError(metaFailure(403, { code: 999999, message: "Something new" }));
expect("unknown 403 → 424 with Meta text", unknown.statusCode === 424 && unknown.message === "Something new", unknown);

const offline = toMetaHttpError(new AxiosError("connect ECONNREFUSED", "ECONNREFUSED"));
expect("network down → 503", offline.statusCode === 503 && !/ECONNREFUSED/.test(offline.message), offline);

const weird = toMetaHttpError(new TypeError("Cannot read properties of undefined"));
expect("non-HTTP error → generic 500", weird.statusCode === 500 && !/undefined/.test(weird.message), weird);
