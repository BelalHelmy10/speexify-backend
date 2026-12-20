// Trainer–learner messages outside the classroom. See services/chatService.js.
//
//   GET  /api/chat/unread                          badge count (and whether chat is on)
//   GET  /api/chat/conversations                   the Messages list
//   POST /api/chat/conversations                   open one with { personId } or { sessionId }
//   GET  /api/chat/conversations/:id/messages      ?before= (older) | ?after= (newer)
//   POST /api/chat/conversations/:id/messages      { body, clientId?, sessionId? }
//   POST /api/chat/conversations/:id/read
//   GET  /api/admin/chat/conversations             admins: every conversation, ?q= to search
//   GET  /api/admin/chat/conversations/:id/messages admins: read-only
//
// An admin "viewing as" someone reads that person's messages but can't send
// or mark them read.
import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { logger } from "../lib/logger.js";
import { requireAuth, requireAdmin } from "../middleware/auth-helpers.js";
import {
  ChatError,
  MESSAGE_MAX_LENGTH,
  adminListConversations,
  chatEnabled,
  chatSide,
  listConversations,
  listMessages,
  markRead,
  openConversation,
  sendMessage,
  unreadTotal,
} from "../services/chatService.js";

const router = Router();

const openBody = z
  .object({
    personId: z.number().int().positive().optional(),
    sessionId: z.number().int().positive().optional(),
  })
  .strict()
  .refine((body) => body.personId || body.sessionId, { message: "personId or sessionId is required" });

const sendBody = z
  .object({
    // A little room over the limit: the service trims before it counts.
    body: z.string().min(1).max(MESSAGE_MAX_LENGTH + 500),
    clientId: z.string().max(64).optional(),
    sessionId: z.number().int().positive().nullable().optional(),
  })
  .strict();

const pageQuery = z.object({
  before: z.coerce.number().int().positive().optional(),
  after: z.coerce.number().int().min(0).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

const sendLimiter = rateLimit({
  windowMs: 60_000,
  limit: 30,
  keyGenerator: (req) => `chat-send:${req.user.id}`,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "You're sending messages very fast. Wait a moment and try again.", code: "rate_limited" },
});

/** The person whose messages these are: the admin's "view as" user, if any. */
async function chatViewer(req) {
  const asUserId = req.session?.asUserId;
  if (!asUserId) return { user: req.user, impersonating: false };
  const user = await prisma.user.findUnique({
    where: { id: asUserId },
    select: { id: true, name: true, role: true, avatarUrl: true },
  });
  return { user: user || req.user, impersonating: Boolean(user) };
}

function fail(res, error, label) {
  if (error instanceof ChatError) return res.status(error.status).json({ error: error.message, code: error.code });
  logger.error({ err: error }, label);
  return res.status(500).json({ error: "Something went wrong with messages. Please try again." });
}

router.use(["/chat", "/admin/chat"], requireAuth, (_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
});

// The badge works even when chat is off, so the website and app can hide the icon.
router.get("/chat/unread", async (req, res) => {
  try {
    const { user } = await chatViewer(req);
    const canChat = chatEnabled() && Boolean(chatSide(user.role));
    return res.json({ enabled: canChat, unreadTotal: canChat ? await unreadTotal(user) : 0 });
  } catch (error) {
    return fail(res, error, "GET /chat/unread failed");
  }
});

router.use(["/chat", "/admin/chat"], (_req, res, next) => {
  if (!chatEnabled()) return res.status(404).json({ error: "Messages are not available", code: "chat_disabled" });
  next();
});

router.get("/chat/conversations", async (req, res) => {
  try {
    const { user } = await chatViewer(req);
    return res.json(await listConversations(user));
  } catch (error) {
    return fail(res, error, "GET /chat/conversations failed");
  }
});

router.post("/chat/conversations", async (req, res) => {
  const parsed = openBody.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Choose who to message", code: "invalid_person" });
  try {
    const { user, impersonating } = await chatViewer(req);
    if (impersonating) {
      return res.status(403).json({ error: "Switch back to your own account to send messages", code: "impersonating" });
    }
    return res.json({ conversation: await openConversation(user, parsed.data) });
  } catch (error) {
    return fail(res, error, "POST /chat/conversations failed");
  }
});

router.get("/chat/conversations/:id/messages", async (req, res) => {
  const parsed = pageQuery.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: "Invalid page", code: "invalid_page" });
  try {
    const { user } = await chatViewer(req);
    return res.json(await listMessages(user, req.params.id, parsed.data));
  } catch (error) {
    return fail(res, error, "GET /chat/conversations/:id/messages failed");
  }
});

router.post("/chat/conversations/:id/messages", sendLimiter, async (req, res) => {
  const parsed = sendBody.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: `Messages can be up to ${MESSAGE_MAX_LENGTH} characters`, code: "invalid_message" });
  }
  try {
    const { user, impersonating } = await chatViewer(req);
    if (impersonating) {
      return res.status(403).json({ error: "Switch back to your own account to send messages", code: "impersonating" });
    }
    const result = await sendMessage(user, req.params.id, parsed.data);
    return res.status(result.duplicate ? 200 : 201).json({ message: result.message });
  } catch (error) {
    return fail(res, error, "POST /chat/conversations/:id/messages failed");
  }
});

router.post("/chat/conversations/:id/read", async (req, res) => {
  try {
    const { user, impersonating } = await chatViewer(req);
    // Looking through someone's messages as an admin leaves them unread.
    if (impersonating) return res.json({ ok: true, skipped: true });
    const result = await markRead(user, req.params.id);
    return res.json({ ok: true, lastReadId: result.lastReadId });
  } catch (error) {
    return fail(res, error, "POST /chat/conversations/:id/read failed");
  }
});

// ─── admins: read-only ──────────────────────────────────────────────────────

const adminListQuery = z.object({
  q: z.string().trim().max(120).optional().default(""),
  cursor: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

router.get("/admin/chat/conversations", requireAdmin, async (req, res) => {
  const parsed = adminListQuery.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: "Invalid search" });
  try {
    return res.json(await adminListConversations(parsed.data));
  } catch (error) {
    return fail(res, error, "GET /admin/chat/conversations failed");
  }
});

router.get("/admin/chat/conversations/:id/messages", requireAdmin, async (req, res) => {
  const parsed = pageQuery.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: "Invalid page" });
  try {
    const result = await listMessages(req.user, req.params.id, { ...parsed.data, admin: true });
    // Who read which conversation, for the record (first page only).
    if (!parsed.data.before && parsed.data.after === undefined) {
      await prisma.audit
        .create({ data: { actorId: req.user.id, action: "chat_conversation_viewed", entity: "ChatConversation", entityId: result.conversation.id } })
        .catch((err) => logger.warn({ err }, "chat view audit failed"));
    }
    return res.json(result);
  } catch (error) {
    return fail(res, error, "GET /admin/chat/conversations/:id/messages failed");
  }
});

export default router;
