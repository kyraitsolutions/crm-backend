import { promises as dns } from "dns";
import { domainToASCII, domainToUnicode } from "node:url";

/**
 * Free email checks, before any paid mailbox check:
 * syntax → disposable domain → typo of a big provider → role address → domain accepts mail (MX/A).
 *
 * What these can't tell: whether a mailbox on a real company domain still exists or was suspended
 * (e.g. a leaver's address). That shows up as a hard bounce on the first send (see email-bounce.ts),
 * or needs the paid SES validation (about $0.01 per address).
 */

export const VERIFY_STATUS = {
  VALID: "valid",
  RISKY: "risky",
  INVALID: "invalid",
  UNKNOWN: "unknown",
} as const;
export type VerifyStatus = (typeof VERIFY_STATUS)[keyof typeof VERIFY_STATUS];

export const VERIFY_REASON = {
  SYNTAX: "syntax",
  DISPOSABLE: "disposable",
  TYPO: "typo",
  ROLE: "role",
  NO_MX: "no_mx",
  INTL_MAILBOX: "intl_mailbox",
  LOOKALIKE: "lookalike",
  DNS_ERROR: "dns_error",
  HARD_BOUNCE: "hard_bounce",
  SOFT_BOUNCES: "soft_bounces",
  COMPLAINT: "complaint",
  UNSUBSCRIBED: "unsubscribed",
  OK: "ok",
} as const;
export type VerifyReason = (typeof VERIFY_REASON)[keyof typeof VERIFY_REASON];

/** Plain-language labels the UI and the export use. */
export const VERIFY_REASON_LABEL: Record<VerifyReason, string> = {
  syntax: "Not a valid email address",
  disposable: "Throwaway (disposable) address",
  typo: "Looks like a typo",
  role: "Shared inbox (info@, sales@…)",
  no_mx: "Domain doesn't receive email",
  intl_mailbox: "Non-English letters before the @ (can't be sent to)",
  lookalike: "Look-alike letters (e.g. Cyrillic \u0430 instead of a)",
  dns_error: "Couldn't check the domain",
  hard_bounce: "Bounced: mailbox missing or suspended",
  soft_bounces: "Bounced several times (full or unavailable)",
  complaint: "Marked an email as spam",
  unsubscribed: "Unsubscribed",
  ok: "Looks good",
};

export type VerifyResult = { status: VerifyStatus; reason: VerifyReason; suggestion?: string };

const EMAIL_RE = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;

// Common throwaway providers. Not complete, but catches most junk sign-ups.
const DISPOSABLE = new Set(
  "10minutemail.com 10minutemail.net 20minutemail.com 33mail.com anonbox.net burnermail.io discard.email disposablemail.com dispostable.com dropmail.me emailondeck.com fakeinbox.com fakemail.net getairmail.com getnada.com guerrillamail.biz guerrillamail.com guerrillamail.de guerrillamail.net guerrillamail.org guerrillamailblock.com harakirimail.com inboxbear.com incognitomail.org jetable.org mail-temp.com mailcatch.com maildrop.cc mailinator.com mailinator.net mailinator2.com mailnesia.com mailnull.com mailpoof.com mintemail.com moakt.com mohmal.com mytemp.email mytrashmail.com nada.email nwytg.net sharklasers.com spam4.me spambog.com spambox.us spamgourmet.com tempail.com tempmail.com tempmail.net tempmail.plus tempmailo.com temp-mail.io temp-mail.org tempinbox.com tempr.email throwawaymail.com trashmail.com trashmail.de trashmail.net trbvm.com wegwerfmail.de yopmail.com yopmail.fr yopmail.net emailfake.com fakemailgenerator.com tmail.ws tmpmail.org tmpmail.net linshiyouxiang.net 1secmail.com 1secmail.org 1secmail.net".split(
    " ",
  ),
);

const ROLE = new Set(
  "abuse admin administrator billing contact enquiries enquiry feedback hello help hr info inquiries jobs marketing noc noreply no-reply office postmaster press root sales security support team webmaster careers accounts accounting donotreply do-not-reply mailer-daemon".split(
    " ",
  ),
);

// Typos of the biggest inbox providers → the right domain.
const TYPOS: Record<string, string> = {
  "gmial.com": "gmail.com",
  "gmai.com": "gmail.com",
  "gmal.com": "gmail.com",
  "gamil.com": "gmail.com",
  "gmail.co": "gmail.com",
  "gmail.cm": "gmail.com",
  "gmail.con": "gmail.com",
  "gmail.om": "gmail.com",
  "gnail.com": "gmail.com",
  "gmaill.com": "gmail.com",
  "hotmial.com": "hotmail.com",
  "hotmai.com": "hotmail.com",
  "hotmail.co": "hotmail.com",
  "hotmail.con": "hotmail.com",
  "outlok.com": "outlook.com",
  "outloo.com": "outlook.com",
  "outlook.co": "outlook.com",
  "yaho.com": "yahoo.com",
  "yahooo.com": "yahoo.com",
  "yahoo.co": "yahoo.com",
  "yahoo.con": "yahoo.com",
  "rediffmai.com": "rediffmail.com",
  "redifmail.com": "rediffmail.com",
  "iclod.com": "icloud.com",
  "icloud.co": "icloud.com",
};

// ── International addresses ─────────────────────────────────────────────────────────────────
//
// Lists from other countries often have addresses like ana@compañía.es, josé@empresa.es, or
// copy-paste junk (full-width ＠, invisible spaces, Cyrillic letters that look Latin).
// - Domain with accents (compañía.es): valid. Mail servers use its ASCII form (Punycode,
//   xn--compaa-zwa.es), so it's converted and the domain is then checked like any other.
// - Accents before the @ (josé@): Amazon SES only sends to plain-ASCII mailbox names, so it can't
//   be sent to. josé@ and jose@ are different mailboxes, so the plain version is only a suggestion.
// - Look-alike letters (Cyrillic "а" in "gmаil.com"): almost always a fake or mangled address;
//   the Latin version is suggested.

const INVISIBLE = /[\u00AD\u200B-\u200F\u2028\u2029\u202A-\u202E\u2060-\u2064\uFEFF]/g;
const CONFUSABLE: Record<string, string> = {
  "а": "a", "е": "e", "о": "o", "р": "p", "с": "c", "у": "y", "х": "x", "і": "i", "ј": "j", "ѕ": "s", "һ": "h", "ԁ": "d", "ӏ": "l", "к": "k", "м": "m", "т": "t", "в": "b", "н": "h",
  "α": "a", "ο": "o", "ρ": "p", "ε": "e", "ι": "i", "κ": "k", "ν": "v", "τ": "t", "υ": "u", "χ": "x",
};
const hasLatin = (text: string) => /[a-z]/i.test(text);
const hasConfusable = (text: string) => [...text].some((ch) => CONFUSABLE[ch]);
const unconfuse = (text: string) => [...text].map((ch) => CONFUSABLE[ch] ?? ch).join("");
const stripAccents = (text: string) => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
const isAscii = (text: string) => /^[\x00-\x7F]*$/.test(text);

/**
 * Cleans what a spreadsheet or a paste leaves behind: invisible characters, full-width letters,
 * "mailto:", angle brackets, quotes, trailing punctuation. Lower case. Domain left as typed.
 */
export function cleanAddressText(email: string): string {
  let value = String(email ?? "").normalize("NFKC").replace(INVISIBLE, "").replace(/\u00A0/g, " ").trim();
  value = value.replace(/^mailto:/i, "");
  const angled = /<([^<>]+@[^<>]+)>/.exec(value);
  if (angled) value = angled[1];
  value = value.replace(/^["'“”‘’(\[]+|["'“”‘’)\],;:.]+$/g, "").trim();
  return value.toLowerCase();
}

/** Address as mail servers need it: cleaned, and an accented domain turned into Punycode. */
export function sendableAddress(email: string): string {
  const value = cleanAddressText(email);
  const at = value.lastIndexOf("@");
  if (at < 1) return value;
  const local = value.slice(0, at);
  const domain = value.slice(at + 1);
  if (isAscii(domain)) return value;
  // A Latin domain with look-alike letters is a fake; keep it as typed so the check flags it.
  if (hasLatin(domain) && hasConfusable(domain)) return value;
  const ascii = domainToASCII(domain);
  return ascii ? `${local}@${ascii}` : value;
}

/** Key used everywhere (groups, health, suppression): the sendable form. */
export const normalizeAddress = (email: string) => sendableAddress(email);

/** Readable form of a Punycode domain (xn--compaa-zwa.es → compañía.es), for showing people. */
export function displayAddress(email: string): string {
  const at = email.lastIndexOf("@");
  if (at < 1 || !email.includes("xn--")) return email;
  return `${email.slice(0, at)}@${domainToUnicode(email.slice(at + 1)) || email.slice(at + 1)}`;
}

/** Problems with letters before / after the @ that aren't plain ASCII. Null when there are none. */
function internationalCheck(value: string): VerifyResult | null {
  const at = value.lastIndexOf("@");
  if (at < 1) return null;
  const local = value.slice(0, at);
  const domain = value.slice(at + 1);
  if (isAscii(local) && isAscii(domain)) return null;
  if ((hasLatin(local) && hasConfusable(local)) || (hasLatin(domain) && hasConfusable(domain))) {
    const fixed = `${unconfuse(local)}@${unconfuse(domain)}`;
    return { status: VERIFY_STATUS.INVALID, reason: VERIFY_REASON.LOOKALIKE, ...(isAscii(fixed) ? { suggestion: fixed } : {}) };
  }
  if (!isAscii(local)) {
    const plain = stripAccents(local);
    return {
      status: VERIFY_STATUS.INVALID,
      reason: VERIFY_REASON.INTL_MAILBOX,
      ...(isAscii(plain) && plain ? { suggestion: `${plain}@${domain}` } : {}),
    };
  }
  return null;
}

/** Checks that need no network. Returns null when the address passes them. */
export function offlineCheck(email: string): VerifyResult | null {
  const value = normalizeAddress(email);
  const intl = internationalCheck(value);
  if (intl) return intl;
  if (!value || value.length > 254 || !EMAIL_RE.test(value) || value.split("@")[0].length > 64 || value.includes("..")) {
    return { status: VERIFY_STATUS.INVALID, reason: VERIFY_REASON.SYNTAX };
  }
  const [local, domain] = value.split("@");
  if (DISPOSABLE.has(domain)) return { status: VERIFY_STATUS.INVALID, reason: VERIFY_REASON.DISPOSABLE };
  if (TYPOS[domain]) return { status: VERIFY_STATUS.INVALID, reason: VERIFY_REASON.TYPO, suggestion: `${local}@${TYPOS[domain]}` };
  return null;
}

export const isRoleAddress = (email: string) => ROLE.has(normalizeAddress(email).split("@")[0]);

export type DomainLookup = (domain: string) => Promise<"ok" | "none" | "error">;

/** Does the domain accept email? MX first; a domain with only an A record can still receive. */
export const lookupDomain: DomainLookup = async (domain) => {
  try {
    const mx = await dns.resolveMx(domain);
    // RFC 7505 "null MX" (priority 0, exchange ".") means the domain takes no email.
    if (mx.length && !mx.every((r) => r.exchange === "" || r.exchange === ".")) return "ok";
    if (mx.length) return "none";
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENODATA" && code !== "ENOTFOUND") return "error";
    if (code === "ENOTFOUND") return "none";
  }
  try {
    const a = await dns.resolve4(domain);
    return a.length ? "ok" : "none";
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "ENODATA" || code === "ENOTFOUND" ? "none" : "error";
  }
};

/**
 * Checks many addresses; each domain is looked up once (a 20k list usually has a few hundred domains),
 * a few at a time so DNS isn't flooded.
 */
export async function verifyAddresses(
  emails: string[],
  options: { lookup?: DomainLookup; concurrency?: number } = {},
): Promise<Map<string, VerifyResult>> {
  const lookup = options.lookup ?? lookupDomain;
  const out = new Map<string, VerifyResult>();
  const pending: string[] = [];
  for (const raw of emails) {
    const email = normalizeAddress(raw);
    if (out.has(email)) continue;
    const offline = offlineCheck(email);
    if (offline) out.set(email, offline);
    else pending.push(email);
  }

  const domains = [...new Set(pending.map((e) => e.split("@")[1]))];
  const verdict = new Map<string, "ok" | "none" | "error">();
  const limit = Math.max(1, options.concurrency ?? 8);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, domains.length) }, async () => {
      while (next < domains.length) {
        const domain = domains[next++];
        verdict.set(domain, await lookup(domain).catch(() => "error" as const));
      }
    }),
  );

  for (const email of pending) {
    const v = verdict.get(email.split("@")[1]);
    if (v === "none") out.set(email, { status: VERIFY_STATUS.INVALID, reason: VERIFY_REASON.NO_MX });
    else if (v === "error") out.set(email, { status: VERIFY_STATUS.UNKNOWN, reason: VERIFY_REASON.DNS_ERROR });
    else if (isRoleAddress(email)) out.set(email, { status: VERIFY_STATUS.RISKY, reason: VERIFY_REASON.ROLE });
    else out.set(email, { status: VERIFY_STATUS.VALID, reason: VERIFY_REASON.OK });
  }
  return out;
}

/** Paid mailbox check (Amazon SES email validation): price per address, in US dollars. */
export const SES_VALIDATION_USD_PER_ADDRESS = 0.01;
export const estimateValidationCost = (count: number) => Math.round(count * SES_VALIDATION_USD_PER_ADDRESS * 100) / 100;
