// Onboarding + upload checks with stubbed services and a fake transaction (no DB, no S3, no email).
// Run: npm run test:onboarding
process.env.DATABASE_URL = "mongodb://127.0.0.1:1/kyra_check";
process.env.AWS_S3_BUCKET ||= "bucket";

await import("../../container.js"); // same load order as the app
const mongoose = (await import("mongoose")).default;
const { parseOnboardingRequest } = await import("../../dtos/onboarding.dto.js");
const { OrganizationOnboardingService } = await import("../../services/organization-onboarding.service.js");
const { CreateMediaUploadUrlDto } = await import("../../dtos/media.dto.js");
const { MediaService } = await import("../../services/media.service.js");
const { S3Client } = await import("@aws-sdk/client-s3");
const { CreateTeamMemberDto } = await import("../../dtos/team.dto.js");
const { parseOnboardingDraft } = await import("../../dtos/onboarding-draft.dto.js");

const assert = (condition: unknown, message: string) => {
  if (!condition) throw new Error(`FAIL: ${message}`);
  console.log(`  ok  ${message}`);
};
const rejects = async (fn: () => unknown, code: string | number, message: string) => {
  try {
    await fn();
  } catch (error) {
    const e = error as { code?: string; statusCode?: number };
    const got = typeof code === "number" ? e.statusCode : e.code;
    assert(got === code, `${message} (got ${got ?? (error as Error).message})`);
    return;
  }
  throw new Error(`FAIL: ${message} (no error)`);
};

console.log("onboarding input");
const legacy = parseOnboardingRequest({
  name: "  Aarohi Retail ",
  email: "Hello@Aarohi.in",
  industry: "Retail",
  phone: "+91 98765 43210",
  website: "aarohi.in",
  companySize: "11-50",
  currency: "inr",
  taxId: "",
  address: { line1: "12 MG Road", line2: "", country: "India", state: "Karnataka", city: "Bengaluru", pincode: "560001" },
  privacyPolicy: "",
  terms: "",
});
assert(legacy.name === "Aarohi Retail", "old payload accepted, name trimmed");
assert(legacy.email === "hello@aarohi.in" && legacy.currency === "INR", "email lowercased, currency uppercased");
assert(legacy.website === "https://aarohi.in", "website without scheme gets https://");
assert(legacy.taxId === undefined && legacy.address?.line2 === undefined, "empty strings become undefined");
assert(legacy.privacyPolicy === undefined, "empty URL allowed");
const extra = parseOnboardingRequest({ name: "X", role: "admin", createdBy: "someone-else", slug: "hijack" });
assert(!("createdBy" in extra) && !("slug" in extra) && !("role" in extra), "unknown fields dropped (no 500, no mass assignment)");
const withGoals = parseOnboardingRequest({ name: "X", goals: ["chatbots", "chatbots", "sales_leads"] });
assert(withGoals.goals?.length === 2, "goals de-duplicated");
assert(parseOnboardingRequest({ name: "X", goals: ["hack"] }).goals === undefined, "unknown goal → ignored, not a failure");
assert(parseOnboardingRequest({ name: "X", companySize: "lots" }).companySize === undefined, "bad company size → ignored");
await rejects(() => parseOnboardingRequest({ name: " " }), "ONBOARDING_INVALID", "blank company name → 400");
await rejects(() => parseOnboardingRequest({ name: "X", website: "not a site" }), "ONBOARDING_INVALID", "bad website → 400");
await rejects(() => parseOnboardingRequest({ name: "X", email: "nope" }), "ONBOARDING_INVALID", "bad company email → 400");

console.log("onboarding service");
const calls: string[] = [];
let orgExists = false;
let committed = false;
const fakeSession = {
  withTransaction: async (fn: () => Promise<void>) => {
    await fn();
    committed = true;
  },
  endSession: async () => void calls.push("endSession"),
};
(mongoose as any).startSession = async () => fakeSession;

const captured: Record<string, any> = {};
const deps = {
  organizationService: {
    isOrganizationExists: async (_id: string, session?: unknown) => {
      calls.push(session ? "exists(tx)" : "exists");
      return orgExists;
    },
    generateUniqueSlug: async () => "aarohi-retail-x7k2",
    create: async (data: any) => {
      captured.org = data;
      calls.push("createOrg");
      return { id: "org1", name: data.name, createdAt: new Date() };
    },
    createOrganizationMember: async (data: any) => void (captured.member = data),
  },
  subscriptionService: { createTrialForOrganization: async () => void calls.push("trial") },
  rbacService: { createDefaultRolesAndPermissions: async () => [{ name: "OWNER", id: "role-owner" }] },
  accountService: { createAccount: async (_u: string, _o: string, dto: any) => void (captured.account = dto) },
  userService: { updateUser: async (_id: string, data: any) => void (captured.user = data) },
  userProfileService: { update: async (_id: string, data: any) => void (captured.profile = data) },
  configBootstrapService: { seedDefaultConfigs: async () => void calls.push("configs") },
  emailService: {
    onboardingEmail: async (data: any) => {
      captured.email = data;
      captured.emailAfterCommit = committed;
    },
  },
};
const service = new OrganizationOnboardingService(
  deps.organizationService as any,
  deps.userService as any,
  deps.userProfileService as any,
  deps.accountService as any,
  deps.rbacService as any,
  deps.configBootstrapService as any,
  deps.emailService as any,
  deps.subscriptionService as any,
  { remove: async (_id: string, session?: unknown) => void calls.push(session ? "draftRemoved(tx)" : "draftRemoved") },
);
const actor = { id: "u1", email: "Priya@Gmail.com" };

const result = await service.createOrganization(
  parseOnboardingRequest({
    name: "Aarohi Retail",
    companySize: "11-50",
    currency: "INR",
    taxId: "29ABCDE1234F1Z5",
    firstName: "Priya",
    lastName: "Sharma",
    jobTitle: "Founder",
    profilePhone: "+919876543210",
    goals: ["sales_leads", "whatsapp_marketing"],
  }),
  actor,
);
await new Promise((r) => setTimeout(r, 0)); // email is queued without awaiting
assert(result.doc?.id === "org1" && result.doc?.name === "Aarohi Retail", "returns { id, name } as before");
assert(calls[0] === "exists" && calls.includes("exists(tx)"), "checks for an existing workspace before and inside the transaction");
assert(captured.org.slug === "aarohi-retail-x7k2", "unique slug used");
assert(captured.org.companySize === "11-50" && captured.org.currency === "INR" && captured.org.taxId === "29ABCDE1234F1Z5", "size, currency, GSTIN passed to the organization");
assert(JSON.stringify(captured.org.useCases) === JSON.stringify(["sales_leads", "whatsapp_marketing"]), "goals saved as useCases");
assert(captured.org.email === "priya@gmail.com" && captured.account.email === "priya@gmail.com", "no company email → owner's email (never \"\")");
assert(captured.member.roleId === "role-owner", "creator becomes OWNER");
assert(captured.user.onboarding === true, "onboarding flag set");
assert(captured.profile.firstName === "Priya" && captured.profile.jobTitle === "Founder" && captured.profile.phone === "+919876543210", "profile updated with name, job title, phone");
assert(!("profilePicture" in captured.profile), "fields not sent are not blanked");
assert(captured.emailAfterCommit === true && captured.email.firstName === "Priya", "welcome email after commit, with the real name");
assert(calls.includes("draftRemoved(tx)"), "saved draft deleted inside the transaction");
assert(calls.at(-1) === "endSession", "session always closed");

// Old client: company phone + company email still work like before.
await service.createOrganization(parseOnboardingRequest({ name: "Old Co", email: "ops@old.co", phone: "+911234567890" }), actor);
assert(captured.account.email === "ops@old.co" && captured.profile.phone === "+911234567890", "old payload: company email used, phone copied to profile");

orgExists = true;
await rejects(() => service.createOrganization(parseOnboardingRequest({ name: "Again" }), actor), "ORGANIZATION_EXISTS", "second onboarding → 409 ORGANIZATION_EXISTS");
orgExists = false;

deps.organizationService.create = async () => {
  throw Object.assign(new Error("E11000"), { code: 11000, keyPattern: { email: 1 } });
};
await rejects(() => service.createOrganization(parseOnboardingRequest({ name: "Dup" }), actor), "ORGANIZATION_EMAIL_TAKEN", "duplicate email race → 409, not 500");

console.log("uploads");
const media = new MediaService(new S3Client({ region: "ap-south-1", credentials: { accessKeyId: "AKIDEXAMPLE", secretAccessKey: "x" } }));
const upload = await media.createMediaUploadUrl({ userId: "u1", fileName: "../../etc/My Photo (1).PNG", mimeType: "image/png", fileSize: 1234 });
const signed = new URL(upload.uploadUrl).searchParams.get("X-Amz-SignedHeaders") ?? "";
assert(signed.includes("content-type") && signed.includes("content-length"), "upload URL is locked to type and size");
assert(upload.key.startsWith("tenants/u1/media/") && upload.key.endsWith("-My-Photo-1-.PNG") && !upload.key.includes(".."), `file name sanitised (${upload.key})`);
const legacyExt = await media.createMediaUploadUrl({ userId: "u1", fileName: "a.png", mimeType: "png", fileSize: 10 });
assert(legacyExt.contentType === "image/png", "extension-only mimeType signs the real type the browser sends");
await rejects(() => media.createMediaUploadUrl({ userId: "u1", fileName: "a.html", mimeType: "text/html", fileSize: 10 }), 400, "unsupported type → 400");
await rejects(() => media.createMediaUploadUrl({ userId: "u1", fileName: "a.png", mimeType: "image/png", fileSize: 6 * 1024 * 1024 }), 400, "too large → 400");
await rejects(() => new CreateMediaUploadUrlDto({ fileName: "", mimeType: "image/png", fileSize: 1 }), 400, "missing file name → 400 (was 500)");

console.log("team invites");
const invite = new CreateTeamMemberDto({ firstName: " Neha ", email: " Neha@Aarohi.IN ", accounts: [{ accountId: "a1", roleId: "r1" }] });
assert(invite.email === "neha@aarohi.in" && invite.firstName === "Neha", "invite email normalised, name trimmed");
await rejects(() => new CreateTeamMemberDto({ firstName: "N", email: "nope", accounts: [{ accountId: "a", roleId: "r" }] }), 400, "bad invite email → 400 (was 500)");
await rejects(() => new CreateTeamMemberDto({ firstName: "N", email: "n@a.in", accounts: [] }), 400, "invite without account → 400 (was 500)");
await rejects(() => new CreateTeamMemberDto({ firstName: "N", email: "n@a.in", accounts: [{ accountId: "a", roleId: "r" }], admin: true } as any), 400, "unknown invite field → 400 (was 500)");

console.log("onboarding draft");
const draft = parseOnboardingDraft({
  step: 7,
  personal: { firstName: "Priya", phone: "+918820445101", isAdmin: true },
  company: { name: "Aarohi", countryChosen: true, createdBy: "x", city: "x".repeat(500) },
  goals: ["chatbots", "chatbots", "hack"],
  userId: "someone-else",
});
assert(draft.step === 0, "out-of-range step → 0");
assert(draft.personal.firstName === "Priya" && !("isAdmin" in draft.personal), "draft keeps known fields, drops unknown");
assert(!("userId" in draft) && !("createdBy" in draft.company), "draft can't set owner fields");
assert(draft.company.city === undefined, "over-long value dropped, not a failure");
assert(JSON.stringify(draft.goals) === JSON.stringify(["chatbots"]), "draft goals de-duplicated, unknown removed");
assert(parseOnboardingDraft(undefined).step === 0, "empty body → empty draft");

console.log("onboarding checks passed");
process.exit(0);
