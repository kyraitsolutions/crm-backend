import { MetaAdsBudgetService } from "../modules/meta/ads/meta-ads-budget.service.js";
import logger from "../utils/logger.js";

// Hourly: "Meta ads budget running low" and "ad account needs attention" alerts
// (Channels › Facebook › Ads › Budget alerts). META_ADS_BUDGET_CHECK_MINUTES changes the pace (5–720).
const minutes = Math.min(Math.max(Number(process.env.META_ADS_BUDGET_CHECK_MINUTES) || 60, 5), 720);

export function startMetaAdsBudgetWorker() {
  const service = new MetaAdsBudgetService();
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const { checked, sent } = await service.sweep();
      if (sent) logger.info("Meta ads budget alerts sent", { checked, sent });
    } catch (error) {
      logger.error("Meta ads budget worker failed", { error: error instanceof Error ? error.message : String(error) });
    } finally {
      running = false;
    }
  };
  // First run a few minutes after boot, so a deploy does not hit Meta for every workspace at once.
  setTimeout(() => void tick(), 3 * 60 * 1000);
  setInterval(tick, minutes * 60 * 1000);
}
