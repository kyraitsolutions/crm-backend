import mongoose from "mongoose";
import { config } from "../config/index.js";
import { startWorker } from "./email.worker.js";
async function start() {
  await mongoose.connect(config.db.url);
  console.log("✅ MongoDB connected inside worker process"); 

  // Register all workers
  await import("./whatsapp/index.js");
  await import("./ai-agent/knowledge-ingestion.worker.js");
  const { startSubscriptionLifecycleWorker } = await import(
    "./subscription.worker.js"
  );
  startSubscriptionLifecycleWorker();
  const { startClientRetentionWorker } = await import("./client-retention.worker.js");
  startClientRetentionWorker();
  const { startNotificationSlaWorker } = await import(
    "./notification-sla.worker.js" 
  );
  startNotificationSlaWorker();
  const { startInboxRemindersWorker } = await import("./inbox-reminders.worker.js");
  startInboxRemindersWorker();
  const { startMetaAdsBudgetWorker } = await import("./meta-ads-budget.worker.js");
  startMetaAdsBudgetWorker();
  startWorker();

  // Hourly: remove completed jobs older than 1 hour and failed ones older than 3 days from Redis.
  const { startQueueCleanup } = await import("../queue/queue-cleanup.js");
  startQueueCleanup();
}

start().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
