import type { Queue } from "bull";

import { COMPLETED_JOB_RETENTION, FAILED_JOB_RETENTION } from "../config/bull.config.js";
import { redisErrorMessage } from "../config/redis.config.js";
import logger from "../utils/logger.js";

/**
 * Hourly sweep that removes finished jobs from Redis.
 *
 * Bull already trims a queue when one of its jobs finishes (removeOnComplete / removeOnFail),
 * but a queue that goes quiet keeps its old jobs forever. This sweep covers that case, so
 * completed jobs never stay longer than COMPLETED_JOB_RETENTION and failed ones longer than
 * FAILED_JOB_RETENTION, whatever options they were added with.
 *
 * Only KyraCRM's own queues are swept. Waiting, delayed and active jobs are never touched.
 * Running it from more than one worker process is harmless: removal is idempotent.
 */

const SWEEP_EVERY_MS = 60 * 60 * 1000;
const BATCH_LIMIT = 1000; // removed per queue and state per run, keeps each Redis call short

let timer: NodeJS.Timeout | undefined;

async function kyraQueues(): Promise<Queue[]> {
  const [{ emailQueue }, ai, delay, contacts, history, knowledge] = await Promise.all([
    import("./queue.js"),
    import("./whatsapp/ai-agent.queue.js"),
    import("./whatsapp/chatflow-delay.queue.js"),
    import("./whatsapp/contactSyncQueue.js"),
    import("./whatsapp/history.queue.js"),
    import("./ai-agent/knowledge-ingestion.queue.js"),
  ]);
  return [
    emailQueue,
    ai.whatsappAiAgentQueue,
    delay.chatflowDelayQueue,
    contacts.contactSyncQueue,
    history.historyQueue,
    knowledge.knowledgeIngestionQueue,
  ] as Queue[];
}

export async function sweepFinishedJobs(): Promise<Record<string, { completed: number; failed: number }>> {
  const report: Record<string, { completed: number; failed: number }> = {};
  for (const queue of await kyraQueues()) {
    try {
      const completed = await queue.clean(COMPLETED_JOB_RETENTION.age * 1000, "completed", BATCH_LIMIT);
      const failed = await queue.clean(FAILED_JOB_RETENTION.age * 1000, "failed", BATCH_LIMIT);
      report[queue.name] = { completed: completed.length, failed: failed.length };
    } catch (error) {
      logger.warn("Queue cleanup failed", { queue: queue.name, error: redisErrorMessage(error) });
    }
  }
  const removed = Object.values(report).reduce((n, r) => n + r.completed + r.failed, 0);
  if (removed) logger.info("Queue cleanup removed finished jobs", { removed, report });
  return report;
}

/** Runs one sweep now, then every hour. Safe to call more than once. */
export function startQueueCleanup(): void {
  if (timer) return;
  const run = () => void sweepFinishedJobs().catch(() => undefined);
  run();
  timer = setInterval(run, SWEEP_EVERY_MS);
  timer.unref();
}

export function stopQueueCleanup(): void {
  if (timer) clearInterval(timer);
  timer = undefined;
}
