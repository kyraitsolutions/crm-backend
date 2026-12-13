import mongoose from "mongoose";

import { config } from "../../config/index.js";

// Lead form names were unique across every customer (index formName_1), so a second workspace
// could not call its form "contact". This drops that index and adds { accountId, formName }
// unique. Reports duplicate names inside one workspace first and stops if there are any.
// Run: npm run migrate:lead-form-indexes            (dry run: shows what it would do)
//      npm run migrate:lead-form-indexes -- --apply

const apply = process.argv.includes("--apply");

async function main() {
  await mongoose.connect(config.db.url);
  const forms = mongoose.connection.collection("forms");
  const indexes = await forms.indexes();
  const old = indexes.find((index) => index.name === "formName_1");
  const wanted = indexes.find((index) => index.name === "accountId_1_formName_1");

  const duplicates = await forms
    .aggregate([{ $group: { _id: { accountId: "$accountId", formName: "$formName" }, n: { $sum: 1 } } }, { $match: { n: { $gt: 1 } } }])
    .toArray();

  console.log(`formName_1 (global unique): ${old ? "present" : "absent"}`);
  console.log(`accountId_1_formName_1:     ${wanted ? "present" : "absent"}`);
  console.log(`duplicate names in one workspace: ${duplicates.length}`);
  if (duplicates.length) {
    console.log(duplicates.slice(0, 20));
    console.log("Rename these forms first, then run again.");
    process.exitCode = 1;
    return;
  }
  if (!apply) {
    console.log("Dry run. Add --apply to change the indexes.");
    return;
  }
  if (old) {
    await forms.dropIndex("formName_1");
    console.log("Dropped formName_1");
  }
  if (!wanted) {
    await forms.createIndex({ accountId: 1, formName: 1 }, { unique: true, name: "accountId_1_formName_1" });
    console.log("Created accountId_1_formName_1");
  }
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
