/**
 * One-time: copies the job openings that were hard-coded on the website (data/careers-jobs.json)
 * into the careers workspace (CAREERS_ACCOUNT_ID), as Open jobs. Jobs whose address (slug)
 * already exists are skipped, so running it twice is safe.
 *
 * Usage:
 *   npm run seed:careers-jobs            dry run: lists what it would add
 *   npm run seed:careers-jobs -- --apply
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import mongoose from "mongoose";

import { parseJobCreate } from "../../modules/careers/careers.dto.js";
import { JobOpeningModel } from "../../modules/careers/models/job-opening.model.js";
import { AccountModel } from "../../models/accounts.model.js";

const here = path.dirname(fileURLToPath(import.meta.url));

async function main() {
  const apply = process.argv.includes("--apply");
  const { config } = await import("../../config/index.js");
  const accountId = config.careers.accountId;
  if (!accountId) throw new Error("Set CAREERS_ACCOUNT_ID (the Kyra workspace id) first.");

  const jobs = JSON.parse(readFileSync(path.join(here, "data", "careers-jobs.json"), "utf8")) as Record<string, unknown>[];
  await mongoose.connect(config.db.url);
  try {
    const account = await AccountModel.findById(accountId).select("_id organizationId name").lean<{ _id: unknown; organizationId?: unknown; name?: string }>();
    if (!account) throw new Error(`Workspace ${accountId} not found in this database.`);
    console.log(`Workspace: ${account.name ?? accountId}`);

    let added = 0;
    let skipped = 0;
    for (const raw of jobs) {
      const input = parseJobCreate({ ...raw, status: "open" });
      const slug = String(raw.slug);
      if (await JobOpeningModel.exists({ accountId, slug })) {
        skipped++;
        console.log(`  skip  ${slug} (already there)`);
        continue;
      }
      console.log(`  ${apply ? "add " : "would add"}  ${slug}`);
      if (apply) {
        await JobOpeningModel.create({ ...input, slug, accountId, organizationId: account.organizationId ?? null, publishedAt: new Date() });
      }
      added++;
    }
    console.log(`${apply ? "Added" : "Would add"} ${added}, skipped ${skipped}.`);
    if (!apply) console.log("Dry run only. Re-run with --apply to add them.");
  } finally {
    await mongoose.disconnect();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error: unknown) => {
    console.error("seed-careers-jobs failed:", error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
