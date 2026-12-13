import dns from "node:dns";
import mongoose from "mongoose";
import { config } from "../config/index.js";
import { ContactModel } from "../models/contact.model.js";
import { syncNotificationEventTypes } from "../modules/notifications/services/sync-event-types.service.js";
import logger from "../utils/logger.js";

/**
 * mongodb+srv:// needs a DNS SRV lookup. Some machines (VPN / local DNS proxy)
 * give Node only 127.0.0.1, which refuses SRV queries. Fall back to public DNS then.
 */
function useWorkingDnsForSrv() {
  const onlyLoopback = dns.getServers().every((server) => server.startsWith("127.") || server === "::1");
  if (config.db.url.startsWith("mongodb+srv://") && onlyLoopback) {
    dns.setServers(["8.8.8.8", "1.1.1.1"]);
  }
}

export async function initDB() {
  try {
    useWorkingDnsForSrv();
    await mongoose.connect(config.db.url);
    try {
      const indexes = await ContactModel.collection.indexes();
      for (const idx of indexes) {
        const key = (idx as { key?: Record<string, number> }).key || {};
        const name = String((idx as { name?: string }).name || "");
        const unique = Boolean((idx as { unique?: boolean }).unique);
        const keys = Object.keys(key);
        const isEmailPair =
          unique && keys.length === 2 && key.accountId === 1 && key.email === 1;
        const isPhonePair =
          unique && keys.length === 2 && key.accountId === 1 && key.phone === 1;
        if (
          name === "uniq_account_email" ||
          name === "uniq_account_phone" ||
          isEmailPair ||
          isPhonePair
        ) {
          try {
            await ContactModel.collection.dropIndex(name);
          } catch {
            // Index may already be gone.
          }
        }
      }
      await ContactModel.syncIndexes();
    } catch (error) {
      logger.warn("Contact index sync skipped", {
        error: error instanceof Error ? error.message : String(error),
      });
    }

    try {
      await syncNotificationEventTypes();
    } catch (error) {
      logger.warn("Notification event type sync skipped", {
        error: error instanceof Error ? error.message : String(error),
      });
    }

    logger.info("Database connected successfully");
  } catch (error) {
    logger.error("Database connection failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    process.exit(1);
  }
}
