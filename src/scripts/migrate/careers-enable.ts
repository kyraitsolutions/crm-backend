/**
 * Switches Careers on (or off) for one workspace. Until the admin dashboard has this switch,
 * this is how Kyra approves a workspace for Careers. A workspace can't switch it on itself.
 *
 * Usage:
 *   npm run careers:enable -- --account <workspaceId>                dry run: shows what would change
 *   npm run careers:enable -- --account <workspaceId> --apply        switch on
 *   npm run careers:enable -- --account <workspaceId> --off --apply  switch off (jobs and
 *                                                                    applications are kept)
 */
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import mongoose from "mongoose";

import { AccountModel } from "../../models/accounts.model.js";
import { CareersSettingsModel } from "../../modules/careers/models/careers-settings.model.js";

const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i > -1 ? process.argv[i + 1] : undefined;
};

async function main() {
  const accountId = arg("--account");
  const apply = process.argv.includes("--apply");
  const enabled = !process.argv.includes("--off");
  if (!accountId || !mongoose.isValidObjectId(accountId)) throw new Error("Give the workspace id: --account <workspaceId>");

  const { config } = await import("../../config/index.js");
  await mongoose.connect(config.db.url);
  try {
    const account = await AccountModel.findById(accountId).select("accountName email").lean<{ accountName?: string; email?: string }>();
    if (!account) throw new Error(`Workspace ${accountId} not found in this database.`);
    const current = await CareersSettingsModel.findOne({ accountId }).lean<{ enabled?: boolean; notifyEmails?: string[] }>();
    console.log(`Workspace: ${account.accountName ?? ""} (${accountId})`);
    console.log(`Careers now: ${current?.enabled ? "on" : "off"} → ${enabled ? "on" : "off"}`);
    console.log(`Applications are emailed to: ${current?.notifyEmails?.length ? current.notifyEmails.join(", ") : `${account.email ?? "(no email)"} (workspace email; change in Careers › Settings)`}`);
    if (!apply) {
      console.log("Dry run only. Re-run with --apply to save.");
      return;
    }
    await CareersSettingsModel.updateOne(
      { accountId },
      { $set: { enabled, enabledAt: enabled ? new Date() : null, enabledBy: enabled ? `script (${os.userInfo().username})` : "" } },
      { upsert: true },
    );
    console.log(`Saved: careers is ${enabled ? "on" : "off"} for this workspace.`);
  } finally {
    await mongoose.disconnect();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error: unknown) => {
    console.error("careers-enable failed:", error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
