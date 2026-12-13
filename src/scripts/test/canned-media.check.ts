import assert from "node:assert/strict";

import { UpsertWhatsAppCannedMessageDto } from "../../modules/whatsapp/canned/dtos/canned.dto.js";

// Saved replies: media must be something WhatsApp sends. Run: npx tsx src/scripts/test/canned-media.check.ts

const make = (data: Record<string, unknown>) => () => new UpsertWhatsAppCannedMessageDto({ name: "Price list", ...data });
const media = (mimeType: string, size = 1000, url = "https://cdn.example.com/f") => ({ url, mimeType, size, fileName: "f" });

// Accepted: one of each kind.
assert.doesNotThrow(make({ type: "image", media: media("image/png") }));
assert.doesNotThrow(make({ type: "video", media: media("video/mp4") }));
assert.doesNotThrow(make({ type: "audio", media: media("audio/ogg; codecs=opus") }), "codec suffix is fine");
assert.doesNotThrow(make({ type: "document", media: media("application/pdf", 90 * 1024 * 1024) }));
assert.doesNotThrow(make({ type: "image", media: { url: "https://cdn.example.com/old.png" } }), "older replies without a type still save");

// Refused, with a reason.
assert.throws(make({ type: "video", media: media("video/webm") }), /can't send this video format/);
assert.throws(make({ type: "image", media: media("image/webp") }), /can't send this image format/);
assert.throws(make({ type: "image", media: media("image/png", 6 * 1024 * 1024) }), /5 MB limit/);
assert.throws(make({ type: "audio", media: media("audio/mpeg", 17 * 1024 * 1024) }), /16 MB limit/);
assert.throws(make({ type: "document", media: media("application/pdf", 1000, "http://cdn.example.com/f") }), /https/);
assert.throws(make({ type: "image" }), /Upload media/);
assert.throws(make({ type: "image", media: media("image/png"), text: "x".repeat(1025) }), /1024/);
assert.throws(make({ type: "text", text: "x".repeat(4097) }), /4096/);
assert.throws(make({ type: "sticker", text: "hi" }), /Unsupported/);

// Shortcut from the name.
assert.equal(new UpsertWhatsAppCannedMessageDto({ name: "Price List 2", type: "text", text: "hi" }).shortcut, "price_list_2");

console.log("ok  saved replies: WhatsApp media rules, limits, shortcut");
