import assert from "node:assert/strict";

import { checkResume, parseApplication, parseApplicationQuery, parseApplicationUpdate, parseJobCreate, parseJobUpdate, parseSettings, slugify } from "../../modules/careers/careers.dto.js";
import { hrEmailHtml, resumeFileName, sendApplicationToHr } from "../../modules/careers/careers.mail.js";
import { HttpError } from "../../utils/http.error.js";
import { defaultPostText, jobPageUrl } from "../../modules/careers/linkedin/linkedin.service.js";

// Careers rules: job input, application input, resume checks and the HR email. No DB or email.
// Run: npm run test:careers

const fails = (run: () => unknown, code: string) => {
  try {
    run();
  } catch (error) {
    assert.ok(error instanceof HttpError, String(error));
    assert.equal(error.code, code);
    return error;
  }
  assert.fail(`expected ${code}`);
};

// Addresses
assert.equal(slugify("Frontend Developer (React)"), "frontend-developer-react");
assert.equal(slugify("  Café  Manager "), "cafe-manager");

// Jobs: defaults, list cleanup, bad values
{
  const job = parseJobCreate({ title: "QA Engineer", department: "Engineering", requirements: ["  Testing  ", "", "Postman"] });
  assert.equal(job.status, "draft");
  assert.equal(job.type, "Full Time");
  assert.equal(job.location, "Remote");
  assert.deepEqual(job.requirements, ["Testing", "Postman"]);
  assert.equal(job.closesAt, null);
  fails(() => parseJobCreate({ title: "Q", department: "Eng" }), "JOB_INVALID");
  fails(() => parseJobCreate({ title: "QA", department: "Eng", status: "live" }), "JOB_INVALID");
  const patch = parseJobUpdate({ status: "open" });
  assert.deepEqual(Object.keys(patch), ["status"]);
  assert.equal(parseJobUpdate({ closesAt: "" }).closesAt, null);
}

// Applications: required fields, phone to E.164, links, consent, per-field errors
const good = { job: "qa-engineer", name: "Priya Sharma", email: " Priya@Example.com ", phone: "+91 98765 43210", linkedinUrl: "linkedin.com/in/priya", consent: "true" };
{
  const app = parseApplication(good);
  assert.equal(app.email, "priya@example.com");
  assert.equal(app.phone, "+919876543210");
  assert.equal(app.linkedinUrl, "https://linkedin.com/in/priya");
  assert.equal(app.consent, true);
  const error = fails(() => parseApplication({ ...good, email: "nope", consent: "false", phone: "" }), "APPLICATION_INVALID");
  const fields = (error.details as { fields: Record<string, string> }).fields;
  assert.ok(fields.email && fields.consent && fields.phone, JSON.stringify(fields));
  fails(() => parseApplication({ ...good, linkedinUrl: "javascript:alert(1)" }), "APPLICATION_INVALID");
}

// Review: stage and rating only
assert.deepEqual(parseApplicationUpdate({ stage: "interview", rating: "4" }), { stage: "interview", rating: 4 });
fails(() => parseApplicationUpdate({ stage: "maybe" }), "APPLICATION_UPDATE_INVALID");
assert.deepEqual(parseApplicationQuery({ page: "-3", limit: "1000", stage: "bad" }), { page: 1, limit: 25, stage: undefined });

// Resume: real bytes, not the name
{
  const pdf = Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(100)]);
  assert.equal(checkResume({ originalname: "cv.PDF", buffer: pdf, size: pdf.length }).contentType, "application/pdf");
  const docx = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(100)]);
  assert.equal(checkResume({ originalname: "cv.docx", buffer: docx, size: docx.length }).ext, "docx");
  fails(() => checkResume({ originalname: "cv.pdf", buffer: Buffer.from("<html>"), size: 6 }), "RESUME_TYPE");
  fails(() => checkResume({ originalname: "cv.exe", buffer: pdf, size: pdf.length }), "RESUME_TYPE");
  fails(() => checkResume({ originalname: "cv.pdf", buffer: pdf, size: 6 * 1024 * 1024 }), "RESUME_TOO_LARGE");
  fails(() => checkResume(undefined), "APPLICATION_INVALID");
}

// HR email: escaped, attachment named safely, sent to every HR address with Reply-To the applicant
{
  assert.equal(resumeFileName("Priya / Sharma", "QA Engineer", "pdf"), "Priya Sharma - QA Engineer.pdf");
  const applicant = {
    id: "65f000000000000000000001",
    accountId: "65f000000000000000000002",
    jobTitle: "QA Engineer",
    name: "Priya <b>Sharma</b>",
    email: "priya@example.com",
    phone: "+919876543210",
    currentLocation: "Noida",
    experience: "2 years",
    currentCompany: "",
    noticePeriod: "30 days",
    linkedinUrl: "",
    portfolioUrl: "",
    coverNote: "Hello <script>",
  };
  const html = hrEmailHtml(applicant);
  assert.ok(!html.includes("<script>") && html.includes("&lt;script&gt;"));
  assert.ok(html.includes("/careers/applications/65f000000000000000000001"));

  let destinations: string[] = [];
  let raw = "";
  const out = await sendApplicationToHr(
    applicant,
    { fileName: "Priya Sharma - QA Engineer.pdf", content: Buffer.from("%PDF-1.7"), contentType: "application/pdf" },
    { to: ["hr@example.com", "lead@example.com"], send: async (message, to) => ((raw = message.toString()), (destinations = to), { MessageId: "m-1" }) },
  );
  assert.equal(out.messageId, "m-1");
  assert.deepEqual(destinations, ["hr@example.com", "lead@example.com"]);
  assert.match(raw, /Reply-To: .*priya@example\.com/);
  assert.match(raw, /filename="?Priya Sharma - QA Engineer\.pdf/);
  await assert.rejects(sendApplicationToHr(applicant, { fileName: "a.pdf", content: Buffer.alloc(1), contentType: "application/pdf" }, { to: [], send: async () => ({}) }));
}

// Settings: application emails are cleaned, de-duplicated and checked.
{
  assert.deepEqual(parseSettings({ notifyEmails: [" HR@Example.com ", "hr@example.com", "lead@example.com"] }).notifyEmails, ["hr@example.com", "lead@example.com"]);
  assert.deepEqual(parseSettings({ notifyEmails: [] }).notifyEmails, []);
  fails(() => parseSettings({ notifyEmails: ["not-an-email"] }), "SETTINGS_INVALID");
  fails(() => parseSettings({ notifyEmails: Array.from({ length: 11 }, (_, i) => `a${i}@example.com`) }), "SETTINGS_INVALID");
}

// Settings: website switch and careers page address
{
  assert.deepEqual(parseSettings({ websiteEnabled: false }), { websiteEnabled: false });
  assert.equal(parseSettings({ careersPageUrl: " https://acme.com/careers " }).careersPageUrl, "https://acme.com/careers");
  assert.equal(parseSettings({ careersPageUrl: "" }).careersPageUrl, "");
  fails(() => parseSettings({ careersPageUrl: "acme.com/careers" }), "SETTINGS_INVALID");
}

// LinkedIn: job link and suggested post
{
  assert.equal(jobPageUrl("https://acme.com/careers/", "qa-engineer"), "https://acme.com/careers/qa-engineer");
  assert.equal(jobPageUrl("https://acme.com/jobs?role={slug}", "qa-engineer"), "https://acme.com/jobs?role=qa-engineer");
  assert.equal(jobPageUrl("", "qa-engineer"), "");
  assert.equal(jobPageUrl("javascript:alert(1)", "x"), "");
  const text = defaultPostText(
    { title: "QA Engineer", department: "Quality Assurance", type: "Full Time", location: "Noida", experience: "2-4 years", salary: "", overview: "Test our CRM.", skills: ["Postman", "Playwright"] } as never,
    "https://acme.com/careers/qa-engineer",
  );
  assert.ok(text.startsWith("We're hiring: QA Engineer (Quality Assurance)"));
  assert.ok(text.includes("Full Time · Noida · 2-4 years experience"));
  assert.ok(text.includes("Apply here: https://acme.com/careers/qa-engineer"));
  assert.ok(text.includes("#hiring #QualityAssurance"));
  assert.ok(text.length <= 3000);
}

console.log("careers checks passed");
process.exit(0);
