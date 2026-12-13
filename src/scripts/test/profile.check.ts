import assert from "node:assert/strict";

import { buildProfileUpdate } from "../../dtos/profile-update.dto.js";
import { HttpError } from "../../utils/http.error.js";

// Profile partial update rules. Run: npm run test:profile

const fails = (body: unknown, code: string) => {
  try {
    buildProfileUpdate(body);
  } catch (error) {
    assert.ok(error instanceof HttpError);
    assert.equal(error.code, code);
    return;
  }
  assert.fail(`expected ${code} for ${JSON.stringify(body)}`);
};

// Only what is sent: the settings form never touches the address.
assert.deepEqual(buildProfileUpdate({ firstName: " Asha ", lastName: "Rao", timeZone: "Asia/Kolkata" }), {
  firstName: "Asha",
  lastName: "Rao",
  timeZone: "Asia/Kolkata",
});
assert.deepEqual(buildProfileUpdate({}), {});
assert.deepEqual(buildProfileUpdate(null), {});
console.log("partial ok");

// Address keys become dotted paths, so one field never blanks the others.
assert.deepEqual(buildProfileUpdate({ city: "Kolkata", pincode: "700001" }), { "address.city": "Kolkata", "address.pincode": "700001" });
console.log("address ok");

// Phone: E.164 when valid, "" clears, junk is refused.
assert.deepEqual(buildProfileUpdate({ phone: "+91 98765 43210" }), { phone: "+919876543210" });
assert.deepEqual(buildProfileUpdate({ phone: "" }), { phone: "" });
fails({ phone: "12" }, "INVALID_PHONE");
console.log("phone ok");

// Photo: URL, or ""/null to remove.
assert.deepEqual(buildProfileUpdate({ avatar: "https://cdn.example.com/a.png" }), { profilePicture: "https://cdn.example.com/a.png" });
assert.deepEqual(buildProfileUpdate({ avatar: null }), { profilePicture: "" });
fails({ avatar: "javascript:alert(1)" }, "INVALID_PROFILE");
console.log("avatar ok");

// Validation.
fails({ firstName: "" }, "INVALID_PROFILE");
fails({ firstName: "x".repeat(61) }, "INVALID_PROFILE");
fails({ timeZone: "Mars/Olympus" }, "INVALID_PROFILE");
assert.deepEqual(buildProfileUpdate({ timeZone: "" }), { timeZone: "" });
// Fields the old form also sent are ignored, not stored.
assert.deepEqual(buildProfileUpdate({ firstName: "A", accountName: "x", supportEmail: "y", userId: "z", emails: [] }), { firstName: "A" });
console.log("validation ok");
console.log("profile checks passed");
