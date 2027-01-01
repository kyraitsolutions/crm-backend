/**
 * Privacy clean-up for data saved before visitor IPs were stored shortened (fix/lead-tracking-privacy).
 * New leads and job applications already store the network only ("49.36.12.0"); this brings the
 * existing ones in line:
 *   - leads: meta.ip shortened, meta.location.postalCode removed, coordinates rounded to ~10 km
 *   - job applications: meta.ip shortened
 * Nothing else changes, and running it twice changes nothing the second time.
 *
 * Usage:
 *   npm run migrate:shorten-visitor-ips            dry run: counts what would change, shows examples
 *   npm run migrate:shorten-visitor-ips -- --apply  save
 */
import path from "node:path";
import { pathToFileURL } from "node:url";
import mongoose, { type AnyBulkWriteOperation } from "mongoose";

import { LeadModel } from "../../models/lead.model.js";
import { JobApplicationModel } from "../../modules/careers/models/job-application.model.js";
import { maskIp, roughCoord } from "../../utils/lead-tracking.util.js";

const BATCH = 500;

type Row = {
  _id: mongoose.Types.ObjectId;
  meta?: { ip?: string; location?: { postalCode?: string; coordinates?: { lat?: unknown; lng?: unknown } } };
};

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** The $set / $unset a lead needs, or null when it is already clean. */
export function leadFix(row: Row) {
  const set: Record<string, unknown> = {};
  const unset: Record<string, ""> = {};
  const ip = row.meta?.ip ?? "";
  // A value that isn't an IP (old junk) is cleared rather than kept.
  if (ip && maskIp(ip) !== ip) set["meta.ip"] = maskIp(ip);
  if (row.meta?.location?.postalCode !== undefined) unset["meta.location.postalCode"] = "";
  const lat = num(row.meta?.location?.coordinates?.lat);
  const lng = num(row.meta?.location?.coordinates?.lng);
  if (lat !== null && roughCoord(lat) !== lat) set["meta.location.coordinates.lat"] = roughCoord(lat);
  if (lng !== null && roughCoord(lng) !== lng) set["meta.location.coordinates.lng"] = roughCoord(lng);
  if (!Object.keys(set).length && !Object.keys(unset).length) return null;
  return { ...(Object.keys(set).length && { $set: set }), ...(Object.keys(unset).length && { $unset: unset }) };
}

async function run(model: mongoose.Model<any>, label: string, filter: object, fix: (row: Row) => object | null, apply: boolean) {
  let seen = 0;
  let changed = 0;
  const examples: string[] = [];
  let ops: AnyBulkWriteOperation[] = [];
  const flush = async () => {
    if (apply && ops.length) await model.bulkWrite(ops, { ordered: false });
    ops = [];
  };
  const cursor = model.find(filter).select("meta.ip meta.location.postalCode meta.location.coordinates").lean<Row>().cursor();
  for await (const row of cursor as AsyncIterable<Row>) {
    seen++;
    const update = fix(row);
    if (!update) continue;
    changed++;
    if (examples.length < 3) examples.push(`  ${row._id}: ${JSON.stringify(update)}`);
    ops.push({ updateOne: { filter: { _id: row._id }, update } });
    if (ops.length >= BATCH) await flush();
  }
  await flush();
  console.log(`${label}: ${seen} checked, ${changed} ${apply ? "updated" : "would change"}`);
  if (examples.length) console.log(examples.join("\n"));
}

async function main() {
  const apply = process.argv.includes("--apply");
  const { config } = await import("../../config/index.js");
  await mongoose.connect(config.db.url);
  try {
    console.log(`Database: ${mongoose.connection.name}${apply ? "" : " (dry run)"}`);
    await run(
      LeadModel,
      "Leads",
      { $or: [{ "meta.ip": { $nin: ["", null] } }, { "meta.location.postalCode": { $exists: true } }, { "meta.location.coordinates.lat": { $type: "number" } }] },
      leadFix,
      apply,
    );
    await run(
      JobApplicationModel,
      "Job applications",
      { "meta.ip": { $nin: ["", null] } },
      (row) => {
        const ip = row.meta?.ip ?? "";
        return ip && maskIp(ip) !== ip ? { $set: { "meta.ip": maskIp(ip) } } : null;
      },
      apply,
    );
    if (!apply) console.log("Dry run only. Re-run with --apply to save.");
  } finally {
    await mongoose.disconnect();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error: unknown) => {
    console.error("shorten-visitor-ips failed:", error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
