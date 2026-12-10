import assert from "node:assert/strict";
import { Types } from "mongoose";

import { AiComposeDto, AttachmentUploadDto, SendComposeEmailDto, attachmentPrefix } from "../../dtos/email-compose.dto.js";
import { allowAiCall, buildAiPrompt, ownAddressStatus, parseAiEmail, senderIdentity } from "../../services/email-compose.service.js";
import { buildRawEmail, destinationsOf, personalise } from "../../services/email-delivery.service.js";
import { emailHtmlToText, sanitizeEmailHtml } from "../../utils/html-sanitize.js";

// Compose window: input rules, HTML sanitising, AI parsing, the MIME message. No DB / SES / S3.
// Run: npm run test:email-compose

const ACC = new Types.ObjectId().toString();
const code = (fn: () => unknown) => {
  try {
    fn();
    return "ok";
  } catch (e) {
    return (e as { code?: string }).code ?? "ERROR";
  }
};
const now = new Date("2026-12-10T10:00:00Z");
const base = { to: ["A@x.com"], subject: "Hello", html: "<p>Hi {{name}}</p>" };

// ── Send DTO ──
const dto = new SendComposeEmailDto({ ...base, to: ["A@x.com", "a@x.com", "b@y.co"], cc: ["b@y.co", "c@z.io"], bcc: ["c@z.io", "d@w.in"] }, ACC, now);
assert.deepEqual(dto.to, ["a@x.com", "b@y.co"], "lower-cased, de-duplicated");
assert.deepEqual(dto.cc, ["c@z.io"], "cc drops people already in To");
assert.deepEqual(dto.bcc, ["d@w.in"], "bcc drops To and Cc");
assert.deepEqual(new SendComposeEmailDto({ emails: ["a@x.com"], subject: "s", html: "<p>x</p>" }, ACC, now).to, ["a@x.com"], "old { emails } still works");
assert.equal(code(() => new SendComposeEmailDto({ ...base, to: [] }, ACC, now)), "EMAIL_INVALID");
assert.equal(code(() => new SendComposeEmailDto({ ...base, to: ["not-an-email"] }, ACC, now)), "EMAIL_INVALID");
assert.equal(code(() => new SendComposeEmailDto({ ...base, to: ["a@x.com>, evil@x.com"] }, ACC, now)), "EMAIL_INVALID", "header injection in an address");
assert.equal(new SendComposeEmailDto({ ...base, subject: "Hi\r\nBcc: evil@x.com" }, ACC, now).subject, "Hi Bcc: evil@x.com", "newlines removed from subject");
assert.equal(code(() => new SendComposeEmailDto({ ...base, subject: "  " }, ACC, now)), "EMAIL_INVALID");
assert.equal(code(() => new SendComposeEmailDto({ ...base, html: "<p> </p>" }, ACC, now)), "EMAIL_INVALID");
assert.equal(code(() => new SendComposeEmailDto({ ...base, to: Array.from({ length: 51 }, (_, i) => `p${i}@x.com`) }, ACC, now)), "EMAIL_INVALID");
// Schedule
assert.equal(new SendComposeEmailDto({ ...base, scheduledAt: "2026-12-11T09:00:00Z" }, ACC, now).scheduledAt?.toISOString(), "2026-12-11T09:00:00.000Z");
assert.equal(code(() => new SendComposeEmailDto({ ...base, scheduledAt: "2026-12-10T09:00:00Z" }, ACC, now)), "EMAIL_INVALID", "past");
assert.equal(code(() => new SendComposeEmailDto({ ...base, scheduledAt: "2027-02-10T09:00:00Z" }, ACC, now)), "EMAIL_INVALID", "over 30 days");
// Attachments: only this workspace's folder, allowed types, 7 MB total
const file = (over: Record<string, unknown> = {}) => ({ key: `${attachmentPrefix(ACC)}u1/quote.pdf`, name: "quote.pdf", size: 1000, ...over });
assert.equal(new SendComposeEmailDto({ ...base, attachments: [file()] }, ACC, now).attachments[0].contentType, "application/pdf");
assert.equal(code(() => new SendComposeEmailDto({ ...base, attachments: [file({ key: `${attachmentPrefix(new Types.ObjectId().toString())}u1/quote.pdf` })] }, ACC, now)), "EMAIL_INVALID", "another workspace's file");
assert.equal(code(() => new SendComposeEmailDto({ ...base, attachments: [file({ key: `${attachmentPrefix(ACC)}../../secret` })] }, ACC, now)), "EMAIL_INVALID", "path traversal");
assert.equal(code(() => new SendComposeEmailDto({ ...base, attachments: [file({ name: "run.exe" })] }, ACC, now)), "EMAIL_INVALID", "executable");
assert.equal(code(() => new SendComposeEmailDto({ ...base, attachments: [file({ size: 4e6 }), file({ size: 4e6 })] }, ACC, now)), "EMAIL_INVALID", "over 7 MB total");
assert.equal(new AttachmentUploadDto({ fileName: "../../Price list.XLSX", size: 2048 }).fileName, "Price list.XLSX");
assert.equal(code(() => new AttachmentUploadDto({ fileName: "a.html", size: 10 })), "EMAIL_INVALID");
assert.equal(code(() => new AttachmentUploadDto({ fileName: "a.pdf", size: 8 * 1024 * 1024 })), "EMAIL_INVALID");

// ── Sanitiser ──
const xss = [
  `<script>alert(1)</script><p>ok</p>`,
  `<img src=x onerror=alert(1)>`,
  `<a href="javascript:alert(1)">x</a>`,
  `<a href="java\tscript:alert(1)">x</a>`,
  `<iframe src="https://evil"></iframe>`,
  `<p onclick="alert(1)" style="background:url(javascript:x)">x</p>`,
  `<svg><script>alert(1)</script></svg>`,
  `<img src="data:image/svg+xml;base64,PHN2Zz4=">`,
  `<<script>script>alert(1)<</script>/script>`,
];
for (const input of xss) {
  const out = sanitizeEmailHtml(input);
  assert.ok(!/<script|onerror|onclick|javascript:|<iframe|<svg|data:/i.test(out), `unsafe left in: ${input} → ${out}`);
}
assert.equal(sanitizeEmailHtml(`<p class="ql-align-center">Hi <strong>there</strong></p>`), `<p style="text-align:center">Hi <strong>there</strong></p>`);
assert.equal(sanitizeEmailHtml(`<a href="https://kyra.in/x?a=1&b=2">link</a>`), `<a href="https://kyra.in/x?a=1&amp;b=2" target="_blank" rel="noopener noreferrer">link</a>`);
assert.equal(sanitizeEmailHtml("1 < 2"), "1 &lt; 2");
assert.equal(emailHtmlToText("<p>Hi</p><ul><li>One</li><li>Two</li></ul>"), "Hi\n• One\n• Two");

// ── AI ──
assert.equal(code(() => new AiComposeDto({ action: "write", prompt: "" })), "EMAIL_INVALID");
assert.equal(code(() => new AiComposeDto({ action: "shorten", html: "<p></p>" })), "EMAIL_INVALID");
assert.equal(code(() => new AiComposeDto({ action: "hack" })), "EMAIL_INVALID");
const prompt = buildAiPrompt(new AiComposeDto({ action: "write", prompt: "follow up after the demo" }), { senderName: "Asha", recipient: { name: "Ravi" } });
assert.ok(prompt.includes("follow up after the demo") && prompt.includes("Ravi"));
assert.deepEqual(parseAiEmail('```json\n{"subject":"Demo","html":"<p>Hi</p><script>x</script>"}\n```'), { subject: "Demo", html: "<p>Hi</p>" });
assert.equal(parseAiEmail("not json"), null);
assert.equal(parseAiEmail('{"subject":"x","html":""}'), null);
let allowed = 0;
for (let i = 0; i < 20; i++) if (allowAiCall("u-limit", 1_000)) allowed++;
assert.equal(allowed, 12, "12 AI calls a minute per user");
assert.equal(allowAiCall("u-limit", 62_000), true, "window resets");

// ── Sender + MIME ──
const who = senderIdentity({ id: "u", name: "Asha Rao", email: "asha@northstar.in" }, "Northstar");
assert.equal(who.fromName, "Asha Rao via Northstar", "shared address says who it's really from");
assert.equal(who.replyTo, "asha@northstar.in");
assert.equal(who.own, false);
const own = senderIdentity({ id: "u", name: "Asha Rao", email: "asha@northstar.in" }, "Northstar", true);
assert.deepEqual([own.fromEmail, own.fromName, own.own], ["asha@northstar.in", "Asha Rao", true], "connected address sends as the person");
assert.equal(await ownAddressStatus("sumit@gmail.com", async () => ({})), "personal", "gmail can't be verified");
assert.equal(await ownAddressStatus("a@verified.in", async () => ({ "verified.in": "Success" })), "connected", "domain verified");
assert.equal(await ownAddressStatus("b@waiting.in", async () => ({ "waiting.in": "Pending" })), "pending");
assert.equal(await ownAddressStatus("c@nothing.in", async () => ({})), "not_connected");
assert.equal(await ownAddressStatus("d@denied.in", async () => { throw new Error("AccessDenied"); }), "unknown", "SES refusal doesn't break compose");
assert.equal(personalise("<p>Hi {{ name }}</p>", ["ananya.rao@x.com"]), "<p>Hi Ananya</p>");
assert.equal(personalise("<p>Hi {{name}}</p>", ["a@x.com", "b@x.com"]), "<p>Hi there</p>");
assert.equal(personalise("<p>Hi {{name}}</p>", ["a@x.com"], "Ravi <b>"), "<p>Hi Ravi b</p>");

async function main() {
  const activity = { _id: "1", to: "a@x.com, b@y.co", cc: ["c@z.io"], bcc: ["secret@w.in"], fromEmail: "support@kyra.in", name: "Asha Rao · Northstar", replyTo: "asha@northstar.in", subject: "Quote", html: "<p>Hi {{name}}</p>", status: "queued" };
  const raw = (await buildRawEmail(activity, [{ filename: "quote.pdf", contentType: "application/pdf", content: Buffer.from("%PDF-1.4") }], "Ravi")).toString();
  assert.match(raw, /^From: =\?UTF-8\?Q\?Asha_Rao_=C2=B7_Northstar\?= <support@kyra\.in>/m, "name encoded for the header");
  assert.match(raw, /^To: a@x\.com, b@y\.co/m);
  assert.match(raw, /^Cc: c@z\.io/m);
  assert.doesNotMatch(raw, /secret@w\.in/, "Bcc never appears in the message");
  assert.match(raw, /^Reply-To: asha@northstar\.in/m);
  assert.match(raw, /filename=quote\.pdf/);
  assert.match(raw, /Hi Ravi/);
  assert.deepEqual(destinationsOf(activity), ["a@x.com", "b@y.co", "c@z.io", "secret@w.in"]);
  console.log("email-compose: all checks passed");
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
