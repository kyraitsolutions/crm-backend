import assert from "node:assert/strict";

import { escapeRegex } from "../../dtos/lead-list.dto.js";
import { ACTION_REQUIRED, parseStatuses } from "../../modules/whatsapp/templates/repositories/whatsapp-template.repository.js";

// Template list filters (Settings › WhatsApp › Templates). Run: npm run test:whatsapp-templates

// Status tab → statuses; unknown values and non-strings (qs arrays / objects) are dropped.
assert.deepEqual(parseStatuses("APPROVED"), ["APPROVED"]);
assert.deepEqual(parseStatuses("pending"), ["PENDING"]);
assert.deepEqual(parseStatuses("REJECTED,PAUSED,DISABLED"), ["REJECTED", "PAUSED", "DISABLED"]);
assert.deepEqual(parseStatuses(" rejected , nope "), ["REJECTED"]);
assert.deepEqual(parseStatuses(["APPROVED"]), []);
assert.deepEqual(parseStatuses({ $ne: "x" }), []);
assert.deepEqual(parseStatuses(undefined), []);
assert.deepEqual([...ACTION_REQUIRED], ["REJECTED", "PAUSED", "DISABLED"]);

// Search is literal: regex characters can't change the query or hang it.
assert.equal(escapeRegex("order_update"), "order_update");
assert.equal(escapeRegex("(a+)+$"), "\\(a\\+\\)\\+\\$");
assert.ok(new RegExp(escapeRegex("diwali.offer"), "i").test("diwali.offer"));
assert.ok(!new RegExp(escapeRegex("diwali.offer"), "i").test("diwali_offer"));

console.log("whatsapp-templates: all checks passed");
