export type LeadSourceName =
  | "website"
  | "google_ads"
  | "facebook"
  | "instagram"
  | "webform"
  | "whatsapp"
  | "manual"
  | "webhook"
  | "import"
  | "chatbot";
export interface ILead {
  accountId?: string;
  name?: string;
  email?: string;
  phone?: string;
  mobile?: string;
  message?: string;
  description?: string;
  company?: string;
  title?: string;
  website?: string;

  customFields?: Record<string, any>;

  stage?: "intake" | "qualified" | "converted";
  status?: "active" | "inactive" | "pending";

  source?: {
    name?: LeadSourceName;
    url?: string;
    formId?: string;
    chatbotId?: string;
    pageId?: string;
    leadgenId?: string;
    adId?: string;
    adgroupId?: string;
    campaignId?: string;
    createdTime?: Date | string | null;
    webhookId?: string;
  };

  assignedTo?: string;
  tags?: string[];
  notes?: any[];
  attachments?: string[];

  meta?: {
    ip?: string;
    userAgent?: string;
    location?: {
      address?: string;
      country?: string;
      city?: string;
      region?: string;
      regionCode?: string;
      countryCode?: string;
      postalCode?: string;
      timezone?: string;
      isp?: string;
      source?: string;
      coordinates?: {
        lat?: number | null;
        lng?: number | null;
      };
    };
    /** Where an outside lead came from: see utils/lead-tracking.util.ts (TLeadMeta). */
    device?: Record<string, unknown>;
    page?: Record<string, unknown>;
    attribution?: Record<string, unknown>;
    visitor?: Record<string, unknown>;
  };

  createdAt?: Date | string;
  updatedAt?: Date | string;
}
