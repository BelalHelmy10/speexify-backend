import "dotenv/config";
import { prisma } from "../src/lib/prisma.js";
import { scheduleSessionReminders } from "../src/services/sessionReminderService.js";
import { processNotificationDeliveryBatch } from "../src/services/emailService.js";

// Use the same preference-aware outbox as the always-on reminder worker.
try {
  console.log(await scheduleSessionReminders({ kinds: ["24h"] }));
  console.log(await processNotificationDeliveryBatch());
} finally {
  await prisma.$disconnect();
}
