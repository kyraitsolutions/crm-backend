import mongoose from "mongoose";

import { config } from "../../config/index.js";
import { LeadDto } from "../../dtos/lead.dto.js";
import { AccountModel } from "../../models/accounts.model.js";
import { LeadRespository } from "../../repositories/lead.respository.js";
import { LeadService } from "../../services/lead.service.js";
import { HttpError } from "../../utils/http.error.js";
import logger from "../../utils/logger.js";
import { SecretBox } from "../../utils/secret-box.util.js";
import { googleLeadgenId, hashLeadKey, leadKeyMatches, mapGoogleLead, newLeadKey, type TGoogleLeadPayload } from "./google-leads.util.js";
import { googleSettingsOf } from "./google.service.js";
import { GoogleSettingsModel, type TGoogleSettings } from "./models/google-settings.model.js";

// Channels › Google › Lead forms: Google Ads lead form assets send each lead straight to Kyra
// (no Google sign-in needed). The lead is created like any other, so the workspace's "lead created"
// automations (WhatsApp follow-up, assignment, alerts) run at once. Test leads from Google Ads'
// "Send test data" are only recorded, so automations never message a made-up number.

const KEY_PURPOSE = "google-lead-key";

export const webhookUrlFor = (accountId: string) =>
  `${String(config.url.backendUrl || "").replace(/\/+$/, "")}/api/public/google/ads-leads/${accountId}`;

/** What the dashboard shows. The key only for people who may edit (they paste it into Google Ads). */
export function leadFormsDto(accountId: string, settings: Pick<TGoogleSettings, "leadForms"> | null, canSeeKey: boolean) {
  const forms = settings?.leadForms;
  return {
    enabled: Boolean(forms?.keyHash),
    webhookUrl: webhookUrlFor(accountId),
    key: forms && canSeeKey ? SecretBox.open(forms.keySealed, KEY_PURPOSE) : null,
    createdAt: forms?.createdAt ?? null,
    lastLeadAt: forms?.lastLeadAt ?? null,
    leadCount: forms?.leadCount ?? 0,
    lastTest: forms?.lastTest ?? null,
  };
}

export type TReceiveResult = { status: "created" | "duplicate" | "test" | "ignored"; leadId?: string };

const leadRepo = new LeadRespository();
const leadService = new LeadService();

export const googleLeadsService = {
  async status(accountId: string, canSeeKey: boolean) {
    return leadFormsDto(accountId, await googleSettingsOf(accountId), canSeeKey);
  },

  /**
   * Turns the webhook on with a new key, or replaces the key. A new key stops the old one at once:
   * every lead form in Google Ads must get the new key.
   */
  async rotateKey(accountId: string, organizationId: string, userId: string) {
    const key = newLeadKey();
    const previous = (await googleSettingsOf(accountId))?.leadForms;
    const leadForms = {
      keyHash: hashLeadKey(key),
      keySealed: SecretBox.seal(key, KEY_PURPOSE),
      createdAt: new Date(),
      createdBy: userId,
      lastLeadAt: previous?.lastLeadAt ?? null,
      leadCount: previous?.leadCount ?? 0,
      lastTest: null,
    };
    await GoogleSettingsModel.updateOne({ accountId }, { $set: { leadForms }, $setOnInsert: { organizationId } }, { upsert: true });
    return leadFormsDto(accountId, { leadForms }, true);
  },

  /** Stops accepting leads from Google Ads (the key no longer works). */
  async disable(accountId: string) {
    await GoogleSettingsModel.updateOne({ accountId }, { $set: { leadForms: null } });
    return leadFormsDto(accountId, null, true);
  },

  /** One lead from Google Ads. Throws 401/404 for a wrong key or workspace (Google shows the error). */
  async receive(accountId: string, payload: TGoogleLeadPayload): Promise<TReceiveResult> {
    if (!mongoose.isValidObjectId(accountId)) throw HttpError.notFound("Unknown workspace.", undefined, "GOOGLE_LEADS_UNKNOWN");
    const settings = await googleSettingsOf(accountId);
    if (!settings?.leadForms?.keyHash) throw HttpError.notFound("Google Ads leads aren't switched on for this workspace.", undefined, "GOOGLE_LEADS_OFF");
    if (!leadKeyMatches(payload?.google_key, settings.leadForms.keyHash)) {
      logger.warn("GOOGLE_LEAD_BAD_KEY", { accountId });
      throw HttpError.unauthorized("Wrong key. Copy the key from Kyra › Channels › Google › Lead forms.", undefined, "GOOGLE_LEADS_BAD_KEY");
    }

    const lead = mapGoogleLead(payload);
    if (!lead.leadId) throw HttpError.badRequest("The lead has no lead_id.", undefined, "GOOGLE_LEADS_INVALID");

    if (lead.isTest) {
      const fields = (payload.user_column_data ?? []).map((c) => String(c?.column_name || c?.column_id || "")).filter(Boolean).slice(0, 30);
      await GoogleSettingsModel.updateOne({ accountId }, { $set: { "leadForms.lastTest": { at: new Date(), leadId: lead.leadId, fields } } });
      return { status: "test", leadId: lead.leadId };
    }

    const leadgenId = googleLeadgenId(lead.leadId);
    // Google resends when it doesn't get a 200 in time; the same lead is stored once.
    if (await leadRepo.findByLeadgenId(leadgenId)) return { status: "duplicate", leadId: lead.leadId };
    if (!lead.name && !lead.email && !lead.phone) return { status: "ignored", leadId: lead.leadId };

    const account = await AccountModel.findById(accountId).select("organizationId").lean<{ organizationId?: unknown }>();
    if (!account?.organizationId) throw HttpError.notFound("Unknown workspace.", undefined, "GOOGLE_LEADS_UNKNOWN");

    const leadDto = new LeadDto({
      accountId,
      name: lead.name,
      email: lead.email,
      phone: lead.phone,
      mobile: lead.phone,
      company: lead.company,
      title: lead.title,
      customFields: lead.customFields,
      status: "active",
    });
    const payloadForCreate = {
      ...leadDto,
      accountId,
      source: {
        ...leadDto.source,
        name: "google_ads" as const,
        formId: lead.formId,
        leadgenId,
        adId: lead.creativeId,
        adgroupId: lead.adgroupId,
        campaignId: lead.campaignId,
        createdTime: lead.submittedAt ?? new Date(),
      },
      meta: {
        ...leadDto.meta,
        userAgent: "google-ads-lead-form",
        location: { ...leadDto.meta.location, address: lead.address, city: lead.city, region: lead.region, country: lead.country },
        // gclid ties the lead to the click: later phases send won deals back to Google Ads with it.
        attribution: { channel: "paid_search", source: "google", medium: "cpc", ...(lead.campaignId ? { campaign: lead.campaignId } : {}), ...(lead.gclid ? { gclid: lead.gclid } : {}) },
      },
    };

    try {
      await leadService.createLead(
        { accountId, organizationId: String(account.organizationId), userId: "", userName: "Google Ads" },
        payloadForCreate as never,
      );
    } catch (error) {
      // Two deliveries of the same lead at once: the unique leadgenId index lets only one in.
      if ((error as { code?: number })?.code === 11000) return { status: "duplicate", leadId: lead.leadId };
      throw error;
    }

    await GoogleSettingsModel.updateOne({ accountId }, { $set: { "leadForms.lastLeadAt": new Date() }, $inc: { "leadForms.leadCount": 1 } });
    logger.info("Google Ads lead stored", { accountId, formId: lead.formId, campaignId: lead.campaignId });
    return { status: "created", leadId: lead.leadId };
  },
};
