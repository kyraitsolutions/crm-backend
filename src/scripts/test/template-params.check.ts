/**
 * Template parameter check before sending to Meta.
 *   npx tsx src/scripts/test/template-params.check.ts
 */
import { missingTemplateParams } from "../../modules/whatsapp/messages/utils/verify-template-params.js";

const expect = (label: string, cond: boolean, detail?: unknown) => {
  if (!cond) throw new Error(`${label}: ${JSON.stringify(detail)}`);
  console.log(`ok  ${label}`);
};

const plain = { components: [{ type: "BODY", text: "Thanks for reaching out!" }] };
expect("no-variable template needs nothing", missingTemplateParams(plain, []).length === 0);

const named = { components: [{ type: "BODY", text: "Hi {{first_name}}, your order {{order_id}} ships. Bye {{first_name}}" }] };
expect("named: missing both", missingTemplateParams(named, []).join() === "2 message values", missingTemplateParams(named, []));
expect(
  "named: duplicate variable counted once",
  missingTemplateParams(named, [
    { type: "body", parameters: [{ type: "text", parameter_name: "first_name", text: "Asha" }, { type: "text", parameter_name: "order_id", text: "A1" }] },
  ]).length === 0,
);
expect(
  "blank value is still missing",
  missingTemplateParams(named, [{ type: "body", parameters: [{ type: "text", text: "Asha" }, { type: "text", text: "  " }] }]).join() === "1 message value",
);

const media = {
  components: [
    { type: "HEADER", format: "IMAGE" },
    { type: "BODY", text: "Hello {{1}}" },
    { type: "BUTTONS", buttons: [{ type: "URL", text: "Track", url: "https://x.test/t/{{1}}" }, { type: "COPY_CODE", text: "Copy" }, { type: "QUICK_REPLY", text: "Stop" }] },
  ],
};
const none = missingTemplateParams(media, []);
expect("media header, body, url + code buttons all reported", none.length === 4, none);
expect(
  "complete media template passes",
  missingTemplateParams(media, [
    { type: "header", parameters: [{ type: "image", image: { link: "https://x.test/a.png" } }] },
    { type: "body", parameters: [{ type: "text", text: "Asha" }] },
    { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: "abc" }] },
    { type: "button", sub_type: "copy_code", index: "1", parameters: [{ type: "coupon_code", coupon_code: "SAVE10" }] },
  ]).length === 0,
);
expect("unknown template is not blocked", missingTemplateParams(null, []).length === 0);
