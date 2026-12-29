// Trainer–learner messages outside the classroom (the Messages dock at the
// bottom of the website, and Messages in the learner app).
//
// - One conversation per trainer–learner pair.
// - A pair may start one once they have a booking together: a session that
//   isn't canceled (one-on-one, group or training) or a free trial whose
//   learner account is linked. This includes everything booked before the
//   feature existed: it is worked out from the bookings, nothing is copied.
// - A conversation never closes once it exists.
// - Admins can read every conversation (read-only); nobody else but the pair.
//
// The classroom chat (ClassroomMessage) is separate: it belongs to one lesson.

import { prisma } from "../lib/prisma.js";
import { logger } from "../lib/logger.js";
import { publishUserEvent } from "./notificationStreamHub.js";
import { sendAppPush } from "./appPushService.js";
import { pushConfiguration, sendDeviceNotification } from "./pushNotificationService.js";
import { enqueueEmail } from "./emailService.js";
import { bilingualLearnerEmail, chatMessageEmail, normalizeEmailLocale } from "./emailTemplates.js";
import { getNotificationPreferences, notificationLanguage } from "../lib/notificationPreferences.js";
import { CHAT_EMAIL_DELAY_MS, CHAT_EMAIL_EVENT, CHAT_EMAIL_REPEAT_MS } from "./chatEmailDelivery.js";
import { CHAT_FILES_PER_MESSAGE, attachmentLine, serializeAttachment, signedFilePath } from "./chatAttachments.js";
import { presenceView } from "./chatPresence.js";

export const MESSAGE_MAX_LENGTH = 5000;
const PREVIEW_LENGTH = 140;
const PAGE_DEFAULT = 30;
const PAGE_MAX = 100;
const LIST_MAX = 200;
const BROWSER_PUSH_TTL_S = 24 * 3600;

export class ChatError extends Error {
  constructor(status, message, code) {
    super(message);
    this.name = "ChatError";
    this.status = status;
    this.code = code;
  }
}

/** The kill switch: CHAT_ENABLED=false hides the chat everywhere. */
export function chatEnabled() {
  return String(process.env.CHAT_ENABLED ?? "true").trim().toLowerCase() !== "false";
}

/** Which side of a conversation a role takes; admins and others take none. */
export function chatSide(role) {
  if (role === "teacher") return "teacher";
  if (role === "learner") return "learner";
  return null;
}

const otherSide = (side) => (side === "teacher" ? "learner" : "teacher");
const sideKey = (side) => (side === "teacher" ? "teacherId" : "learnerId");

const personSelect = {
  id: true, name: true, avatarUrl: true, role: true, isDisabled: true, deletedAt: true,
  chatPresence: { select: { seenAt: true } },
};
const withAttachments = { attachments: { orderBy: { createdAt: "asc" } } };
const lastMessageSelect = {
  id: true, body: true, senderId: true, createdAt: true,
  attachments: { orderBy: { createdAt: "asc" }, select: { kind: true, name: true } },
};

function publicPerson(user) {
  if (!user) return null;
  return { id: user.id, name: user.name || null, avatarUrl: user.avatarUrl || null, role: user.role };
}

/** A person as the other side of a conversation sees them, with their green dot. */
function chatPerson(user, now = Date.now()) {
  return user ? { ...publicPerson(user), ...presenceView(user.chatPresence?.seenAt, now) } : null;
}

const canReach = (user) => Boolean(user && !user.isDisabled && !user.deletedAt);

/**
 * Trims the text, drops control characters (keeping new lines and tabs) and
 * collapses long runs of blank lines.
 */
export function cleanMessageBody(value) {
  const text = String(value ?? "")
    .replace(/\r\n?/g, "\n")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .replace(/\n{4,}/g, "\n\n\n")
    .trim();
  return text;
}

export function previewOf(body, length = PREVIEW_LENGTH) {
  const flat = String(body || "").replace(/\s+/g, " ").trim();
  return flat.length > length ? `${flat.slice(0, length - 1).trimEnd()}…` : flat;
}

/** What a list, notification or email says about a message: its words, or its files. */
export function messageLine(message, locale = "en") {
  return previewOf(message.body) || attachmentLine(message.attachments, locale);
}

/** The newest message as a conversation list shows it. */
function lastMessageView(message, viewerId) {
  if (!message) return null;
  const first = message.attachments?.[0];
  return {
    id: message.id,
    body: messageLine(message),
    // Lets the website and app say "Photo" in the reader's language.
    file: !message.body && first ? { kind: first.kind, name: first.name, count: message.attachments.length } : null,
    fromMe: viewerId != null && message.senderId === viewerId,
    createdAt: new Date(message.createdAt).toISOString(),
  };
}

// ─── who may talk to whom ───────────────────────────────────────────────────

function sessionWithLearner(learnerId) {
  return {
    status: { not: "canceled" },
    OR: [
      { userId: learnerId },
      { participants: { some: { userId: learnerId, status: { not: "canceled" } } } },
    ],
  };
}

/** True when the trainer and learner have (or had) a booking together. */
export async function isLinked(teacherId, learnerId, { db = prisma } = {}) {
  const [session, trial] = await Promise.all([
    db.session.findFirst({ where: { teacherId, ...sessionWithLearner(learnerId) }, select: { id: true } }),
    db.trialBooking.findFirst({
      where: { trainerId: teacherId, learnerId, status: { not: "CANCELLED" } },
      select: { id: true },
    }),
  ]);
  return Boolean(session || trial);
}

function rememberSession(map, personId, session, now) {
  if (!personId || !session?.startAt) return;
  const entry = map.get(personId) || { nextSession: null, lastSession: null };
  const view = { id: session.id ?? null, title: session.title || null, startAt: new Date(session.startAt).toISOString() };
  const startMs = new Date(session.startAt).getTime();
  // A lesson that started in the last hour still counts as "next".
  if (startMs >= now - 60 * 60_000) {
    if (!entry.nextSession || startMs < Date.parse(entry.nextSession.startAt)) entry.nextSession = view;
  } else if (!entry.lastSession || startMs > Date.parse(entry.lastSession.startAt)) {
    entry.lastSession = view;
  }
  map.set(personId, entry);
}

/**
 * Everyone this user has a booking with, each with their next and last
 * session: a trainer's learners, or a learner's trainers.
 * @returns {Promise<Map<number, {nextSession: object|null, lastSession: object|null}>>}
 */
export async function linkedPeople(user, { db = prisma, now = Date.now() } = {}) {
  const side = chatSide(user.role);
  const people = new Map();
  if (side === "teacher") {
    const [sessions, trials] = await Promise.all([
      db.session.findMany({
        where: { teacherId: user.id, status: { not: "canceled" } },
        select: {
          id: true, title: true, startAt: true, userId: true,
          participants: { where: { status: { not: "canceled" } }, select: { userId: true } },
        },
        orderBy: { startAt: "desc" },
        take: 500,
      }),
      db.trialBooking.findMany({
        where: { trainerId: user.id, learnerId: { not: null }, status: { not: "CANCELLED" } },
        select: { learnerId: true, sessionId: true, slot: { select: { startAt: true } } },
        take: LIST_MAX,
      }),
    ]);
    for (const session of sessions) {
      const learnerIds = new Set([session.userId, ...(session.participants || []).map((p) => p.userId)].filter(Boolean));
      for (const learnerId of learnerIds) rememberSession(people, learnerId, session, now);
    }
    for (const trial of trials) {
      if (people.has(trial.learnerId)) continue;
      rememberSession(people, trial.learnerId, { id: trial.sessionId, title: null, startAt: trial.slot?.startAt }, now);
      if (!people.has(trial.learnerId)) people.set(trial.learnerId, { nextSession: null, lastSession: null });
    }
  } else if (side === "learner") {
    const [sessions, trials] = await Promise.all([
      db.session.findMany({
        where: { teacherId: { not: null }, ...sessionWithLearner(user.id) },
        select: { id: true, title: true, startAt: true, teacherId: true },
        orderBy: { startAt: "desc" },
        take: 500,
      }),
      db.trialBooking.findMany({
        where: { learnerId: user.id, trainerId: { not: null }, status: { not: "CANCELLED" } },
        select: { trainerId: true, sessionId: true, slot: { select: { startAt: true } } },
        take: LIST_MAX,
      }),
    ]);
    for (const session of sessions) rememberSession(people, session.teacherId, session, now);
    for (const trial of trials) {
      if (people.has(trial.trainerId)) continue;
      rememberSession(people, trial.trainerId, { id: trial.sessionId, title: null, startAt: trial.slot?.startAt }, now);
      if (!people.has(trial.trainerId)) people.set(trial.trainerId, { nextSession: null, lastSession: null });
    }
  }
  return people;
}

// ─── reading ────────────────────────────────────────────────────────────────

function unreadFor(conversation, side) {
  return side === "teacher" ? conversation.teacherUnread : conversation.learnerUnread;
}

function lastReadFor(conversation, side) {
  return side === "teacher" ? conversation.teacherLastReadId : conversation.learnerLastReadId;
}

const SITE = "https://www.speexify.com";
function fileLink(id) {
  const path = signedFilePath(id);
  return path ? `${SITE}/api${path}` : `${SITE}/dashboard/messages`;
}

/**
 * `files` says what the reader's program can do with attachments: "cookie"
 * (the website), "signed" (the learner app), or "none" (app versions from
 * before files existed, which get a line and a link instead of an empty bubble).
 * That link opens the file itself, with no sign-in: a phone's browser is often
 * signed out, or signed in as someone else.
 */
function serializeMessage(message, viewerId, sessionsById = new Map(), files = "cookie") {
  const about = message.sessionId ? sessionsById.get(message.sessionId) : null;
  const attachments = message.attachments || [];
  const body = files === "none" && attachments.length
    ? [message.body, ...attachments.map((a) => `${attachmentLine([a])}\n${fileLink(a.id)}`)].filter(Boolean).join("\n\n")
    : message.body;
  return {
    id: message.id,
    body,
    attachments: files === "none" ? [] : attachments.map((a) => serializeAttachment(a, { signed: files === "signed" })),
    // The sender's own id for it, so its "sending" copy is replaced, not doubled.
    clientId: viewerId != null && message.senderId === viewerId ? message.clientId ?? null : null,
    senderId: message.senderId ?? null,
    fromMe: viewerId != null && message.senderId === viewerId,
    createdAt: new Date(message.createdAt).toISOString(),
    about: about ? { sessionId: about.id, title: about.title || null, startAt: new Date(about.startAt).toISOString() } : null,
  };
}

async function sessionsFor(messages, db) {
  const ids = [...new Set(messages.map((m) => m.sessionId).filter(Boolean))];
  if (!ids.length) return new Map();
  const rows = await db.session.findMany({ where: { id: { in: ids } }, select: { id: true, title: true, startAt: true } });
  return new Map(rows.map((row) => [row.id, row]));
}

/** Total unread messages for the Messages badge. */
export async function unreadTotal(user, { db = prisma } = {}) {
  const side = chatSide(user.role);
  if (!side) return 0;
  const field = side === "teacher" ? "teacherUnread" : "learnerUnread";
  const result = await db.chatConversation.aggregate({
    where: { [sideKey(side)]: user.id, [field]: { gt: 0 } },
    _sum: { [field]: true },
  });
  return Number(result?._sum?.[field] || 0);
}

/**
 * The Messages list: conversations with messages first (newest first), then
 * people this user has a booking with but hasn't written to yet.
 */
export async function listConversations(user, { db = prisma, now = Date.now() } = {}) {
  const side = chatSide(user.role);
  if (!side) return { items: [], unreadTotal: 0 };
  const [conversations, linked] = await Promise.all([
    db.chatConversation.findMany({
      where: { [sideKey(side)]: user.id },
      orderBy: [{ lastMessageAt: { sort: "desc", nulls: "last" } }, { id: "desc" }],
      take: LIST_MAX,
      include: {
        teacher: { select: personSelect },
        learner: { select: personSelect },
        messages: { orderBy: { id: "desc" }, take: 1, select: lastMessageSelect },
      },
    }),
    linkedPeople(user, { db, now }),
  ]);

  const items = [];
  const seen = new Set();
  for (const conversation of conversations) {
    const person = side === "teacher" ? conversation.learner : conversation.teacher;
    if (!person || person.deletedAt) continue;
    seen.add(person.id);
    const last = conversation.messages?.[0] || null;
    const sessions = linked.get(person.id) || { nextSession: null, lastSession: null };
    items.push({
      id: conversation.id,
      person: chatPerson(person, now),
      lastMessage: lastMessageView(last, user.id),
      unread: unreadFor(conversation, side),
      otherLastReadId: lastReadFor(conversation, otherSide(side)),
      nextSession: sessions.nextSession,
      lastSession: sessions.lastSession,
      canSend: canReach(person),
    });
  }

  const newIds = [...linked.keys()].filter((id) => !seen.has(id));
  if (newIds.length) {
    const people = await db.user.findMany({
      where: { id: { in: newIds }, role: otherSide(side), isDisabled: false, deletedAt: null },
      select: personSelect,
    });
    const fresh = people.map((person) => ({
      id: null,
      person: chatPerson(person, now),
      lastMessage: null,
      unread: 0,
      otherLastReadId: 0,
      nextSession: linked.get(person.id)?.nextSession || null,
      lastSession: linked.get(person.id)?.lastSession || null,
      canSend: true,
    }));
    // Soonest next session first, then the most recent past one.
    fresh.sort((a, b) => {
      const an = a.nextSession ? Date.parse(a.nextSession.startAt) : Infinity;
      const bn = b.nextSession ? Date.parse(b.nextSession.startAt) : Infinity;
      if (an !== bn) return an - bn;
      const al = a.lastSession ? Date.parse(a.lastSession.startAt) : 0;
      const bl = b.lastSession ? Date.parse(b.lastSession.startAt) : 0;
      return bl - al;
    });
    items.push(...fresh.slice(0, Math.max(0, LIST_MAX - items.length)));
  }

  return { items, unreadTotal: items.reduce((sum, item) => sum + (item.unread || 0), 0) };
}

/** Loads a conversation and checks the viewer belongs to it (or is an admin). */
async function loadConversation(conversationId, viewer, { db = prisma, admin = false } = {}) {
  const id = Number(conversationId);
  if (!Number.isSafeInteger(id) || id <= 0) throw new ChatError(400, "Invalid conversation", "invalid_conversation");
  const conversation = await db.chatConversation.findUnique({
    where: { id },
    include: { teacher: { select: personSelect }, learner: { select: personSelect } },
  });
  if (!conversation) throw new ChatError(404, "Conversation not found", "not_found");
  if (admin) return { conversation, side: null };
  const side = chatSide(viewer.role);
  if (!side || conversation[sideKey(side)] !== viewer.id) throw new ChatError(404, "Conversation not found", "not_found");
  return { conversation, side };
}

function conversationView(conversation, side) {
  if (!side) {
    return {
      id: conversation.id,
      teacher: publicPerson(conversation.teacher),
      learner: publicPerson(conversation.learner),
      createdAt: new Date(conversation.createdAt).toISOString(),
    };
  }
  const person = side === "teacher" ? conversation.learner : conversation.teacher;
  return {
    id: conversation.id,
    person: chatPerson(person),
    canSend: canReach(person),
    unread: unreadFor(conversation, side),
    otherLastReadId: lastReadFor(conversation, otherSide(side)),
  };
}

/**
 * One page of messages, oldest first. `before` loads older ones (scrolling
 * up); `after` loads newer ones (the app's polling while a thread is open).
 */
export async function listMessages(viewer, conversationId, { before, after, limit, admin = false, files = "cookie", db = prisma } = {}) {
  const { conversation, side } = await loadConversation(conversationId, viewer, { db, admin });
  const take = Math.min(Math.max(Number(limit) || PAGE_DEFAULT, 1), PAGE_MAX);
  const beforeId = Number(before);
  const afterId = Number(after);
  let rows;
  let hasMore = false;
  if (Number.isSafeInteger(afterId) && afterId >= 0 && after !== undefined && after !== null && after !== "") {
    rows = await db.chatMessage.findMany({
      where: { conversationId: conversation.id, id: { gt: afterId } },
      orderBy: { id: "asc" },
      take: take + 1,
      include: withAttachments,
    });
    hasMore = rows.length > take;
    rows = rows.slice(0, take);
  } else {
    rows = await db.chatMessage.findMany({
      where: { conversationId: conversation.id, ...(Number.isSafeInteger(beforeId) && beforeId > 0 ? { id: { lt: beforeId } } : {}) },
      orderBy: { id: "desc" },
      take: take + 1,
      include: withAttachments,
    });
    hasMore = rows.length > take;
    rows = rows.slice(0, take).reverse();
  }
  const sessions = await sessionsFor(rows, db);
  return {
    conversation: conversationView(conversation, side),
    items: rows.map((row) => serializeMessage(row, admin ? null : viewer.id, sessions, files)),
    hasMore,
  };
}

// ─── writing ────────────────────────────────────────────────────────────────

/**
 * Finds or starts the conversation with a person (or with the other person on
 * a session). Starting one needs a booking together.
 */
export async function openConversation(viewer, { personId, sessionId } = {}, { db = prisma } = {}) {
  const side = chatSide(viewer.role);
  if (!side) throw new ChatError(403, "Only trainers and learners can send messages", "not_a_participant");

  let otherId = Number(personId) || null;
  if (!otherId && sessionId) {
    const session = await db.session.findUnique({
      where: { id: Number(sessionId) },
      select: {
        id: true, status: true, teacherId: true, userId: true,
        participants: { where: { status: { not: "canceled" } }, select: { userId: true } },
      },
    });
    if (!session) throw new ChatError(404, "Session not found", "not_found");
    const learnerIds = [...new Set([session.userId, ...(session.participants || []).map((p) => p.userId)].filter(Boolean))];
    if (side === "learner") {
      if (!learnerIds.includes(viewer.id)) throw new ChatError(404, "Session not found", "not_found");
      otherId = session.teacherId;
    } else {
      if (session.teacherId !== viewer.id) throw new ChatError(404, "Session not found", "not_found");
      if (learnerIds.length !== 1) throw new ChatError(400, "Pick which learner to message", "pick_learner");
      otherId = learnerIds[0];
    }
    if (!otherId) throw new ChatError(409, "This session has no trainer yet", "no_trainer");
  }
  if (!Number.isSafeInteger(otherId) || otherId <= 0 || otherId === viewer.id) {
    throw new ChatError(400, "Choose who to message", "invalid_person");
  }

  const other = await db.user.findUnique({ where: { id: otherId }, select: personSelect });
  if (!other || other.deletedAt || chatSide(other.role) !== otherSide(side)) {
    throw new ChatError(404, "Person not found", "not_found");
  }
  const teacherId = side === "teacher" ? viewer.id : other.id;
  const learnerId = side === "learner" ? viewer.id : other.id;

  const existing = await db.chatConversation.findUnique({
    where: { teacherId_learnerId: { teacherId, learnerId } },
    include: { teacher: { select: personSelect }, learner: { select: personSelect } },
  });
  if (existing) return conversationView(existing, side);

  if (!canReach(other)) throw new ChatError(403, "This account is no longer active", "inactive");
  if (!(await isLinked(teacherId, learnerId, { db }))) {
    throw new ChatError(403, "You can message trainers and learners you have a booking with", "not_linked");
  }
  // Two first messages at once both land here: upsert keeps one conversation.
  const created = await db.chatConversation.upsert({
    where: { teacherId_learnerId: { teacherId, learnerId } },
    create: { teacherId, learnerId },
    update: {},
    include: { teacher: { select: personSelect }, learner: { select: personSelect } },
  });
  return conversationView(created, side);
}

/** A conversation this person can write in (to attach a file to), or a ChatError. */
export async function openConversationFor(viewer, conversationId, { db = prisma } = {}) {
  const { conversation, side } = await loadConversation(conversationId, viewer, { db });
  if (!canReach(side === "teacher" ? conversation.learner : conversation.teacher)) {
    throw new ChatError(403, "This account is no longer active", "inactive");
  }
  return conversation;
}

/** The session a message is "about" must be one of this pair's bookings. */
async function checkAboutSession(sessionId, conversation, db) {
  if (sessionId == null || sessionId === "") return null;
  const id = Number(sessionId);
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const session = await db.session.findFirst({
    where: { id, teacherId: conversation.teacherId, ...sessionWithLearner(conversation.learnerId) },
    select: { id: true },
  });
  return session ? session.id : null;
}

export async function sendMessage(viewer, conversationId, { body, clientId, sessionId, attachmentIds = [] } = {}, { db = prisma, files = "cookie" } = {}) {
  const { conversation, side } = await loadConversation(conversationId, viewer, { db });
  const recipient = side === "teacher" ? conversation.learner : conversation.teacher;
  if (!canReach(recipient)) throw new ChatError(403, "This account is no longer active", "inactive");

  const text = cleanMessageBody(body);
  const fileIds = [...new Set(attachmentIds)];
  if (!text && !fileIds.length) throw new ChatError(400, "Write a message first", "empty");
  if (fileIds.length > CHAT_FILES_PER_MESSAGE) throw new ChatError(400, `Send up to ${CHAT_FILES_PER_MESSAGE} files at a time`, "too_many_files");
  if (text.length > MESSAGE_MAX_LENGTH) throw new ChatError(400, `Messages can be up to ${MESSAGE_MAX_LENGTH} characters`, "too_long");
  const key = typeof clientId === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(clientId) ? clientId : null;
  const aboutSessionId = await checkAboutSession(sessionId, conversation, db);

  const mine = side;
  const theirs = otherSide(side);
  let message;
  let updated;
  try {
    [message, updated] = await db.$transaction(async (tx) => {
      const created = await tx.chatMessage.create({
        data: { conversationId: conversation.id, senderId: viewer.id, body: text, sessionId: aboutSessionId, clientId: key },
      });
      if (fileIds.length) {
        // Only the sender's own files, uploaded to this conversation and not sent before.
        const { count } = await tx.chatAttachment.updateMany({
          where: { id: { in: fileIds }, conversationId: conversation.id, uploaderId: viewer.id, messageId: null },
          data: { messageId: created.id },
        });
        if (count !== fileIds.length) throw new ChatError(409, "A file is no longer available. Attach it again.", "file_gone");
        created.attachments = await tx.chatAttachment.findMany({ where: { messageId: created.id }, orderBy: { createdAt: "asc" } });
      }
      const next = await tx.chatConversation.update({
        where: { id: conversation.id },
        data: { lastMessageAt: created.createdAt, [`${theirs}Unread`]: { increment: 1 } },
      });
      // Writing doesn't mean the sender has seen what came just before: with a
      // dropped connection they may not have. Their screen says what it showed
      // (markRead), so an unseen message keeps its badge and its email.
      await tx.chatConversation.updateMany({
        where: { id: conversation.id, [`${mine}Unread`]: 0 },
        data: { [`${mine}LastReadId`]: created.id },
      });
      return [created, next];
    });
  } catch (error) {
    // The same message re-sent after a dropped connection.
    if (key && error?.code === "P2002") {
      const again = await db.chatMessage.findFirst({ where: { conversationId: conversation.id, clientId: key }, include: withAttachments });
      if (again) {
        const sessions = await sessionsFor([again], db);
        return { message: serializeMessage(again, viewer.id, sessions, files), duplicate: true };
      }
    }
    throw error;
  }

  const sessions = await sessionsFor([message], db);
  const view = serializeMessage(message, viewer.id, sessions, files);
  const sender = side === "teacher" ? conversation.teacher : conversation.learner;
  void notifyNewMessage({
    conversation: updated,
    message,
    sessions,
    sender,
    recipient,
    recipientSide: theirs,
    db,
  }).catch((err) => logger.warn({ err, conversationId: conversation.id }, "[chat] notify failed"));
  return { message: view, duplicate: false };
}

/**
 * Marks messages read up to `upTo`, the newest one the reader's screen has
 * shown. Anything newer stays unread, so it can't be missed. Without `upTo`
 * (older app versions) everything counts as read.
 */
export async function markRead(viewer, conversationId, { upTo } = {}, { db = prisma } = {}) {
  const { conversation, side } = await loadConversation(conversationId, viewer, { db });
  const result = await db.$transaction(async (tx) => {
    // Hold the conversation while counting: a message sent at this very moment
    // waits, then adds its own +1, instead of being wiped along with the rest.
    await tx.$queryRaw`SELECT "id" FROM "ChatConversation" WHERE "id" = ${conversation.id} FOR UPDATE`;
    const [now, latest] = [
      await tx.chatConversation.findUnique({ where: { id: conversation.id } }),
      await tx.chatMessage.findFirst({ where: { conversationId: conversation.id }, orderBy: { id: "desc" }, select: { id: true } }),
    ];
    const latestId = latest?.id || 0;
    const shown = Number.isSafeInteger(upTo) && upTo >= 0 ? Math.min(upTo, latestId) : latestId;
    const lastReadId = Math.max(shown, lastReadFor(now, side));
    const unread = lastReadId >= latestId
      ? 0
      : await tx.chatMessage.count({
          where: { conversationId: conversation.id, id: { gt: lastReadId }, senderId: conversation[sideKey(otherSide(side))] },
        });
    const changed = unreadFor(now, side) !== unread || lastReadFor(now, side) !== lastReadId;
    if (changed) {
      await tx.chatConversation.update({
        where: { id: conversation.id },
        data: { [`${side}Unread`]: unread, [`${side}LastReadId`]: lastReadId },
      });
    }
    return { lastReadId, unread, changed };
  });
  if (!result.changed) return result;
  const { lastReadId, unread } = result;
  const event = { kind: "read", conversationId: conversation.id, side, lastReadId, unread };
  publishUserEvent(viewer.id, "chat", event);
  const other = side === "teacher" ? conversation.learnerId : conversation.teacherId;
  publishUserEvent(other, "chat", event);
  return result;
}

// ─── telling the other person ───────────────────────────────────────────────

function dashboardPrefix(locale) {
  return locale === "ar" ? "/ar" : "";
}

function appChannel(deviceChannels) {
  const channels = Number(deviceChannels) || 1;
  if (channels >= 4) return "messages";
  if (channels >= 2) return "learning";
  return "reminders";
}

/**
 * Live update to both people's open tabs, then a phone notification (learner
 * app), a browser notification, and an email if it's still unread later.
 */
export async function notifyNewMessage({ conversation, message, sessions = new Map(), sender, recipient, recipientSide, db = prisma }) {
  const senderName = sender?.name || (recipientSide === "learner" ? "Your trainer" : "Your learner");
  publishUserEvent(recipient.id, "chat", {
    kind: "message",
    conversationId: conversation.id,
    message: serializeMessage(message, recipient.id, sessions),
    person: chatPerson(sender),
    unread: unreadFor(conversation, recipientSide),
  });
  publishUserEvent(sender.id, "chat", {
    kind: "message",
    conversationId: conversation.id,
    message: serializeMessage(message, sender.id, sessions),
    person: chatPerson(recipient),
    unread: unreadFor(conversation, otherSide(recipientSide)),
  });

  const [preferences, person] = await Promise.all([
    getNotificationPreferences(recipient.id),
    db.user.findUnique({ where: { id: recipient.id }, select: { id: true, email: true, name: true, role: true, language: true } }),
  ]);
  if (!person) return;
  // Learners' notifications follow their notification language; trainers' their website language.
  const locale = person.role === "learner" ? notificationLanguage(preferences) : normalizeEmailLocale(person.language);
  const preview = messageLine(message, locale);

  const tasks = [];
  if (preferences.appChatNotices !== false) {
    tasks.push((async () => {
      const devices = await db.appPushToken.findMany({ where: { userId: recipient.id }, select: { id: true, token: true, channels: true } });
      // The number on the app's icon, the same as on its Messages tab.
      const badge = devices.length ? await unreadTotal(person, { db }) : 0;
      for (const device of devices) {
        try {
          await sendAppPush(device.token, {
            title: senderName,
            body: preview,
            data: { path: `/messages/${conversation.id}`, type: "chat_message", conversationId: conversation.id },
            ttlSeconds: 3 * 24 * 3600,
            collapseId: `chat-${conversation.id}`,
            badge,
            channelId: appChannel(device.channels),
          });
        } catch (error) {
          if (error?.deviceGone) await db.appPushToken.deleteMany({ where: { id: device.id } }).catch(() => {});
          else logger.warn({ err: error, userId: recipient.id }, "[chat] app push failed");
        }
      }
    })());
  }

  if (pushConfiguration().enabled) {
    tasks.push((async () => {
      const subscriptions = await db.pushSubscription.findMany({ where: { userId: recipient.id } });
      for (const subscription of subscriptions) {
        try {
          await sendDeviceNotification(subscription, {
            title: senderName,
            body: preview,
            url: `${dashboardPrefix(locale)}/dashboard/messages?c=${conversation.id}`,
            userId: recipient.id,
            tag: `speexify-chat-${conversation.id}`,
            locale,
            // Kept for a day, so a computer that was asleep still shows it.
            expiresAt: new Date(Date.now() + BROWSER_PUSH_TTL_S * 1000).toISOString(),
          }, { ttl: BROWSER_PUSH_TTL_S });
        } catch (error) {
          if ([404, 410].includes(error?.statusCode)) {
            await db.pushSubscription.deleteMany({ where: { id: subscription.id } }).catch(() => {});
          } else {
            logger.warn({ err: error, userId: recipient.id }, "[chat] browser push failed");
          }
        }
      }
    })());
  }

  // An email with the first unread message, then at most one every
  // CHAT_EMAIL_REPEAT_MS while newer ones keep waiting. Each is sent only if
  // its message is still unread CHAT_EMAIL_DELAY_MS later.
  if (preferences.emailChatMessages !== false && person.email) {
    tasks.push((async () => {
      if (unreadFor(conversation, recipientSide) > 1) {
        const recent = await db.notificationDelivery.findFirst({
          where: {
            userId: person.id, eventType: CHAT_EMAIL_EVENT, status: { not: "CANCELED" },
            createdAt: { gt: new Date(Date.now() - CHAT_EMAIL_REPEAT_MS) },
            payload: { path: ["conversationId"], equals: conversation.id },
          },
          select: { id: true },
        });
        if (recent) return;
      }
      const content = person.role === "learner"
        ? bilingualLearnerEmail((l) => chatMessageEmail({ name: person.name, senderName, preview, conversationId: conversation.id, locale: l }))
        : chatMessageEmail({ name: person.name, senderName, preview, conversationId: conversation.id, locale });
      await enqueueEmail(person.email, content.subject, content.html, {
        userId: person.id,
        eventType: CHAT_EMAIL_EVENT,
        locale: person.role === "learner" ? "ar" : locale,
        notBefore: new Date(Date.now() + CHAT_EMAIL_DELAY_MS),
        deliveryKey: `chat-unread:${conversation.id}:${recipientSide}:${message.id}`,
        payload: { conversationId: conversation.id, side: recipientSide, messageId: message.id },
      });
    })());
  }

  const results = await Promise.allSettled(tasks);
  for (const result of results) {
    if (result.status === "rejected") logger.warn({ err: result.reason, conversationId: conversation.id }, "[chat] a notification failed");
  }
}

// ─── admins ─────────────────────────────────────────────────────────────────

/** Every conversation, newest first, optionally filtered by a name or email. */
export async function adminListConversations({ q = "", cursor = null, limit = 50 } = {}, { db = prisma } = {}) {
  const take = Math.min(Math.max(Number(limit) || 50, 1), 100);
  const query = String(q || "").trim().slice(0, 120);
  const match = query
    ? {
        OR: [
          { teacher: { name: { contains: query, mode: "insensitive" } } },
          { teacher: { email: { contains: query, mode: "insensitive" } } },
          { learner: { name: { contains: query, mode: "insensitive" } } },
          { learner: { email: { contains: query, mode: "insensitive" } } },
        ],
      }
    : {};
  const cursorId = Number(cursor);
  const rows = await db.chatConversation.findMany({
    where: match,
    orderBy: [{ lastMessageAt: { sort: "desc", nulls: "last" } }, { id: "desc" }],
    take: take + 1,
    ...(Number.isSafeInteger(cursorId) && cursorId > 0 ? { cursor: { id: cursorId }, skip: 1 } : {}),
    include: {
      teacher: { select: { ...personSelect, email: true } },
      learner: { select: { ...personSelect, email: true } },
      messages: { orderBy: { id: "desc" }, take: 1, select: lastMessageSelect },
      _count: { select: { messages: true } },
    },
  });
  const page = rows.slice(0, take);
  return {
    items: page.map((row) => ({
      id: row.id,
      teacher: { ...publicPerson(row.teacher), email: row.teacher?.email || null },
      learner: { ...publicPerson(row.learner), email: row.learner?.email || null },
      messageCount: row._count?.messages || 0,
      lastMessage: row.messages?.[0]
        ? {
            body: messageLine(row.messages[0]),
            senderId: row.messages[0].senderId,
            createdAt: new Date(row.messages[0].createdAt).toISOString(),
          }
        : null,
      lastMessageAt: row.lastMessageAt ? new Date(row.lastMessageAt).toISOString() : null,
    })),
    nextCursor: rows.length > take ? page[page.length - 1].id : null,
  };
}
