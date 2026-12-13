import { followUpService } from "../services/follow-up.service.js";
import logger from "../utils/logger.js";

const INTERVAL_MS = 60 * 1000; // every minute: follow-ups fire close to their time

/** "Follow-up due" and "reply window closing" alerts. */
export function startInboxRemindersWorker() {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const [due, windows] = await Promise.all([followUpService.sweepDue(), followUpService.sweepWindowClosing()]);
      if (due.sent || windows.sent) logger.info("Inbox reminders sent", { followUps: due.sent, windows: windows.sent });
    } catch (error) {
      logger.error("Inbox reminders worker failed", { error: error instanceof Error ? error.message : String(error) });
    } finally {
      running = false;
    }
  };
  void tick();
  setInterval(tick, INTERVAL_MS);
}
