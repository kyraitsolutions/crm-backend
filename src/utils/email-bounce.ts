/**
 * Reads an SES bounce notification and says what kind it is, in words a sales team understands.
 *
 * Hard (Permanent): the address is dead: mailbox doesn't exist, account suspended or disabled,
 * domain gone. Never send to it again.
 * Soft (Transient): try later: mailbox full, server busy, message too big. After a few soft bounces
 * in a row the address is treated as dead too.
 */

export type BounceKind = "hard" | "soft";

export type BounceInfo = {
  kind: BounceKind;
  /** Short reason for lists and the report ("Mailbox not found", "Account suspended"…). */
  label: string;
  /** SMTP status, e.g. "550 5.1.1", when the receiving server gave one. */
  smtp?: string;
  diagnostic?: string;
  subType?: string;
};

/** After this many soft bounces (with no delivery in between) the address is suppressed. */
export const SOFT_BOUNCE_LIMIT = 3;

const SUSPENDED = /suspend|disabled|deactivat|inactive|blocked account|account (?:has been )?(?:locked|closed)|no longer (?:active|available)/i;
const NOT_FOUND = /does ?n[o']t exist|no such (?:user|mailbox|recipient)|user unknown|unknown user|recipient (?:address )?rejected|mailbox (?:not found|unavailable)|invalid (?:recipient|mailbox)|address not found|5\.1\.1|5\.1\.10/i;
const FULL = /mailbox (?:is )?full|quota|over ?quota|insufficient (?:storage|space)|5\.2\.2|4\.2\.2/i;
const TOO_BIG = /too (?:large|big)|size limit|5\.3\.4/i;
const SPAM = /spam|blocked|blacklist|block ?list|policy|reputation|5\.7\.1/i;

function smtpOf(diagnostic: string) {
  const m = diagnostic.match(/\b([245]\d\d)[ -]+([245]\.\d{1,3}\.\d{1,3})?/);
  return m ? [m[1], m[2]].filter(Boolean).join(" ") : undefined;
}

export function classifyBounce(message: unknown): BounceInfo {
  const bounce = (message as { bounce?: Record<string, unknown> })?.bounce ?? {};
  const type = String(bounce.bounceType ?? "");
  const subType = String(bounce.bounceSubType ?? "");
  const recipients = (bounce.bouncedRecipients as { diagnosticCode?: string; status?: string }[] | undefined) ?? [];
  const diagnostic = String(recipients[0]?.diagnosticCode ?? "");
  const smtp = smtpOf(diagnostic) ?? (recipients[0]?.status ? String(recipients[0].status) : undefined);

  // Some servers answer a dead/suspended mailbox with a temporary code; the words tell the truth.
  if (SUSPENDED.test(diagnostic)) return { kind: "hard", label: "Account suspended or disabled", smtp, diagnostic, subType };

  if (type === "Permanent") {
    const label =
      subType === "Suppressed" || subType === "OnAccountSuppressionList"
        ? "On Amazon's do-not-send list (bounced before)"
        : NOT_FOUND.test(diagnostic) || subType === "NoEmail"
          ? "Mailbox not found"
          : SPAM.test(diagnostic)
            ? "Rejected by the receiving server"
            : "Address can't receive email";
    return { kind: "hard", label, smtp, diagnostic, subType };
  }

  if (NOT_FOUND.test(diagnostic) && /^5/.test(smtp ?? "")) return { kind: "hard", label: "Mailbox not found", smtp, diagnostic, subType };

  const label =
    subType === "MailboxFull" || FULL.test(diagnostic)
      ? "Mailbox full"
      : subType === "MessageTooLarge" || TOO_BIG.test(diagnostic)
        ? "Message too large"
        : subType === "ContentRejected" || subType === "AttachmentRejected"
          ? "Content rejected"
          : "Temporary failure";
  return { kind: "soft", label, smtp, diagnostic, subType };
}
