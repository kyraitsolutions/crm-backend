import { HttpError } from "../../../../utils/http.error.js";
import { parsePhoneInput } from "../../../../utils/phone.util.js";

export class CreateWhatsAppCampaignDto {
  name?: string;
  templateId: string;
  audience: {
    mode?: "contacts" | "filters" | "all";
    contactIds?: string[];
    filters?: Record<string, unknown>;
  };
  excludeOptedOut?: boolean;
  timezone?: string;
  scheduledAt?: string;

  constructor(data: Record<string, any>) {
    if (!data?.templateId) {
      throw HttpError.badRequest("Select an approved marketing template");
    }
    this.templateId = String(data.templateId);
    this.name = data.name;
    this.audience = data.audience || { mode: "contacts", contactIds: [] };
    this.excludeOptedOut = data.excludeOptedOut !== false;
    this.timezone = data.timezone;
    this.scheduledAt = data.scheduledAt;
  }
}

export class UpdateWhatsAppOptInDto {
  skipOptedOutCampaigns?: boolean;
  optOut?: { keywords?: string[]; autoReply?: boolean; message?: string };
  optIn?: { keywords?: string[]; autoReply?: boolean; message?: string };

  constructor(data: Record<string, any>) {
    this.skipOptedOutCampaigns = data.skipOptedOutCampaigns;
    this.optOut = data.optOut;
    this.optIn = data.optIn;
  }
}

export class TestWhatsAppCampaignDto {
  templateId?: string;
  campaignId?: string;
  phone: string;
  name?: string;
  countryCode?: string;

  constructor(data: Record<string, any>) {
    // Checked for its country (400 INVALID_PHONE); the sender strips the "+".
    this.phone = parsePhoneInput(data.phone || data.to, { label: "WhatsApp number", required: true }) as string;
    if (!data.templateId && !data.campaignId) {
      throw HttpError.badRequest("Template or campaign is required for a test send");
    }
    this.templateId = data.templateId;
    this.campaignId = data.campaignId;
    this.name = data.name;
    this.countryCode = data.countryCode;
  }
}
