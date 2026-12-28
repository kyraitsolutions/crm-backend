import type { TFacebookPermissionItem } from "../types/index.js";

/** Facebook permissions Kyra asks for, and what each one powers (Page & connection › Permissions). */
export const META_PERMISSION_CATALOG: ReadonlyArray<Omit<TFacebookPermissionItem, "granted">> = [
  { permission: "pages_show_list", feature: "List and connect your Pages", group: "page" },
  { permission: "pages_manage_metadata", feature: "Live updates for leads, messages and comments", group: "page" },
  { permission: "pages_read_engagement", feature: "Posts with reactions, comments and shares", group: "page" },
  { permission: "pages_read_user_content", feature: "Read the comments people write on your posts", group: "page" },
  { permission: "pages_manage_engagement", feature: "Reply to, hide and delete comments", group: "page" },
  { permission: "read_insights", feature: "Page insights (views, engagement, followers)", group: "page" },
  { permission: "leads_retrieval", feature: "Leads from your lead forms", group: "leads" },
  { permission: "business_management", feature: "Find your business's Pages and ad accounts", group: "account" },
  { permission: "ads_read", feature: "Ads overview and campaign results", group: "ads" },
  { permission: "ads_management", feature: "Create, pause and budget ads", group: "ads" },
  { permission: "pages_manage_ads", feature: "Lead ads and boosted posts", group: "ads" },
];

/** Page tasks each Page screen needs from the person who connected (their role on the Page). */
export const PAGE_TASK_NEEDS: Record<string, string> = {
  ANALYZE: "Insights",
  MODERATE: "Comments: reply, hide, delete",
};
