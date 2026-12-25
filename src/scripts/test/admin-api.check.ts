import assert from "node:assert/strict";
import crypto from "node:crypto";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";

// End-to-end check of the Kyra admin API against a running server and a LOCAL database:
// sign-in (Google and password), team, roles, clients, plans, add-ons, offers, the calculator, subscriptions,
// invoices (issue, pay, cancel), the Razorpay webhook, audit log, dashboard, and bulk client
// actions (pause, resume, end, delete, restore, email).
//
// It wipes and seeds its own database, so it refuses to run on anything but localhost.
// Run (PowerShell or bash), with the API started on the same DATABASE_URL:
//   DATABASE_URL=mongodb://127.0.0.1:27017/kyra_admin_e2e ADMIN_TEST_URL=http://localhost:4610 \
//   RAZORPAY_WEBHOOK_SECRET=e2e-webhook-secret ADMIN_JWT_SECRET=e2e-admin-secret \
//   ADMIN_GOOGLE_TEST_MODE=e2e GOOGLE_CLIENT_ID=e2e.apps.googleusercontent.com npm run test:admin-api
// Start the API with REDIS_HOST=127.0.0.1 REDIS_PORT=6390 (nothing there) so the test never writes
// sign-in counters to a shared Redis; the guards fail open, so sign-ins just take ~1.5s longer.
// (the server needs the same ADMIN_GOOGLE_TEST_MODE=e2e: it then accepts `e2e:<email>:<googleId>`
// as a Google credential, and only outside production).

const BASE = (process.env.ADMIN_TEST_URL || "http://localhost:4610").replace(/\/+$/, "");
const DB = process.env.DATABASE_URL || "";
const WEBHOOK_SECRET = process.env.RAZORPAY_WEBHOOK_SECRET || "";

if (!/^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(DB)) {
  console.error("Refusing to run: DATABASE_URL must be a local mongodb://127.0.0.1/… database (this test wipes it).");
  process.exit(1);
}

type Res = { status: number; body: any };
async function call(method: string, path: string, token?: string, body?: unknown, extraHeaders: Record<string, string> = {}): Promise<Res> {
  const res = await fetch(`${BASE}/api${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...extraHeaders },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
  const text = await res.text();
  let json: any = text;
  try {
    json = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  return { status: res.status, body: json };
}
const expect = (res: Res, status: number, label: string) => {
  assert.equal(res.status, status, `${label}: expected ${status}, got ${res.status} ${JSON.stringify(res.body?.responseMessage ?? res.body).slice(0, 300)}`);
  return res.body?.result;
};
const google = (email: string, googleId: string) => ({ credential: `e2e:${email}:${googleId}` });

async function main() {
  await mongoose.connect(DB);
  await mongoose.connection.dropDatabase();
  const { AdminUser } = await import("../../admin/models/admin-user.model.js");
  const { Plan } = await import("../../models/subscription.model.js");
  const { Organization } = await import("../../models/organization.model.js");
  const { UserModel } = await import("../../models/user.model.js");
  const { UserProfileModel } = await import("../../models/userProfile.model.js");
  const { OrganizationSubscription } = await import("../../models/organization-subscription.model.js");
  const { Invoice } = await import("../../shared/billing/models/invoice.model.js");
  const { SubscriptionService } = await import("../../services/subscription.service.js");

  // ── Seed: the first super admin (as admin:bootstrap makes it), a trial plan, a client on trial ──
  await AdminUser.create({ name: "Kyra Support", email: "support@kyraitsolutions.com", role: "SUPER_ADMIN", status: "active" });
  const trial = await Plan.create({ code: "trial", name: "Trial", isTrial: true, isPublic: false, price: { monthly: 0, annually: 0 }, limits: { teamMembers: 3 } });
  const owner = await UserModel.create({ email: "owner@acme.test" });
  await UserProfileModel.create({ userId: owner._id, firstName: "Asha", lastName: "Rao", phone: "+91 90000 00001" });
  const org = await Organization.create({ name: "Acme Traders", email: "hello@acme.test", slug: "acme-traders", createdBy: owner._id, address: { state: "Uttar Pradesh", country: "India" } });
  const now = new Date();
  await OrganizationSubscription.create({ organizationId: org._id, planId: trial._id, planCode: "trial", status: "trialing", trialStartAt: now, trialEndAt: new Date(now.getTime() + 5 * 86400_000), currentPeriodStart: now, currentPeriodEnd: new Date(now.getTime() + 5 * 86400_000) });
  const orgId = String(org._id);

  // ── Auth ──
  expect(await call("GET", "/admin/dashboard/overview"), 401, "no token");
  const clientToken = jwt.sign({ userId: String(owner._id), email: owner.email }, process.env.JWT_SECRET || "default-secret", { expiresIn: "1h" });
  expect(await call("GET", "/admin/dashboard/overview", clientToken), 401, "client CRM token refused");
  const config = expect(await call("GET", "/admin/auth/config"), 200, "sign-in config");
  assert.equal(config.googleClientId, "e2e.apps.googleusercontent.com");
  expect(await call("POST", "/admin/auth/google", undefined, { credential: "not-a-google-token" }), 401, "bad Google token");
  expect(await call("POST", "/admin/auth/google", undefined, google("someone@gmail.com", "g-outsider")), 403, "non-Kyra Google account");
  expect(await call("POST", "/admin/auth/google", undefined, google("nobody@kyraitsolutions.com", "g-nobody")), 403, "Kyra email not on the team");
  const accepted = expect(await call("POST", "/admin/auth/google", undefined, google("support@kyraitsolutions.com", "g-support")), 200, "first Google sign-in");
  let superToken: string = accepted.token;
  assert.ok(accepted.permissions.includes("team.manage"));
  superToken = expect(await call("POST", "/admin/auth/google", undefined, google("SUPPORT@kyraitsolutions.com", "g-support")), 200, "sign in again").token;
  expect(await call("POST", "/admin/auth/google", undefined, google("support@kyraitsolutions.com", "g-someone-else")), 403, "email tied to its first Google account");
  const me = expect(await call("PATCH", "/admin/auth/me", superToken, { phone: "+91 80770 47639", jobTitle: "Founder" }), 200, "update me");
  assert.equal(me.admin.phone, "+91 80770 47639");
  assert.equal(me.admin.hasPassword, false);

  // ── Password sign-in, alongside Google ──
  const SUPPORT = "support@kyraitsolutions.com";
  expect(await call("POST", "/admin/auth/login", undefined, { email: SUPPORT, password: "KyraAdmin2026" }), 401, "no password set yet");
  expect(await call("POST", "/admin/auth/password", superToken, { newPassword: "short" }), 400, "weak password refused");
  const withPassword = expect(await call("POST", "/admin/auth/password", superToken, { newPassword: "KyraAdmin2026" }), 200, "add a first password (no current one needed)");
  assert.equal(withPassword.admin.hasPassword, true);
  expect(await call("GET", "/admin/auth/me", superToken), 401, "adding a password signs out other sessions");
  superToken = withPassword.token;
  expect(await call("POST", "/admin/auth/login", undefined, { email: SUPPORT, password: "WrongPass123" }), 401, "wrong password");
  expect(await call("POST", "/admin/auth/login", undefined, { email: "nobody@kyraitsolutions.com", password: "KyraAdmin2026" }), 401, "unknown email, same answer");
  superToken = expect(await call("POST", "/admin/auth/login", undefined, { email: "Support@KyraITSolutions.com", password: "KyraAdmin2026" }), 200, "sign in with password").token;
  expect(await call("POST", "/admin/auth/password", superToken, { newPassword: "KyraAdmin2027" }), 400, "change needs the current password");
  expect(await call("POST", "/admin/auth/password", superToken, { currentPassword: "WrongPass123", newPassword: "KyraAdmin2027" }), 400, "wrong current password");
  superToken = expect(await call("POST", "/admin/auth/password", superToken, { currentPassword: "KyraAdmin2026", newPassword: "KyraAdmin2027" }), 200, "change password").token;
  const forgot = expect(await call("POST", "/admin/auth/password/forgot", undefined, { email: SUPPORT }), 200, "forgot password");
  assert.equal(forgot.sent, true);
  expect(await call("POST", "/admin/auth/password/forgot", undefined, { email: "nobody@kyraitsolutions.com" }), 200, "forgot: same answer for unknown email");
  if (forgot.devLink) {
    const resetToken = decodeURIComponent(String(forgot.devLink).split("#token=")[1] || "");
    const reset = expect(await call("POST", "/admin/auth/password/reset", undefined, { token: resetToken, password: "KyraAdmin2028" }), 200, "reset from the email link");
    superToken = reset.token;
    expect(await call("POST", "/admin/auth/password/reset", undefined, { token: resetToken, password: "KyraAdmin2029" }), 410, "reset link works once");
    expect(await call("POST", "/admin/auth/login", undefined, { email: SUPPORT, password: "KyraAdmin2028" }), 200, "sign in with the reset password");
  } else {
    console.log("(reset email was sent, so the reset-link step was skipped)");
  }
  expect(await call("POST", "/admin/auth/password/reset", undefined, { token: "x".repeat(43), password: "KyraAdmin2030" }), 410, "made-up reset link");
  superToken = expect(await call("POST", "/admin/auth/google", undefined, google(SUPPORT, "g-support")), 200, "Google still works with a password set").token;

  // ── Team: invite a support member, role limits, guard rails ──
  expect(await call("POST", "/admin/team", superToken, { name: "Outsider", email: "someone@gmail.com", role: "ADMIN" }), 400, "non-Kyra email refused");
  const invited = expect(await call("POST", "/admin/team", superToken, { name: "Riya Support", email: "riya@kyraitsolutions.com", role: "SUPPORT" }), 201, "invite member");
  assert.ok(invited.signInUrl?.endsWith("/login"), "invite says where to sign in");
  expect(await call("POST", "/admin/team", superToken, { name: "Riya Again", email: "riya@kyraitsolutions.com", role: "SUPPORT" }), 409, "duplicate invite");
  const supportToken = expect(await call("POST", "/admin/auth/google", undefined, google("riya@kyraitsolutions.com", "g-riya")), 200, "member joins with Google").token;
  expect(await call("GET", "/admin/clients", supportToken), 200, "support can see clients");
  expect(await call("POST", "/admin/plans", supportToken, { code: "x", name: "X", price: { monthly: 1, annually: 1 } }), 403, "support can't edit plans");
  expect(await call("GET", "/admin/audit", supportToken), 403, "support can't read audit");
  const superId = accepted.admin.id;
  expect(await call("PATCH", `/admin/team/${superId}`, superToken, { role: "ADMIN" }), 403, "can't change own role");
  expect(await call("PATCH", `/admin/team/${superId}`, superToken, { status: "disabled" }), 403, "can't disable self");
  const team = expect(await call("GET", "/admin/team", superToken), 200, "team list");
  assert.equal(team.docs.length, 2);

  // ── Plans, add-ons, offers ──
  const catalog = expect(await call("GET", "/admin/plans/catalog", superToken), 200, "catalog").doc;
  assert.ok(catalog.limits.some((l: any) => l.key === "teamMembers"));
  const pro = expect(
    await call("POST", "/admin/plans", superToken, { code: "pro", name: "Pro", isPublic: true, price: { monthly: 4999, annually: 49990 }, featureMap: { CHATBOTS: true }, limits: { teamMembers: 5, leadsPerMonth: -1 }, pricesIncludeTax: false }),
    201,
    "create plan",
  ).doc;
  expect(await call("POST", "/admin/plans", superToken, { code: "pro", name: "Pro 2", price: { monthly: 1, annually: 1 } }), 409, "duplicate plan code");
  expect(await call("PATCH", `/admin/plans/${String(trial._id)}`, superToken, { code: "trial-new" }), 400, "system plan code locked");
  const updated = expect(await call("PATCH", `/admin/plans/${pro.id}`, superToken, { description: "For growing teams", limits: { teamMembers: 6, leadsPerMonth: -1 } }), 200, "update plan").doc;
  assert.equal(updated.limits.teamMembers, 6);
  // An edit only changes what it sends (regression: partial edits used to reset fields to defaults).
  assert.equal(updated.isPublic, true);
  assert.equal(updated.pricesIncludeTax, false);
  assert.equal(updated.featureMap.CHATBOTS, true);
  const copy = expect(await call("POST", `/admin/plans/${pro.id}/duplicate`, superToken), 201, "duplicate plan").doc;
  assert.equal(copy.isActive, false);
  expect(await call("DELETE", `/admin/plans/${copy.id}`, superToken), 200, "delete unused copy");
  expect(await call("PATCH", `/admin/plans/${String(trial._id)}/status`, superToken, { isActive: false }), 409, "trial plan can't be archived");

  // ── Feature catalog: built-in features, new ones (coming soon), plans checked against it ──
  const features = expect(await call("GET", "/admin/features", superToken), 200, "feature catalog");
  assert.equal(features.docs.filter((f: any) => f.isSystem).length, 7, "the 7 built-in features are there");
  assert.deepEqual(features.docs.find((f: any) => f.key === "CHATBOTS").usedBy.plans, ["Pro"]);
  expect(await call("POST", "/admin/features", supportToken, { key: "x_y", label: "X" }), 403, "support can't add features");
  expect(await call("POST", "/admin/features", superToken, { key: "9bad", label: "Bad" }), 400, "bad feature key");
  const ga = expect(await call("POST", "/admin/features", superToken, { key: "google_analytics", label: "Google Analytics", group: "google", sortOrder: 80 }), 201, "add a feature").doc;
  assert.equal(ga.key, "GOOGLE_ANALYTICS");
  assert.equal(ga.status, "coming_soon", "new features start as coming soon");
  assert.equal(ga.enforced, false, "nothing in the CRM checks it yet");
  expect(await call("POST", "/admin/features", superToken, { key: "GOOGLE_ANALYTICS", label: "Again" }), 409, "duplicate feature key");
  const catalogDoc = expect(await call("GET", "/admin/plans/catalog", superToken), 200, "plan catalog").doc;
  assert.ok(catalogDoc.features.some((f: any) => f.key === "GOOGLE_ANALYTICS" && f.group === "google"), "plan editor sees the new feature");
  expect(await call("PATCH", `/admin/plans/${pro.id}`, superToken, { featureMap: { CHATBOTS: true, MADE_UP: true } }), 400, "unknown feature refused");
  expect(await call("PATCH", `/admin/plans/${pro.id}`, superToken, { featureMap: { CHATBOTS: true, GOOGLE_ANALYTICS: true } }), 200, "plan includes the new feature");
  expect(await call("DELETE", `/admin/features/${ga.id}`, superToken), 409, "a feature in use can't be deleted");
  const chatbotsId = features.docs.find((f: any) => f.key === "CHATBOTS").id;
  expect(await call("PATCH", `/admin/features/${chatbotsId}`, superToken, { status: "retired" }), 400, "built-in features stay live");
  expect(await call("DELETE", `/admin/features/${chatbotsId}`, superToken), 409, "built-in features can't be deleted");

  // ── Public plan cards (website + CRM pricing page): public, non-trial, in sort order ──
  expect(await call("PATCH", `/admin/plans/${pro.id}`, superToken, { sortOrder: 10 }), 200, "order Pro second");
  const cheap = expect(await call("POST", "/admin/plans", superToken, { code: "starter", name: "Starter", isPublic: true, sortOrder: 5, price: { monthly: 999, annually: 9990 }, limits: { teamMembers: 2 } }), 201, "second public plan").doc;
  const feed = expect(await call("GET", "/public/plans"), 200, "public plans, no sign-in").doc;
  assert.deepEqual(feed.plans.map((p: any) => p.code), ["starter", "pro"], "sorted by the admin's sort order");
  const proCard = feed.plans.find((p: any) => p.code === "pro");
  assert.equal(proCard.yearlySavingPercent, 17);
  assert.ok(proCard.limits.some((l: any) => l.text === "Unlimited leads per month"));
  assert.deepEqual(proCard.features.find((f: any) => f.key === "GOOGLE_ANALYTICS"), { key: "GOOGLE_ANALYTICS", label: "Google Analytics", group: "google", included: true, comingSoon: true });
  assert.ok(!feed.plans.some((p: any) => p.code === "trial"), "the trial plan isn't listed");
  assert.ok(feed.groups.some((g: any) => g.key === "google"));
  expect(await call("PATCH", `/admin/plans/${cheap.id}`, superToken, { featureMap: { GOOGLE_ANALYTICS: true } }), 200, "Starter includes it too");
  expect(await call("PATCH", `/admin/plans/${pro.id}`, superToken, { featureMap: { CHATBOTS: true } }), 200, "Pro drops it");
  expect(await call("PATCH", `/admin/features/${ga.id}`, superToken, { status: "retired" }), 200, "retire a feature");
  expect(await call("PATCH", `/admin/plans/${pro.id}`, superToken, { featureMap: { CHATBOTS: true, GOOGLE_ANALYTICS: true } }), 400, "a retired feature can't be switched on");
  expect(await call("PATCH", `/admin/plans/${cheap.id}`, superToken, { description: "Small teams", featureMap: { GOOGLE_ANALYTICS: true } }), 200, "a plan that has a retired feature keeps it and still saves");
  assert.ok(!expect(await call("GET", "/public/plans"), 200, "public plans").doc.features.some((f: any) => f.key === "GOOGLE_ANALYTICS"), "retired features leave the pricing pages");
  expect(await call("PATCH", `/admin/plans/${cheap.id}/status`, superToken, { isActive: false }), 200, "archive the second plan");

  const seat = expect(await call("POST", "/admin/addons", superToken, { code: "seat", name: "Extra seat", unitLabel: "per user", price: { monthly: 299, yearly: 2990 }, limitIncrements: { teamMembers: 1 } }), 201, "create add-on").doc;
  assert.equal(seat.code, "SEAT");
  const offer = expect(await call("POST", "/admin/coupons", superToken, { code: "launch20", name: "Launch offer", discountType: "percent", value: 20, planIds: [pro.id] }), 201, "create offer").doc;
  expect(await call("POST", "/admin/coupons", superToken, { code: "bad", name: "Bad", discountType: "percent", value: 120 }), 400, "percent over 100");
  expect(await call("POST", "/admin/coupons/validate", superToken, { code: "LAUNCH20", planId: String(trial._id) }), 400, "offer limited to Pro");

  // ── Calculator ──
  const q = expect(
    await call("POST", "/admin/subscriptions/quote", superToken, { organizationId: orgId, planId: pro.id, interval: "monthly", cycles: 3, addons: [{ addonId: seat.id, quantity: 2 }], couponCode: "launch20" }),
    200,
    "quote",
  ).doc;
  // (4999 × 3 + 299 × 3 × 2) = 16791, −20% = 13432.80, + 18% GST (UP client: CGST+SGST)
  assert.equal(q.quote.subtotal, 16791);
  assert.equal(q.quote.discount.amount, 3358.2);
  assert.equal(q.quote.taxes.length, 2);
  assert.equal(q.quote.total, 15850.7);
  assert.equal(q.quote.limits.teamMembers, 8);

  // ── Clients ──
  const clients = expect(await call("GET", "/admin/clients?search=acme", superToken), 200, "client search");
  assert.equal(clients.docs.length, 1);
  assert.equal(clients.docs[0].owner.email, "owner@acme.test");
  assert.equal(clients.docs[0].subscription.status, "trialing");
  expect(await call("GET", "/admin/clients?status=active", superToken), 200, "filter by status");
  const summary = expect(await call("GET", "/admin/clients/summary", superToken), 200, "client summary").doc;
  assert.equal(summary.trialing, 1);
  expect(await call("PATCH", `/admin/clients/${orgId}`, supportToken, { taxId: "BAD" }), 400, "GSTIN format");
  const edited = expect(await call("PATCH", `/admin/clients/${orgId}`, supportToken, { billingEmail: "accounts@acme.test", taxId: "27aapfu0939f1zv", address: { state: "Maharashtra" } }), 200, "support edits company").doc;
  assert.equal(edited.organization.taxId, "27AAPFU0939F1ZV");
  assert.equal(edited.organization.address.country, "India"); // other address fields kept
  const ownerEdit = expect(await call("PATCH", `/admin/clients/${orgId}/owner`, supportToken, { jobTitle: "Director" }), 200, "edit owner").doc;
  assert.equal(ownerEdit.owner.jobTitle, "Director");
  expect(await call("POST", `/admin/clients/${orgId}/subscription`, supportToken, { planId: pro.id }), 403, "support can't sell");

  // ── Subscription sold by invoice, starts on payment ──
  const sold = expect(
    await call("POST", `/admin/clients/${orgId}/subscription`, superToken, {
      planId: pro.id,
      interval: "yearly",
      cycles: 1,
      customPrice: 40000,
      addons: [{ addonId: seat.id, quantity: 3 }],
      limitOverrides: { leadsPerMonth: 50000 },
      activation: "on_payment",
      invoice: { create: true, send: true, notes: "Thanks for choosing Kyra." },
    }),
    201,
    "sell subscription",
  ).doc;
  assert.equal(sold.activated, false);
  assert.match(sold.invoice.number, /^KYRA\/\d{2}-\d{2}\/0001$/);
  assert.equal(sold.invoice.status, "issued");
  assert.equal(sold.invoice.customer.email, "accounts@acme.test");
  assert.equal(sold.invoice.taxes[0].label, "IGST 18%"); // client moved to Maharashtra
  assert.ok(sold.delivery.paymentLinkError, "no Razorpay locally: told so");
  let sub = await OrganizationSubscription.findOne({ organizationId: org._id }).lean();
  assert.equal(sub?.planCode, "trial", "plan waits for payment");

  const paid = expect(await call("POST", `/admin/invoices/${sold.invoice.id}/mark-paid`, superToken, { method: "bank_transfer", reference: "UTR123" }), 200, "mark paid").doc;
  assert.equal(paid.status, "paid");
  expect(await call("POST", `/admin/invoices/${sold.invoice.id}/mark-paid`, superToken, { method: "upi" }), 200, "mark paid twice is harmless");
  sub = await OrganizationSubscription.findOne({ organizationId: org._id }).lean();
  assert.equal(sub?.planCode, "pro");
  assert.equal(sub?.status, "active");
  assert.equal(sub?.customPrice, 40000);
  assert.equal(sub?.billingInterval, "yearly");

  // What the client app now enforces: plan 6 seats + 3 bought, leads override.
  const snapshot = await new SubscriptionService().getSnapshot(orgId);
  assert.equal(snapshot.limits.teamMembers, 9);
  assert.equal(snapshot.limits.leadsPerMonth, 50000);
  assert.equal(snapshot.plan?.code, "pro");

  // ── Extend, status, custom terms ──
  const extended = expect(await call("POST", `/admin/clients/${orgId}/subscription/extend`, superToken, { days: 15, reason: "Goodwill" }), 200, "extend").doc;
  assert.ok(new Date(extended.currentPeriodEnd).getTime() > new Date(sub!.currentPeriodEnd).getTime());
  expect(await call("PATCH", `/admin/clients/${orgId}/subscription/status`, superToken, { cancelAtPeriodEnd: true }), 200, "cancel at period end");
  const terms = expect(await call("PATCH", `/admin/clients/${orgId}/subscription/terms`, superToken, { customPrice: 38000, limitOverrides: { teamMembers: 20 } }), 200, "terms").doc;
  assert.equal(terms.customPrice, 38000);
  assert.equal((await new SubscriptionService().getSnapshot(orgId)).limits.teamMembers, 20);

  // ── One-off invoices: draft, edit, delete; send + cancel ──
  const draft = expect(await call("POST", "/admin/invoices", superToken, { organizationId: orgId, lines: [{ description: "WhatsApp setup", quantity: 1, unitPrice: 3000 }] }), 201, "draft").doc;
  assert.equal(draft.number, null);
  const edited2 = expect(await call("PATCH", `/admin/invoices/${draft.id}`, superToken, { lines: [{ description: "WhatsApp setup", quantity: 2, unitPrice: 3000 }], discount: { type: "flat", value: 1000 } }), 200, "edit draft").doc;
  assert.equal(edited2.subtotal, 6000);
  assert.equal(edited2.total, 5900); // (6000 − 1000) + 18%
  expect(await call("DELETE", `/admin/invoices/${draft.id}`, superToken), 200, "delete draft");
  const draft2 = expect(await call("POST", "/admin/invoices", superToken, { organizationId: orgId, lines: [{ description: "Training", quantity: 1, unitPrice: 2000 }], dueInDays: 3 }), 201, "draft 2").doc;
  const sent2 = expect(await call("POST", `/admin/invoices/${draft2.id}/send`, superToken, {}), 200, "send").doc;
  assert.match(sent2.number, /\/0002$/);
  expect(await call("PATCH", `/admin/invoices/${draft2.id}`, superToken, { lines: [{ description: "x", quantity: 1, unitPrice: 1 }] }), 409, "sent amounts locked");
  expect(await call("DELETE", `/admin/invoices/${draft2.id}`, superToken), 409, "sent can't be deleted");
  expect(await call("POST", `/admin/invoices/${draft2.id}/void`, superToken, { reason: "Raised by mistake" }), 200, "void");

  // ── Razorpay webhook marks an invoice paid ──
  const draft3 = expect(await call("POST", "/admin/invoices", superToken, { organizationId: orgId, lines: [{ description: "Extra training", quantity: 1, unitPrice: 1500 }] }), 201, "draft 3").doc;
  expect(await call("POST", `/admin/invoices/${draft3.id}/send`, superToken, {}), 200, "send 3");
  await Invoice.updateOne({ _id: draft3.id }, { $set: { "payment.razorpayPaymentLinkId": "plink_e2e_1", "payment.shortUrl": "https://rzp.io/i/e2e" } });
  const event = JSON.stringify({ id: "evt_e2e_1", event: "payment_link.paid", payload: { payment_link: { entity: { id: "plink_e2e_1", notes: {} } }, payment: { entity: { id: "pay_e2e_1", method: "upi", created_at: Math.floor(Date.now() / 1000) } } } });
  const signature = crypto.createHmac("sha256", WEBHOOK_SECRET).update(event).digest("hex");
  expect(await call("POST", "/subscription/razorpay/webhook", undefined, event, { "x-razorpay-signature": signature }), 200, "webhook");
  const after = expect(await call("GET", `/admin/invoices/${draft3.id}`, superToken), 200, "invoice after webhook").doc;
  assert.equal(after.status, "paid");
  assert.equal(after.payment.razorpayPaymentId, "pay_e2e_1");

  // ── Lists, dashboard, audit ──
  const invoices = expect(await call("GET", "/admin/invoices?status=paid", superToken), 200, "invoice list");
  assert.equal(invoices.docs.length, 2);
  const invSummary = expect(await call("GET", "/admin/invoices/summary", superToken), 200, "invoice summary").doc;
  assert.equal(invSummary.paidThisMonth.count, 2);
  const payments = expect(await call("GET", "/admin/payments", superToken), 200, "payments");
  assert.equal(payments.docs.length, 2);
  const subs = expect(await call("GET", "/admin/subscriptions?managedBy=admin", superToken), 200, "subscriptions");
  assert.equal(subs.docs[0].price, 38000);
  const overview = expect(await call("GET", "/admin/dashboard/overview", superToken), 200, "dashboard").doc;
  assert.equal(overview.clients.total, 1);
  assert.equal(overview.revenue.mrr, Math.round(38000 / 12));
  const audit = expect(await call("GET", `/admin/audit?organizationId=${orgId}&limit=100`, superToken), 200, "audit");
  assert.ok(audit.docs.some((d: any) => d.action === "subscription.create"));
  const profileAudit = expect(await call("GET", `/admin/audit?organizationId=${orgId}&action=client.profile`, superToken), 200, "audit by action");
  assert.equal(profileAudit.docs[0]?.changes?.after?.taxId, "27AAPFU0939F1ZV");
  assert.equal(profileAudit.docs[0]?.adminEmail, "riya@kyraitsolutions.com"); // made by the support member
  expect(await call("DELETE", `/admin/coupons/${offer.id}`, superToken), 200, "remove offer");

  // ── Bulk actions: pause / resume / end / delete / restore, and emailing clients ──
  const betaOwner = await UserModel.create({ email: "owner@beta.test" });
  await UserProfileModel.create({ userId: betaOwner._id, firstName: "Ben" });
  const beta = await Organization.create({ name: "Beta Foods", email: "hello@beta.test", slug: "beta-foods", createdBy: betaOwner._id });
  const gamma = await Organization.create({ name: "Gamma Labs", email: "hello@gamma.test", slug: "gamma-labs", createdBy: betaOwner._id });
  await OrganizationSubscription.create({ organizationId: beta._id, planId: trial._id, planCode: "pro", status: "active", currentPeriodStart: now, currentPeriodEnd: new Date(now.getTime() + 20 * 86400_000) });
  const betaId = String(beta._id);
  const gammaId = String(gamma._id);
  const subOf = (id: string) => OrganizationSubscription.findOne({ organizationId: id }).lean() as Promise<any>;
  const bulk = (body: unknown, token = superToken) => call("POST", "/admin/clients/bulk", token, body);

  expect(await bulk({ action: "pause", target: { ids: [betaId] } }, supportToken), 403, "support can't pause");
  expect(await bulk({ action: "explode", target: { ids: [betaId] } }), 400, "unknown bulk action");
  expect(await bulk({ action: "pause", target: { ids: [] } }), 400, "empty selection");
  const paused = expect(await bulk({ action: "pause", target: { ids: [betaId, gammaId] }, reason: "Unpaid" }), 200, "bulk pause");
  assert.equal(paused.done, 1);
  assert.equal(paused.skipped[0]?.id, gammaId, "a client without a plan is skipped, the rest go through");
  assert.equal((await subOf(betaId)).status, "paused");
  await assert.rejects(() => new SubscriptionService().assertProductAccess(betaId), (error: any) => error?.code === "SUBSCRIPTION_PAUSED" || error?.errorCode === "SUBSCRIPTION_PAUSED" || /on hold/.test(error?.message), "a paused client is locked out of the CRM");
  const pausedList = expect(await call("GET", "/admin/clients?status=paused", superToken), 200, "paused filter");
  assert.deepEqual(pausedList.docs.map((d: any) => d.id), [betaId]);
  assert.equal(expect(await bulk({ action: "pause", target: { ids: [betaId] } }), 200, "pause again").skipped[0]?.reason, "Already paused.");
  expect(await bulk({ action: "resume", target: { ids: [betaId] } }), 200, "bulk resume");
  assert.equal((await subOf(betaId)).status, "active", "resume goes back to the status before the pause");
  await new SubscriptionService().assertProductAccess(betaId);
  expect(await bulk({ action: "end", target: { ids: [betaId] }, endMode: "period_end" }), 200, "end at period end");
  assert.equal((await subOf(betaId)).cancelAtPeriodEnd, true);

  expect(await bulk({ action: "delete", target: { ids: [betaId] } }, supportToken), 403, "support can't delete");
  expect(await bulk({ action: "delete", target: { ids: [betaId] }, reason: "Duplicate" }), 200, "bulk delete");
  assert.equal((await subOf(betaId)).status, "paused", "a deleted client's plan is on hold");
  const visible = expect(await call("GET", "/admin/clients?limit=100", superToken), 200, "list hides deleted");
  assert.ok(!visible.docs.some((d: any) => d.id === betaId));
  assert.equal(expect(await call("GET", "/admin/clients/summary", superToken), 200, "summary").doc.deleted, 1);
  const deletedList = expect(await call("GET", "/admin/clients?status=deleted", superToken), 200, "deleted filter");
  assert.deepEqual(deletedList.docs.map((d: any) => d.id), [betaId]);
  expect(await bulk({ action: "resume", target: { ids: [betaId] } }), 200, "resume a deleted client");
  assert.equal((await subOf(betaId)).status, "paused", "resume skips deleted clients (restore first)");
  const restored = expect(await bulk({ action: "restore", target: { all: true, filter: { status: "deleted" } } }), 200, "restore every deleted client");
  assert.equal(restored.done, 1);
  assert.equal((await subOf(betaId)).status, "active", "restore lifts the hold the delete made");
  expect(await call("GET", `/admin/clients/${betaId}`, superToken), 200, "restored client opens");

  // Free plans: test accounts and complimentary plans are never charged or counted as revenue.
  const mrrBefore = expect(await call("GET", "/admin/dashboard/overview", superToken), 200, "dashboard before").doc.revenue.mrr;
  const comp = (body: unknown, token = superToken) => call("PUT", `/admin/clients/${betaId}/subscription/complimentary`, token, body);
  expect(await comp({ kind: "test", planId: pro.id }, supportToken), 403, "support can't give free plans");
  expect(await comp({ kind: "test", planId: String(trial._id) }), 400, "not on the trial plan");
  expect(await comp({ kind: "test", planId: pro.id, until: "2020-01-01" }), 400, "end date in the past");
  const free = expect(await comp({ kind: "test", planId: pro.id, reason: "QA account" }), 200, "make a test account").doc;
  assert.equal(free.status, "active");
  assert.equal(free.customPrice, 0);
  assert.equal(free.complimentary.kind, "test");
  assert.ok(new Date(free.currentPeriodEnd).getUTCFullYear() >= 2099, "no end date");
  await new SubscriptionService().assertProductAccess(betaId);
  assert.equal(expect(await call("GET", "/admin/dashboard/overview", superToken), 200, "dashboard after").doc.revenue.mrr, mrrBefore, "free plans add no revenue");
  const freeSummary = expect(await call("GET", "/admin/clients/summary", superToken), 200, "summary").doc;
  assert.equal(freeSummary.complimentary, 1);
  assert.ok(!expect(await call("GET", "/admin/clients?status=active&limit=100", superToken), 200, "paying").docs.some((d: any) => d.id === betaId), "not listed as paying");
  assert.deepEqual(expect(await call("GET", "/admin/clients?status=complimentary", superToken), 200, "free filter").docs.map((d: any) => d.id), [betaId]);
  const until = new Date(Date.now() + 90 * 86400_000).toISOString();
  const changed = expect(await comp({ kind: "complimentary", planId: pro.id, until, reason: "Partner" }), 200, "change to a 90-day complimentary plan").doc;
  assert.equal(changed.complimentary.kind, "complimentary");
  assert.equal(changed.cancelAtPeriodEnd, true, "ends cleanly at the end date");
  const ended = expect(await call("DELETE", `/admin/clients/${betaId}/subscription/complimentary`, superToken), 200, "end the free plan").doc;
  assert.equal(ended.status, "expired");
  assert.equal(ended.complimentary, null);
  expect(await call("DELETE", `/admin/clients/${betaId}/subscription/complimentary`, superToken), 409, "nothing to end");

  // Remember me: a 30-day session instead of 12 hours.
  const remembered = expect(await call("POST", "/admin/auth/google", undefined, { ...google("support@kyraitsolutions.com", "g-support"), remember: true }), 200, "sign in, remember me");
  assert.equal(remembered.expiresInDays, 30);
  const exp = (jwt.decode(remembered.token) as { exp: number }).exp * 1000;
  assert.ok(exp > Date.now() + 29 * 86400_000, "remembered session lasts 30 days");
  const shortExp = (jwt.decode(expect(await call("POST", "/admin/auth/google", undefined, google("support@kyraitsolutions.com", "g-support")), 200, "sign in").token) as { exp: number }).exp * 1000;
  assert.ok(shortExp < Date.now() + 13 * 3600_000, "normal session lasts 12 hours");

  // Erasing for good: only deleted clients; everything tied to them goes except invoices and payments.
  const db = mongoose.connection.db!;
  const deltaOwner = await UserModel.create({ email: "owner@delta.test" });
  const shared = await UserModel.create({ email: "shared@delta.test" });
  const delta = await Organization.create({ name: "Delta Erase", email: "hello@delta.test", slug: "delta-erase", createdBy: deltaOwner._id });
  const elsewhere = await Organization.create({ name: "Elsewhere Ltd", email: "hello@elsewhere.test", slug: "elsewhere", createdBy: owner._id });
  const deltaAccount = (await db.collection("accounts").insertOne({ organizationId: delta._id, accountName: "Delta main", createdAt: new Date() })).insertedId;
  await db.collection("organizationmembers").insertMany([
    { organizationId: delta._id, userId: deltaOwner._id, accountId: deltaAccount },
    { organizationId: delta._id, userId: shared._id, accountId: deltaAccount },
    { organizationId: elsewhere._id, userId: shared._id },
  ]);
  await db.collection("leads").insertMany([{ accountId: deltaAccount, name: "Lead 1" }, { accountId: String(deltaAccount), name: "Lead 2 (id as text)" }]);
  await db.collection("userprofiles").insertOne({ userId: deltaOwner._id, firstName: "Dee" });
  const deltaRole = (await db.collection("roles").insertOne({ organizationId: delta._id, name: "Owner" })).insertedId;
  await db.collection("rolepermissions").insertOne({ roleId: deltaRole, permissionId: new mongoose.Types.ObjectId() });
  await db.collection("invoices").insertOne({ organizationId: delta._id, number: "KYRA/TEST/0001", status: "paid" });
  const deltaId = String(delta._id);

  expect(await bulk({ action: "purge", target: { ids: [deltaId] } }, supportToken), 403, "support can't erase");
  assert.equal(expect(await bulk({ action: "purge", target: { ids: [deltaId] } }), 200, "erase a live client").skipped[0]?.reason, "Isn't deleted. Delete it first.");
  expect(await bulk({ action: "delete", target: { ids: [deltaId] } }), 200, "delete before erasing");
  const deletedRow = expect(await call("GET", "/admin/clients?status=deleted", superToken), 200, "deleted list").docs.find((d: any) => d.id === deltaId);
  assert.ok(deletedRow?.purgeAt && new Date(deletedRow.purgeAt).getTime() > Date.now() + 29 * 86400_000, "shows when it will be erased (30 days)");
  assert.equal(expect(await bulk({ action: "purge", target: { ids: [deltaId] }, reason: "Test account" }), 200, "erase for good").done, 1);
  assert.equal(await db.collection("organizations").countDocuments({ _id: delta._id }), 0, "company gone");
  assert.equal(await db.collection("accounts").countDocuments({ organizationId: delta._id }), 0, "workspaces gone");
  assert.equal(await db.collection("leads").countDocuments({ accountId: { $in: [deltaAccount, String(deltaAccount)] } }), 0, "leads gone (ObjectId and text ids)");
  assert.equal(await db.collection("rolepermissions").countDocuments({ roleId: deltaRole }), 0, "role permissions gone");
  assert.equal(await db.collection("users").countDocuments({ _id: deltaOwner._id }), 0, "owner's login gone");
  assert.equal(await db.collection("userprofiles").countDocuments({ userId: deltaOwner._id }), 0, "owner's profile gone");
  assert.equal(await db.collection("users").countDocuments({ _id: shared._id }), 1, "a member of another company keeps their login");
  assert.equal(await db.collection("organizationmembers").countDocuments({ userId: shared._id }), 1, "…and that other membership");
  assert.equal(await db.collection("invoices").countDocuments({ organizationId: delta._id }), 1, "invoices are kept");
  expect(await call("GET", `/admin/clients/${deltaId}`, superToken), 404, "erased client is gone");
  assert.ok(expect(await call("GET", "/admin/audit?action=client.purge", superToken), 200, "erase audited").docs.length >= 1);

  // The worker erases clients deleted more than 30 days ago, and leaves newer ones.
  const { purgeExpiredClients } = await import("../../admin/modules/clients/admin-clients-purge.service.js");
  const old = await Organization.create({ name: "Old Deleted", email: "old@deleted.test", slug: "old-deleted", createdBy: owner._id, deletedAt: new Date(Date.now() - 31 * 86400_000) });
  const recent = await Organization.create({ name: "Recent Deleted", email: "recent@deleted.test", slug: "recent-deleted", createdBy: owner._id, deletedAt: new Date(Date.now() - 2 * 86400_000) });
  assert.equal((await purgeExpiredClients()).erased, 1);
  assert.equal(await db.collection("organizations").countDocuments({ _id: old._id }), 0, "31-day-old delete erased");
  assert.equal(await db.collection("organizations").countDocuments({ _id: recent._id }), 1, "2-day-old delete still restorable");
  assert.equal(await db.collection("users").countDocuments({ _id: owner._id }), 1, "an owner of other companies keeps their login");

  // Emailing clients: test to yourself, validation, and a real send (SES may be off locally).
  expect(await call("POST", "/admin/clients/announce", supportToken, { target: { ids: [betaId] }, subject: "New", message: "Something new is here." }), 403, "support can't email clients");
  expect(await call("POST", "/admin/clients/announce", superToken, { subject: "New", message: "Something new is here." }), 400, "needs clients unless it's a test");
  expect(await call("POST", "/admin/clients/announce", superToken, { target: { ids: [betaId] }, subject: "New", message: "Something new is here.", buttonLabel: "Open" }), 400, "button needs a link");
  const announced = expect(await call("POST", "/admin/clients/announce", superToken, { target: { ids: [betaId, gammaId] }, subject: "Hi {{name}}, meet Kyra AI", message: "Hello {{name}},\n\n{{company}} can now use the AI agent.", buttonLabel: "Try it", buttonUrl: "https://crm.kyraitsolutions.com" }), 200, "email clients");
  assert.equal(announced.clients, 2);
  assert.equal(announced.sent + announced.failed.length, 1, "one owner of both clients gets one email");
  const announceAudit = expect(await call("GET", "/admin/audit?action=clients.announce", superToken), 200, "announce audited");
  assert.ok(announceAudit.docs.length >= 1);

  // ── Sign out everywhere ends old sessions; disabled members are signed out and can't sign in ──
  expect(await call("POST", "/admin/auth/signout-all", superToken), 200, "sign out everywhere");
  expect(await call("GET", "/admin/auth/me", superToken), 401, "old token ends");
  superToken = expect(await call("POST", "/admin/auth/google", undefined, google("support@kyraitsolutions.com", "g-support")), 200, "sign in after sign-out").token;
  const riya = team.docs.find((d: any) => d.email === "riya@kyraitsolutions.com");
  expect(await call("PATCH", `/admin/team/${riya.id}`, superToken, { status: "disabled" }), 200, "disable member");
  expect(await call("GET", "/admin/clients", supportToken), 401, "disabled member signed out");
  expect(await call("POST", "/admin/auth/google", undefined, google("riya@kyraitsolutions.com", "g-riya")), 403, "disabled member can't sign in");

  await mongoose.disconnect();
  console.log("admin API checks passed");
}

main().catch(async (error) => {
  console.error(error instanceof Error ? error.message : error);
  await mongoose.disconnect().catch(() => undefined);
  process.exit(1);
});
