import assert from "node:assert/strict";
import jwt from "jsonwebtoken";

import { planLabel } from "../../services/account.service.js";
import { INVITE_PURPOSE, issueInviteToken, readInviteToken } from "../../services/invitation.service.js";
import { JwtUtil } from "../../utils/jwt.util.js";

// Team invitations + workspace picker labels. Run: npm run test:invitations

const mid = "65f1a2b3c4d5e6f708192a3b";
const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    return (error as { code?: string }).code;
  }
  return "no error";
};

// A fresh token reads back its membership and (lower-cased) email.
assert.deepEqual(readInviteToken(issueInviteToken(mid, "Neha@Example.com")), { memberId: mid, email: "neha@example.com" });

// Rubbish, other token kinds and bad ids are "not valid".
assert.equal(code(() => readInviteToken("")), "INVITE_INVALID");
assert.equal(code(() => readInviteToken(123)), "INVITE_INVALID");
assert.equal(code(() => readInviteToken("x".repeat(3000))), "INVITE_INVALID");
assert.equal(code(() => readInviteToken("not.a.jwt")), "INVITE_INVALID");
const reset = JwtUtil.shortLivedToken({ email: "a@b.co", purpose: "password_reset" }, "5m");
assert.equal(code(() => readInviteToken(reset)), "INVITE_INVALID");
const badId = JwtUtil.shortLivedToken({ email: "a@b.co", purpose: INVITE_PURPOSE, mid: "nope" } as never, "5m");
assert.equal(code(() => readInviteToken(badId)), "INVITE_INVALID");
// Signed with another secret: not valid.
assert.equal(code(() => readInviteToken(jwt.sign({ email: "a@b.co", purpose: INVITE_PURPOSE, mid }, "other-secret"))), "INVITE_INVALID");

// Expired: its own message.
const expired = JwtUtil.shortLivedToken({ email: "a@b.co", purpose: INVITE_PURPOSE, mid } as never, "-1s" as never);
assert.equal(code(() => readInviteToken(expired)), "INVITE_EXPIRED");

// Plan badge on workspace cards.
assert.equal(planLabel("Pro", "active"), "Pro");
assert.equal(planLabel("Starter", "trialing"), "Starter trial");
assert.equal(planLabel("", "active"), null);
assert.equal(planLabel(undefined, undefined), null);

console.log("invitations: all checks passed");
process.exit(0);
