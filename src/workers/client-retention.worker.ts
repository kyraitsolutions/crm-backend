import { purgeExpiredClients } from "../admin/modules/clients/admin-clients-purge.service.js";
import logger from "../utils/logger.js";

// Erases clients deleted in the admin dashboard more than ADMIN_CLIENT_RETENTION_DAYS ago
// (default 30; 0 turns it off). Until then a delete can be undone with Restore.
const INTERVAL_MS = 60 * 60 * 1000;

export function startClientRetentionWorker() {
  const tick = async () => {
    try {
      const { erased } = await purgeExpiredClients();
      if (erased) logger.info("Client retention: erased deleted clients", { erased });
    } catch (error) {
      logger.error("Client retention worker failed", { error: (error as Error).message });
    }
  };
  void tick();
  setInterval(tick, INTERVAL_MS);
}
