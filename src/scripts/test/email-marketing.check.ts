import assert from "node:assert/strict";
import crypto from "node:crypto";

import { cleanSteps, cleanTrigger, delayOf } from "../../services/email-automation.service.js";
import { cleanGroupInput, rowsFromTable, rowsFromText } from "../../services/email-groups.service.js";
import { deliverabilityScore, kpisOf, ratesOf } from "../../services/email-insights.service.js";
import { cleanSignature } from "../../services/email-signature.service.js";
import { classifyBounce } from "../../utils/email-bounce.js";
import { emailClientOf } from "../../utils/email-client.js";
import { displayAddress, estimateValidationCost, offlineCheck, sendableAddress, verifyAddresses } from "../../utils/email-verify.js";
import { csvToTable, googleSheetCsvUrl, googleSheetToTable, guessMapping } from "../../utils/sheet-rows.js";
import { cleanDesignedEmailHtml, inlineEditorClasses } from "../../utils/html-sanitize.js";
import { isSnsUrl, snsStringToSign, verifySnsMessage } from "../../utils/sns-verify.js";

// Email marketing (N8): address checks, bounce types, SNS signatures, sheet import, groups,
// report maths, automations, signatures. No database, DNS or AWS.
// Run: npm run test:email-marketing

const code = async (fn: () => unknown) => {
  try {
    await fn();
    return "ok";
  } catch (e) {
    return (e as { code?: string }).code ?? "ERROR";
  }
};

// ── Free address checks ──
assert.equal(offlineCheck("asha@acme.com"), null);
assert.equal(offlineCheck("not-an-email")?.reason, "syntax");
assert.equal(offlineCheck("a..b@acme.com")?.reason, "syntax");
assert.equal(offlineCheck("x@mailinator.com")?.reason, "disposable");
assert.deepEqual(offlineCheck("Ravi@GMIAL.com"), { status: "invalid", reason: "typo", suggestion: "ravi@gmail.com" });

const lookups: string[] = [];
const fakeDns = async (domain: string) => {
  lookups.push(domain);
  return domain === "gone.example" ? ("none" as const) : domain === "flaky.example" ? ("error" as const) : ("ok" as const);
};
const verdicts = await verifyAddresses(
  ["a@acme.com", "b@acme.com", "info@acme.com", "x@gone.example", "y@flaky.example", "bad", "A@ACME.com"],
  { lookup: fakeDns },
);
assert.deepEqual(lookups.sort(), ["acme.com", "flaky.example", "gone.example"], "each domain looked up once");
assert.equal(verdicts.get("a@acme.com")?.status, "valid");
assert.equal(verdicts.get("info@acme.com")?.reason, "role");
assert.equal(verdicts.get("x@gone.example")?.reason, "no_mx");
assert.equal(verdicts.get("y@flaky.example")?.status, "unknown");
assert.equal(verdicts.get("bad")?.reason, "syntax");
assert.equal(verdicts.size, 6, "case-insensitive duplicates merged");

// International lists (e.g. a Spanish client's sheet).
assert.equal(sendableAddress("ana@compañía.es"), "ana@xn--compaa-7va5a.es", "accented domain → Punycode");
assert.equal(displayAddress("ana@xn--compaa-7va5a.es"), "ana@compañía.es", "shown readable again");
assert.equal(offlineCheck("ana@compañía.es"), null, "accented domain is fine");
assert.deepEqual(offlineCheck("josé@empresa.es"), { status: "invalid", reason: "intl_mailbox", suggestion: "jose@empresa.es" }, "accented mailbox can't be sent; plain one suggested");
assert.equal(offlineCheck("sumit@gmаil.com")?.reason, "lookalike", "Cyrillic а in gmail.com caught");
assert.equal(offlineCheck("jоhn@gmail.com")?.suggestion, "john@gmail.com");
assert.equal(sendableAddress("＂Ana＂ <Ana＠Empresa.es>;"), "ana@empresa.es", "full-width, brackets, quotes cleaned");
assert.equal(sendableAddress("​mailto:raj@kyra.in "), "raj@kyra.in", "invisible characters and mailto: removed");
const intl = await verifyAddresses(["ana@compañía.es", "ANA@XN--COMPAA-7VA5A.ES"], { lookup: async (d) => (d === "xn--compaa-7va5a.es" ? "ok" : "none") });
assert.equal(intl.size, 1, "same address in both spellings merged");
assert.equal(intl.get("ana@xn--compaa-7va5a.es")?.status, "valid", "domain checked in its Punycode form");
assert.equal(estimateValidationCost(2500), 25, "SES validation: $0.01 per address");

// ── Bounces: hard vs soft, in plain words ──
const bounce = (bounceType: string, bounceSubType: string, diagnosticCode = "") => ({ bounce: { bounceType, bounceSubType, bouncedRecipients: [{ emailAddress: "a@x.com", diagnosticCode }] } });
assert.deepEqual(
  (({ kind, label, smtp }) => ({ kind, label, smtp }))(classifyBounce(bounce("Permanent", "General", "smtp; 550 5.1.1 The email account that you tried to reach does not exist"))),
  { kind: "hard", label: "Mailbox not found", smtp: "550 5.1.1" },
);
assert.equal(classifyBounce(bounce("Transient", "General", "smtp; 452 4.2.2 The account is suspended by the administrator")).kind, "hard", "suspended mailbox (the leaver case) is hard even with a 4xx code");
assert.equal(classifyBounce(bounce("Transient", "General", "554 5.2.1 This account has been disabled")).label, "Account suspended or disabled");
assert.equal(classifyBounce(bounce("Transient", "MailboxFull", "552 5.2.2 Mailbox full")).label, "Mailbox full");
assert.equal(classifyBounce(bounce("Transient", "MailboxFull")).kind, "soft");
assert.equal(classifyBounce(bounce("Transient", "General", "421 4.4.2 Connection dropped")).label, "Temporary failure");
assert.equal(classifyBounce(bounce("Permanent", "Suppressed")).label, "On Amazon's do-not-send list (bounced before)");
assert.equal(classifyBounce(bounce("Transient", "MessageTooLarge")).label, "Message too large");

// ── SNS signatures ──
const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const pem = publicKey.export({ type: "spki", format: "pem" }).toString();
const msg: Record<string, unknown> = {
  Type: "Notification",
  MessageId: "m-1",
  TopicArn: "arn:aws:sns:ap-south-1:1:ses",
  Message: JSON.stringify({ notificationType: "Bounce" }),
  Timestamp: "2026-12-10T10:00:00.000Z",
  SignatureVersion: "2",
  SigningCertURL: "https://sns.ap-south-1.amazonaws.com/SimpleNotificationService-abc.pem",
};
msg.Signature = crypto.createSign("RSA-SHA256").update(snsStringToSign(msg)).sign(privateKey, "base64");
let fetched = 0;
const fetcher = async () => {
  fetched++;
  return pem;
};
assert.equal(await verifySnsMessage(msg, fetcher), true, "genuine message accepted");
assert.equal(await verifySnsMessage({ ...msg, Message: JSON.stringify({ notificationType: "Complaint" }) }, fetcher), false, "tampered body refused");
assert.equal(await verifySnsMessage({ ...msg, SigningCertURL: "https://evil.example.com/cert.pem" }, fetcher), false, "cert must come from Amazon SNS");
assert.equal(await verifySnsMessage({ ...msg, SigningCertURL: "http://sns.ap-south-1.amazonaws.com/x.pem" }, fetcher), false, "https only");
assert.equal(fetched, 1, "certificate cached");
assert.equal(isSnsUrl("https://sns.us-east-1.amazonaws.com/?Action=ConfirmSubscription"), true);
assert.equal(isSnsUrl("https://sns.us-east-1.amazonaws.com.evil.io/"), false);

// ── Sheets ──
const table = await csvToTable(Buffer.from("﻿Full Name,E-mail,Company\nAsha Rao,asha@acme.com,Acme\n,,\nRavi,RAVI@acme.com,=HYPERLINK(1)\n"));
assert.deepEqual(table.columns, ["Full Name", "E-mail", "Company"]);
assert.equal(table.rows.length, 2, "blank rows dropped");
const map = guessMapping(table);
assert.deepEqual(map, { email: 1, name: 0, firstName: null, lastName: null });
const { rows } = rowsFromTable(table, map);
assert.deepEqual(rows[0], { email: "asha@acme.com", name: "Asha Rao", fields: { "Full Name": "Asha Rao", Company: "Acme" } });
const headerless = await csvToTable(Buffer.from("a@x.com;Asha\nb@x.com;Ben\n"));
assert.deepEqual(headerless.columns, ["Column 1", "Column 2"], "no header row: columns are named");
assert.equal(headerless.rows.length, 2);
assert.equal(guessMapping(headerless).email, 0, "email column found by content");
assert.equal(
  googleSheetCsvUrl("https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789/edit#gid=42"),
  "https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789/export?format=csv&gid=42",
);
assert.equal(await code(() => googleSheetCsvUrl("https://evil.example.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789")), "GROUP_IMPORT_INVALID", "only docs.google.com");
assert.equal(
  await code(() => googleSheetToTable("https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789/edit", async () => ({ ok: true, status: 200, type: "text/html", body: Buffer.from("<html>Sign in</html>") }))),
  "GROUP_SHEET_PRIVATE",
  "private sheet explains how to share it",
);

// ── Groups ──
assert.deepEqual(cleanGroupInput({ name: "  Christmas   festival offer " }), { name: "Christmas festival offer" });
assert.equal(await code(() => cleanGroupInput({ name: "x" })), "GROUP_INVALID");
assert.equal(await code(() => cleanGroupInput({ name: "Promo", color: "neon" })), "GROUP_INVALID");
assert.deepEqual(rowsFromText("a@x.com, Ben <b@x.com>\nc@x.com"), [{ email: "a@x.com" }, { email: "b@x.com", name: "Ben" }, { email: "c@x.com" }]);

// ── Report maths ──
const now = { sent: 1000, delivered: 980, opened: 343, clicked: 76, bounced: 20, unsubscribed: 4, complained: 1 };
const before = { sent: 800, delivered: 790, opened: 237, clicked: 63, bounced: 10, unsubscribed: 2, complained: 0 };
assert.equal(ratesOf(now).openRate, 35);
assert.equal(ratesOf(now).bounceRate, 2);
const k = kpisOf(now, before);
assert.equal(k.sent.change, 25, "sent +25%");
assert.equal(k.openRate.change, 5, "rates change in points (35% vs 30%)");
assert.equal(kpisOf(now, { ...before, sent: 0, delivered: 0 }).openRate.change, null, "no earlier sends: no comparison");
assert.equal(deliverabilityScore({ ...now, complained: 0 }), 98);
assert.equal(deliverabilityScore(now), 88, "0.1% complaints (Amazon's warning line) costs 10 points");
assert.equal(deliverabilityScore({ ...now, complained: 0, bounced: 100, delivered: 900 }), 58, "high bounces pull the score down");
assert.equal(deliverabilityScore({ ...now, sent: 0 }), null);

// ── Inbox app / device ──
assert.deepEqual(emailClientOf("Mozilla/5.0 (Windows NT 5.1; rv:11.0) Gecko Firefox/11.0 (via ggpht.com GoogleImageProxy)"), { client: "Gmail", device: "unknown" });
assert.deepEqual(emailClientOf("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148"), { client: "Apple Mail", device: "mobile" });
assert.equal(emailClientOf("Microsoft Office/16.0 (Windows NT 10.0; Microsoft Outlook 16.0.1)").client, "Outlook");

// ── Automations ──
const steps = cleanSteps([
  { type: "wait", amount: 2, unit: "days" },
  { type: "send", subject: "Welcome\nback", html: "<p onclick=x>Hi</p><script>1</script>" },
  { type: "condition", condition: "opened_previous" },
  { type: "send", subject: "Follow-up", html: "<p>Still keen?</p>" },
]);
assert.equal(steps[1].subject, "Welcome back", "newlines removed from subjects");
assert.equal(steps[1].html, "<p>Hi</p>", "step HTML is sanitised");
assert.equal(delayOf(steps[0]), 2 * 86_400_000);
assert.equal(cleanSteps(steps, true).length, 4, "publishable");
assert.equal(await code(() => cleanSteps([{ type: "wait", amount: 2, unit: "days" }], true)), "AUTOMATION_INVALID", "needs a send step");
assert.equal(await code(() => cleanSteps([{ type: "condition", condition: "opened_previous" }, { type: "send", subject: "a", html: "<p>b</p>" }], true)), "AUTOMATION_INVALID", "condition needs an earlier send");
assert.equal(await code(() => cleanSteps([{ type: "wait", amount: 91, unit: "days" }])), "AUTOMATION_INVALID", "max 90 days");
assert.equal(await code(() => cleanSteps([{ type: "send", subject: "", html: "" }], true)), "AUTOMATION_INVALID", "send needs content to publish");
assert.equal(await code(() => cleanTrigger({ type: "group_joined" })), "AUTOMATION_INVALID", "group trigger needs a group");
assert.equal(cleanTrigger({ type: "lead_created" }).type, "lead_created");

// ── Signatures ──
assert.deepEqual(cleanSignature({ name: " Work ", html: '<p>Asha<img src="javascript:x"></p>' }), { name: "Work", html: "<p>Asha</p>" }, "unsafe picture dropped");
assert.equal(await code(() => cleanSignature({ name: "" })), "SIGNATURE_INVALID");

// ── Editor classes become inline styles; designs are untouched ──
assert.equal(inlineEditorClasses('<p class="ql-align-center">Hi</p>'), '<p style="text-align:center">Hi</p>');
assert.equal(inlineEditorClasses('<p class="ql-size-large hero" style="color:red;">X</p>'), '<p class="hero" style="color:red;font-size:1.5em">X</p>');
assert.equal(inlineEditorClasses('<table class="wrap" style="width:100%"><tr><td>x</td></tr></table>'), '<table class="wrap" style="width:100%"><tr><td>x</td></tr></table>');

// ── Designed HTML keeps styles, loses anything that runs ──
assert.equal(cleanDesignedEmailHtml('<td style="color:red" onmouseover="x()">A</td><script>alert(1)</script>'), '<td style="color:red">A</td>');
assert.equal(cleanDesignedEmailHtml('<a href="javascript:alert(1)">x</a><a href="https://a.co">y</a>'), '<a>x</a><a href="https://a.co">y</a>');
assert.equal(cleanDesignedEmailHtml('<style>.h{color:red}</style><iframe src="https://x"></iframe><p class="ql-align-right">Hi</p>'), '<style>.h{color:red}</style><p style="text-align:right">Hi</p>');

console.log("email-marketing: all checks passed");
process.exit(0);
