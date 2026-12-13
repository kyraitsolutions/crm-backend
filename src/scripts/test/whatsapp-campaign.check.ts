/**
 * WhatsApp campaigns: template variables, failure reasons and input checks (no DB, no Meta).
 *   npm run test:whatsapp-campaigns
 */
import {
  buildCampaignComponents,
  legacyVariables,
  missingVariables,
  resolveVariable,
  templateSlots,
  type TCampaignVariable,
} from "../../modules/whatsapp/broadcast/utils/campaign-template.util.js";
import { FAILURE_GROUPS, failureCodeOf, failureGroup } from "../../modules/whatsapp/broadcast/utils/failure-reason.util.js";
import { missingTemplateParams } from "../../modules/whatsapp/messages/utils/verify-template-params.js";
import { CreateWhatsAppCampaignDto, parseCampaignUpdate, parseRetarget, searchPattern } from "../../modules/whatsapp/broadcast/dtos/broadcast.dto.js";
import { HttpError } from "../../utils/http.error.js";
import { insightRates, parseInsightRange, validTimeZone } from "../../modules/whatsapp/broadcast/services/whatsapp-insights.service.js";

let passed = 0;
const expect = (label: string, cond: boolean, detail?: unknown) => {
  if (!cond) throw new Error(`${label}: ${JSON.stringify(detail)}`);
  passed += 1;
  console.log(`ok  ${label}`);
};
const throws = (fn: () => unknown) => {
  try {
    fn();
    return null;
  } catch (error) {
    return error as HttpError;
  }
};

// ── Slots ────────────────────────────────────────────────────────────────────
const positional = {
  parameterFormat: "POSITIONAL",
  components: [
    { type: "HEADER", format: "IMAGE", example: { header_handle: ["x"] } },
    { type: "BODY", text: "Hi {{1}}, order {{2}} ships {{3}}. Thanks {{1}}!", example: { body_text: [["Asha", "A-1", "today"]] } },
    {
      type: "BUTTONS",
      buttons: [
        { type: "URL", text: "Track", url: "https://shop.test/t/{{1}}", example: ["https://shop.test/t/A-1"] },
        { type: "COPY_CODE", text: "Copy code", example: "SAVE10" },
        { type: "QUICK_REPLY", text: "Stop" },
      ],
    },
  ],
};
const slots = templateSlots(positional);
expect("positional: header file + 3 body vars + url + code", slots.map((s) => s.key).join() === "header:media,body:1,body:2,body:3,button:0,button:1", slots);
expect("body examples come from Meta's sample", slots.find((s) => s.key === "body:2")?.example === "A-1");
expect("header photo label", slots[0].label === "Header photo");

const named = {
  parameterFormat: "NAMED",
  components: [
    { type: "HEADER", format: "TEXT", text: "Hello {{first_name}}" },
    { type: "BODY", text: "{{first_name}}, your {{plan}} renews soon", example: { body_text_named_params: [{ param_name: "plan", example: "Pro" }] } },
  ],
};
expect("named: header + 2 body slots", templateSlots(named).map((s) => s.key).join() === "header:first_name,body:first_name,body:plan");
expect("named example", templateSlots(named).find((s) => s.key === "body:plan")?.example === "Pro");
expect("numbers sorted even if used out of order", templateSlots({ components: [{ type: "BODY", text: "{{2}} then {{1}}" }] }).map((s) => s.name).join() === "1,2");
expect("template without variables has no slots", templateSlots({ components: [{ type: "BODY", text: "Sale today!" }] }).length === 0);

// ── Values ───────────────────────────────────────────────────────────────────
const contact = { name: "Asha Rao Iyer", phone: "919876543210", email: "", attributes: { city: "Pune" } };
expect("first name", resolveVariable({ key: "k", source: "first_name" }, contact) === "Asha");
expect("last name", resolveVariable({ key: "k", source: "last_name" }, contact) === "Rao Iyer");
expect("attribute", resolveVariable({ key: "k", source: "attribute", value: "city" }, contact) === "Pune");
expect("missing email uses fallback", resolveVariable({ key: "k", source: "email", fallback: "your inbox" }, contact) === "your inbox");
expect("missing name falls back to 'there'", resolveVariable({ key: "k", source: "first_name" }, { name: "" }) === "there");
expect("static", resolveVariable({ key: "k", source: "static", value: " A-1 " }, contact) === "A-1");

// ── Missing ──────────────────────────────────────────────────────────────────
const complete: TCampaignVariable[] = [
  { key: "header:media", source: "static", value: "https://cdn.test/offer.jpg" },
  { key: "body:1", source: "first_name" },
  { key: "body:2", source: "attribute", value: "order", fallback: "your order" },
  { key: "body:3", source: "static", value: "today" },
  { key: "button:0", source: "static", value: "A-1" },
  { key: "button:1", source: "static", value: "SAVE10" },
];
expect("complete mapping has nothing missing", missingVariables(slots, complete).length === 0, missingVariables(slots, complete));
const gaps = missingVariables(slots, [
  { key: "header:media", source: "static", value: "http://insecure.test/a.jpg" },
  { key: "body:1", source: "email" },
  { key: "body:2", source: "attribute" },
]);
expect("http media link, no fallback, no attribute, unmapped slots reported", gaps.length === 6, gaps);
expect("legacy mapping = name for every text slot", legacyVariables(slots).map((v) => v.key).join() === "body:1,body:2,body:3");

// ── Components pass the pre-send check ───────────────────────────────────────
const components = buildCampaignComponents(positional, complete, contact) || [];
expect("built components satisfy Meta's required params", missingTemplateParams(positional, components).length === 0, components);
const body = components.find((c) => c.type === "body");
expect("positional body has no parameter_name", body?.parameters.every((p: any) => p.parameter_name === undefined) && body.parameters[0].text === "Asha", body);
expect("media header link", components[0].parameters[0].image.link === "https://cdn.test/offer.jpg");
expect("copy-code button", components.find((c) => c.sub_type === "copy_code")?.parameters[0].coupon_code === "SAVE10");
const namedComponents = buildCampaignComponents(named, [{ key: "header:first_name", source: "first_name" }, { key: "body:first_name", source: "first_name" }, { key: "body:plan", source: "static", value: "Pro" }], contact) || [];
expect("named params carry parameter_name", namedComponents[1].parameters[1].parameter_name === "plan" && namedComponents[1].parameters[1].text === "Pro", namedComponents);
expect("named template passes the check", missingTemplateParams(named, namedComponents).length === 0);
expect("no-variable template sends no components", buildCampaignComponents({ components: [{ type: "BODY", text: "Hi" }] }, [], contact) === undefined);

// ── Failure reasons ──────────────────────────────────────────────────────────
expect("131026 → not on WhatsApp", failureGroup(131026) === "invalid_number");
expect("131050 → opted out, not retryable", failureGroup("131050") === "opted_out" && !FAILURE_GROUPS.opted_out.retryable);
expect("old row by text", failureGroup(undefined, "WhatsApp couldn't deliver this message. The number may not be on WhatsApp, or the customer needs to update their app.") === "invalid_number");
expect("template params code", failureGroup("TEMPLATE_PARAMS_MISSING") === "template");
expect("plan limit", failureGroup("WHATSAPP_MESSAGE_LIMIT_REACHED") === "plan_limit");
expect("unknown → other", failureGroup(undefined, "boom") === "other");
expect("code from Meta error details", failureCodeOf(new HttpError(400, "x", { metaCode: 131049 })) === "131049");
expect("code from our error", failureCodeOf(new HttpError(400, "x", undefined, "TEMPLATE_PARAMS_MISSING")) === "TEMPLATE_PARAMS_MISSING");

// ── Input checks ─────────────────────────────────────────────────────────────
const id = "64b7f0c2a1b2c3d4e5f60718";
const dto = new CreateWhatsAppCampaignDto({ templateId: id, name: "  April offer ", extra: "dropped", audience: { mode: "filters", filters: { sources: ["website"], tags: ["vip"] } } });
expect("create: trims name, drops unknown fields, defaults", dto.name === "April offer" && !("extra" in dto) && dto.excludeOptedOut === true && dto.variables.length === 0);
expect("create: bad template id is a 400", throws(() => new CreateWhatsAppCampaignDto({ templateId: "nope" }))?.statusCode === 400);
expect("create: retarget needs its campaign", throws(() => new CreateWhatsAppCampaignDto({ templateId: id, audience: { mode: "retarget" } }))?.statusCode === 400);
expect("create: bad contact id is a 400 (was a 500 cast error)", throws(() => new CreateWhatsAppCampaignDto({ templateId: id, audience: { mode: "contacts", contactIds: ["x"] } }))?.statusCode === 400);
expect("create: unknown variable source refused", throws(() => new CreateWhatsAppCampaignDto({ templateId: id, variables: [{ key: "body:1", source: "password" }] }))?.statusCode === 400);
expect("update: partial", Object.keys(parseCampaignUpdate({ name: "New" })).join() === "name");
expect("update: empty name refused", throws(() => parseCampaignUpdate({ name: " " }))?.statusCode === 400);
expect("retarget segment", parseRetarget({ segment: "unread" }).segment === "unread" && throws(() => parseRetarget({ segment: "all" }))?.statusCode === 400);
expect("search is escaped", searchPattern("+91 (98") === "\\+91 \\(98" && searchPattern("   ") === "");
expect("search is capped", searchPattern("a".repeat(500)).length === 80);

// ── Overview (insights) ──────────────────────────────────────────────────────
const r = insightRates({ queued: 120, sent: 100, delivered: 80, read: 40, replied: 8, failed: 20, optedOut: 2 });
expect("insight rates", r.deliveredRate === 80 && r.readRate === 50 && r.replyRate === 10 && r.failRate === 16.7 && r.optOutRate === 2.5, r);
expect("insight rates with nothing sent are 0", Object.values(insightRates({ queued: 0, sent: 0, delivered: 0, read: 0, replied: 0, failed: 0, optedOut: 0 })).every((v) => v === 0));
expect("range defaults to 30d", parseInsightRange("7d") === "7d" && parseInsightRange("1y") === "30d" && parseInsightRange(undefined) === "30d");
expect("time zone checked", validTimeZone("Asia/Kolkata") === "Asia/Kolkata" && validTimeZone("Mars/Base") === "UTC" && validTimeZone("") === "UTC");

console.log(`\n${passed} checks passed`);
