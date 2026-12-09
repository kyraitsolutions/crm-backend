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
  const { startNotificationSlaWorker } = await import(
    "./notification-sla.worker.js" 
  );
  startNotificationSlaWorker();
  const { startInboxRemindersWorker } = await import("./inbox-reminders.worker.js");
  startInboxRemindersWorker();
  startWorker();
}

start().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
