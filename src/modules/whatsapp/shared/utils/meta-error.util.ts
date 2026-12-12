import axios from "axios";
import { HttpError } from "../../../../utils/http.error.js";
import logger from "../../../../utils/logger.js";

/**
 * Meta Graph / WhatsApp Cloud API failures → an HttpError with a message an agent can act on.
 *
 * Status codes are chosen for our client, not copied from Meta: an upstream 401/403 must never
 * reach the browser as 401, because the frontend treats 401 as "your session ended" and signs
 * the user out. Token problems become 424 (the WhatsApp connection failed), not 401.
 *
 * Codes: https://developers.facebook.com/docs/whatsapp/cloud-api/support/error-codes
 */

type MetaErrorBody = {
  message?: string;
  type?: string;
  code?: number;
  error_subcode?: number;
  error_user_title?: string;
  error_user_msg?: string;
  error_msg?: string;
  error_data?: { details?: string };
  fbtrace_id?: string;
};

const RECONNECT = "Reconnect WhatsApp from Integrations and try again.";

const FRIENDLY: Record<number, { status: number; message: string }> = {
  // Auth / permissions
  0: { status: 424, message: `WhatsApp rejected the connection. ${RECONNECT}` },
  190: { status: 424, message: `The WhatsApp connection has expired. ${RECONNECT}` },
  10: { status: 424, message: `WhatsApp permission is missing for this number. ${RECONNECT}` },
  200: { status: 424, message: `WhatsApp permission is missing for this number. ${RECONNECT}` },
  294: { status: 424, message: `WhatsApp permission is missing for this number. ${RECONNECT}` },
  // Throttling
  4: { status: 429, message: "WhatsApp is limiting requests right now. Wait a minute and try again." },
  80007: { status: 429, message: "This WhatsApp number has hit its rate limit. Wait a few minutes and try again." },
  130429: { status: 429, message: "Too many messages sent in a short time. Wait a moment and try again." },
  131056: { status: 429, message: "Too many messages to this customer in a short time. Wait a moment and try again." },
  // Delivery rules
  131047: { status: 400, message: "More than 24 hours have passed since this customer last replied. Send an approved template to restart the chat." },
  131026: { status: 400, message: "WhatsApp couldn't deliver this message. The number may not be on WhatsApp, or the customer needs to update their app." },
  131049: { status: 400, message: "WhatsApp chose not to deliver this message to keep engagement healthy. Try again later or send a different template." },
  131050: { status: 400, message: "This customer has stopped receiving marketing messages from you." },
  131021: { status: 400, message: "You can't send a message to your own business number." },
  130472: { status: 400, message: "WhatsApp didn't deliver this message (the customer's number is part of a Meta experiment)." },
  // Media
  131051: { status: 400, message: "WhatsApp doesn't support this message type." },
  131052: { status: 400, message: "WhatsApp couldn't download this media. Try attaching it again." },
  131053: { status: 400, message: "WhatsApp couldn't process this file. Check its format and size, then try again." },
  // Payload
  100: { status: 400, message: "WhatsApp rejected the message. Check the content and try again." },
  131008: { status: 400, message: "Something required is missing from this message. Check it and try again." },
  131009: { status: 400, message: "Part of this message isn't valid for WhatsApp. Check it and try again." },
  // Templates
  132000: { status: 400, message: "The template's variables don't match. Fill in every variable and try again." },
  132001: { status: 400, message: "This template doesn't exist in that language, or isn't approved yet." },
  132005: { status: 400, message: "The template text is too long once variables are filled in." },
  132007: { status: 400, message: "This template breaks WhatsApp's content policy." },
  132012: { status: 400, message: "The template's variables are in the wrong format." },
  132015: { status: 400, message: "This template is paused because of low quality. Pick another template." },
  132016: { status: 400, message: "This template is disabled. Pick another template." },
  // Account
  368: { status: 424, message: "This WhatsApp account is temporarily blocked for policy violations. Check Meta Business Manager." },
  131031: { status: 424, message: "This WhatsApp account is locked. Check Meta Business Manager." },
  131042: { status: 424, message: "There's a payment problem on this WhatsApp account. Check billing in Meta Business Manager." },
  131045: { status: 424, message: `This WhatsApp number isn't registered. ${RECONNECT}` },
  133010: { status: 424, message: `This WhatsApp number isn't registered. ${RECONNECT}` },
  // Meta side
  1: { status: 502, message: "WhatsApp had a problem handling this request. Try again in a moment." },
  2: { status: 503, message: "WhatsApp is temporarily unavailable. Try again in a moment." },
  131000: { status: 502, message: "WhatsApp had a problem sending this message. Try again in a moment." },
  131016: { status: 503, message: "WhatsApp is overloaded right now. Try again in a moment." },
};

/** Payload / template errors where Meta's own detail ("Template name already exists") beats ours. */
const PREFER_META_TEXT = new Set([100, 131008, 131009, 132000, 132001, 132005, 132007, 132012]);

const NETWORK_CODES =new Set(["ECONNABORTED", "ECONNREFUSED", "ECONNRESET", "ENOTFOUND", "EAI_AGAIN", "ETIMEDOUT", "ERR_NETWORK", "EPIPE"]);

export function toMetaHttpError(error: unknown, action = "reach WhatsApp"): HttpError {
  if (error instanceof HttpError) return error;

  if (axios.isAxiosError(error)) {
    const body = (error.response?.data as { error?: MetaErrorBody } | undefined)?.error;

    if (!error.response) {
      logger.error("Meta API unreachable", { code: error.code, message: error.message });
      if (error.code && NETWORK_CODES.has(error.code)) {
        return new HttpError(
          503,
          error.code === "ECONNABORTED" || error.code === "ETIMEDOUT"
            ? "WhatsApp took too long to respond. Try again."
            : `Couldn't ${action}. Check the server's internet connection and try again.`,
          undefined,
          "META_UNREACHABLE",
        );
      }
      return new HttpError(503, `Couldn't ${action}. Try again.`, undefined, "META_UNREACHABLE");
    }

    logger.error("Meta API error", { status: error.response.status, error: body });

    const code = Number(body?.code);
    const known = Number.isFinite(code) ? FRIENDLY[code] : undefined;
    // Meta's own user-facing text is the most specific when it exists.
    const metaText = body?.error_user_msg || body?.error_data?.details || body?.error_msg || body?.message;
    const metaUserText = body?.error_user_msg || body?.error_data?.details;
    const status = known?.status ?? (error.response.status >= 500 ? 502 : error.response.status === 429 ? 429 : error.response.status === 401 || error.response.status === 403 ? 424 : 400);
    const message =
      (PREFER_META_TEXT.has(code) && metaUserText) ||
      known?.message ||
      metaText ||
      `WhatsApp couldn't complete this request (HTTP ${error.response.status}).`;

    return new HttpError(
      status,
      message,
      { provider: "meta", metaCode: body?.code, metaSubcode: body?.error_subcode, metaMessage: metaText, fbtraceId: body?.fbtrace_id },
      body?.code ? `META_${body.code}` : "META_ERROR",
    );
  }

  logger.error("Meta API call failed", { message: (error as Error)?.message, stack: (error as Error)?.stack });
  return HttpError.internal(`Couldn't ${action}. Try again.`);
}
