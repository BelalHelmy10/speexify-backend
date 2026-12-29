// The email sent when a trainer–learner message waits unread. It is queued
// with the first unread message and goes out CHAT_EMAIL_DELAY_MS later, only if
// that message is still unread by then (the delivery worker asks here). If more
// messages come while that one still waits, another follows after
// CHAT_EMAIL_REPEAT_MS.
import { prisma } from "../lib/prisma.js";

export const CHAT_EMAIL_EVENT = "chat_message_unread";
export const CHAT_EMAIL_DELAY_MS = 15 * 60_000;
export const CHAT_EMAIL_REPEAT_MS = 12 * 60 * 60_000;

export async function checkChatEmailDelivery(delivery, { db = prisma } = {}) {
  const { conversationId, side, messageId } = delivery.payload || {};
  if (!Number.isInteger(conversationId) || !["teacher", "learner"].includes(side) || !Number.isInteger(messageId)) {
    return { allowed: false, status: "CANCELED" };
  }
  const conversation = await db.chatConversation.findUnique({
    where: { id: conversationId },
    select: { teacherUnread: true, learnerUnread: true, teacherLastReadId: true, learnerLastReadId: true },
  });
  if (!conversation) return { allowed: false, status: "CANCELED" };
  const unread = side === "teacher" ? conversation.teacherUnread : conversation.learnerUnread;
  const lastReadId = side === "teacher" ? conversation.teacherLastReadId : conversation.learnerLastReadId;
  // Read in the meantime, on the website or in the app.
  if (unread <= 0 || lastReadId >= messageId) return { allowed: false, status: "CANCELED" };
  return { allowed: true };
}
