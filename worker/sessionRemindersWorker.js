import "dotenv/config";
import { logger } from "../src/lib/logger.js";
import { startSessionReminderScheduler } from "../src/jobs/sessionReminders.js";

const intervalMs = Number(process.env.REMINDER_INTERVAL_MS || 30_000);

if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
  throw new Error("REMINDER_INTERVAL_MS must be a positive number");
}

logger.info({ intervalMs }, "[worker:session-reminders] starting");
const stop = startSessionReminderScheduler({ intervalMs });

const shutdown = (signal) => {
  logger.info({ signal }, "[worker:session-reminders] stopping");
  try {
    stop();
  } catch (err) {
    logger.error({ err }, "[worker:session-reminders] stop failed");
  }
  process.exit(0);
};

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
