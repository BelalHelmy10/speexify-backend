import { logger } from "../lib/logger.js";
import { scheduleSessionReminders } from "../services/sessionReminderService.js";

// Database uniqueness makes reconciliation safe in API and dedicated workers.
export function startSessionReminderScheduler({ intervalMs = Number(process.env.REMINDER_INTERVAL_MS || 30_000) } = {}) {
  if (!Number.isFinite(intervalMs) || intervalMs <= 0) throw new Error("REMINDER_INTERVAL_MS must be positive");
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const result = await scheduleSessionReminders();
      if (result.queued) logger.info(result, "[reminders] deliveries scheduled");
    } catch (err) {
      logger.error({ err }, "[reminders] scheduling failed");
    } finally {
      running = false;
    }
  };
  void tick();
  const timer = setInterval(tick, intervalMs);
  return () => clearInterval(timer);
}
