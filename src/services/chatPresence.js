// Who is online in Messages. Open Speexify pages and the learner app ask for
// the unread count every minute while they're on screen, so that request (and
// every other chat request) is the sign of life; nothing extra is sent.
import { prisma } from "../lib/prisma.js";
import { logger } from "../lib/logger.js";
import { publishUserEvent } from "./notificationStreamHub.js";

// One missed minute is allowed before someone shows as away.
export const ONLINE_MS = 130_000;
const WRITE_EVERY_MS = 45_000;
const REMEMBER_MAX = 5_000;
const lastWrite = new Map();

export function presenceView(seenAt, now = Date.now()) {
  const at = seenAt ? new Date(seenAt).getTime() : 0;
  return { online: at > 0 && now - at < ONLINE_MS, lastSeenAt: at ? new Date(at).toISOString() : null };
}

/** Best-effort and never awaited by a request: presence must not slow or fail a message. */
export async function touchPresence(userId, { db = prisma, now = Date.now() } = {}) {
  const before = lastWrite.get(userId) || 0;
  if (now - before < WRITE_EVERY_MS) return false;
  lastWrite.delete(userId);
  lastWrite.set(userId, now);
  if (lastWrite.size > REMEMBER_MAX) lastWrite.delete(lastWrite.keys().next().value);
  try {
    const seenAt = new Date(now);
    await db.chatPresence.upsert({ where: { userId }, create: { userId, seenAt }, update: { seenAt } });
    // Just came online: the people they talk to see the dot turn green at once.
    if (now - before >= ONLINE_MS) {
      const conversations = await db.chatConversation.findMany({
        where: { OR: [{ teacherId: userId }, { learnerId: userId }] },
        select: { teacherId: true, learnerId: true },
        take: 200,
      });
      for (const c of conversations) {
        publishUserEvent(c.teacherId === userId ? c.learnerId : c.teacherId, "chat", {
          kind: "presence", userId, ...presenceView(seenAt, now),
        });
      }
    }
    return true;
  } catch (err) {
    lastWrite.delete(userId);
    logger.warn({ err, userId }, "[chat] presence not saved");
    return false;
  }
}
