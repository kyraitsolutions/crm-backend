/**
 * How long finished jobs stay in Redis. Bull trims by these rules each time a job
 * finishes; the hourly sweep in queue/queue-cleanup.ts also trims queues that went quiet.
 *
 * Completed: 1 hour — long enough for a retried webhook to hit the same jobId and be
 * skipped, then gone. Failed: 3 days — time to look into an error, then gone.
 */
export const COMPLETED_JOB_RETENTION = { age: 60 * 60, count: 100 }; // age in seconds
export const FAILED_JOB_RETENTION = { age: 3 * 24 * 60 * 60, count: 50 };

export const defaultJobOptions = {
  removeOnComplete: COMPLETED_JOB_RETENTION,
  removeOnFail: FAILED_JOB_RETENTION,
  attempts: 3,
  backoff: {
    type: "exponential" as const,
    delay: 2000,
  },
};
