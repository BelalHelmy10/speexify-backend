// Trainer–learner messages outside the classroom. See services/chatService.js.
//
//   GET  /api/chat/unread                          badge count (and whether chat is on)
//   GET  /api/chat/conversations                   the Messages list
//   POST /api/chat/conversations                   open one with { personId } or { sessionId }
//   GET  /api/chat/conversations/:id/messages      ?before= (older) | ?after= (newer)
//   POST /api/chat/conversations/:id/messages      { body?, attachmentIds?, clientId?, sessionId? }
//   POST /api/chat/conversations/:id/read          { upTo? } the newest message on screen
//   POST /api/chat/conversations/:id/attachments   one file (multipart "file"), sent later with a message
//   GET  /api/chat/attachments/:id                 the file, for the two people in the conversation and admins
//   DELETE /api/chat/attachments/:id               take back a file that wasn't sent
//   GET  /api/chat/files/:id/:expires/:signature   the same file from a time-limited link (learner app)
//   GET  /api/admin/chat/conversations             admins: every conversation, ?q= to search
//   GET  /api/admin/chat/conversations/:id/messages admins: read-only
//
// An admin "viewing as" someone reads that person's messages but can't send
// or mark them read.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { Router } from "express";
import multer from "multer";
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
  openConversationFor,
  sendMessage,
  unreadTotal,
} from "../services/chatService.js";
import {
  CHAT_FILES_PER_MESSAGE,
  CHAT_FILE_MAX_BYTES,
  chatFilesEnabled,
  cleanLeftoverFiles,
  removeChatFiles,
  saveChatFile,
  sendChatFile,
  serializeAttachment,
  validFileLink,
} from "../services/chatAttachments.js";
import { touchPresence } from "../services/chatPresence.js";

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
    body: z.string().max(MESSAGE_MAX_LENGTH + 500).default(""),
    attachmentIds: z.array(z.string().uuid()).max(CHAT_FILES_PER_MESSAGE).optional(),
    clientId: z.string().max(64).optional(),
    sessionId: z.number().int().positive().nullable().optional(),
  })
  .strict();

const readBody = z.object({ upTo: z.number().int().min(0).optional() });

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

const uploadLimiter = rateLimit({
  windowMs: 60_000,
  limit: 30,
  keyGenerator: (req) => `chat-upload:${req.user.id}`,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "You're sending files very fast. Wait a moment and try again.", code: "rate_limited" },
});
// The server is small and every upload waits on storage, so only a few run at once.
const MAX_CONCURRENT_UPLOADS = 4;
let activeUploads = 0;
const upload = promisify(multer({
  storage: multer.diskStorage({
    destination: (req, _file, callback) => callback(null, req.chatUploadDir),
    filename: (_req, _file, callback) => callback(null, "upload"),
  }),
  // Browsers send file names as UTF-8 (Arabic names); without this they arrive garbled.
  defParamCharset: "utf8",
  limits: { fileSize: CHAT_FILE_MAX_BYTES, files: 1, fields: 4, fieldSize: 1000, parts: 5 },
}).single("file"));

/**
 * What this program can do with files (see serializeMessage): the learner app
 * says so with ?files=1; app versions that don't are from before files existed.
 */
function filesFor(req) {
  if (req.get("X-Speexify-Client") !== "app") return "cookie";
  return req.query.files === "1" ? "signed" : "none";
}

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

// Before sign-in is checked: the link itself is the proof, and it expires.
router.get("/chat/files/:id/:expires/:signature", async (req, res) => {
  const { id, expires, signature } = req.params;
  if (!chatEnabled() || !validFileLink(id, expires, signature)) {
    return res.status(404).json({ error: "This link has expired. Open the conversation again.", code: "link_expired" });
  }
  try {
    const attachment = await prisma.chatAttachment.findFirst({ where: { id, messageId: { not: null } } });
    if (!attachment) return res.status(404).json({ error: "File not found", code: "not_found" });
    return await sendChatFile(req, res, attachment);
  } catch (error) {
    if (res.headersSent) return res.destroy();
    return fail(res, error, "GET /chat/files/:id failed");
  }
});

router.use(["/chat", "/admin/chat"], requireAuth, (req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  // Someone's Speexify is open and on screen. An admin viewing as them isn't them.
  if (!req.session?.asUserId && chatSide(req.user.role)) void touchPresence(req.user.id);
  next();
});

// The badge works even when chat is off, so the website and app can hide the icon.
router.get("/chat/unread", async (req, res) => {
  try {
    const { user } = await chatViewer(req);
    const canChat = chatEnabled() && Boolean(chatSide(user.role));
    return res.json({
      enabled: canChat,
      unreadTotal: canChat ? await unreadTotal(user) : 0,
      files: { enabled: canChat && chatFilesEnabled(), maxBytes: CHAT_FILE_MAX_BYTES, maxPerMessage: CHAT_FILES_PER_MESSAGE },
    });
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
    return res.json(await listMessages(user, req.params.id, { ...parsed.data, files: filesFor(req) }));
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
    const result = await sendMessage(user, req.params.id, parsed.data, { files: filesFor(req) });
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
    const parsed = readBody.safeParse(req.body ?? {});
    if (!parsed.success) return res.status(400).json({ error: "Invalid message", code: "invalid_message" });
    const result = await markRead(user, req.params.id, parsed.data);
    return res.json({ ok: true, lastReadId: result.lastReadId, unread: result.unread });
  } catch (error) {
    return fail(res, error, "POST /chat/conversations/:id/read failed");
  }
});

// ─── files ──────────────────────────────────────────────────────────────────

router.post("/chat/conversations/:id/attachments", uploadLimiter, async (req, res) => {
  let folder;
  let counted = false;
  try {
    const { user, impersonating } = await chatViewer(req);
    if (impersonating) {
      return res.status(403).json({ error: "Switch back to your own account to send messages", code: "impersonating" });
    }
    if (!chatFilesEnabled()) {
      return res.status(503).json({ error: "Files can't be sent right now. You can still write.", code: "files_off" });
    }
    const conversation = await openConversationFor(user, req.params.id);
    if (activeUploads >= MAX_CONCURRENT_UPLOADS) {
      return res.status(429).set("Retry-After", "5").json({ error: "Many files are being sent. Try again in a few seconds.", code: "uploads_busy" });
    }
    activeUploads += 1;
    counted = true;
    folder = await fs.mkdtemp(path.join(os.tmpdir(), "speexify-chat-"));
    req.chatUploadDir = folder;
    await upload(req, res);
    if (!req.file?.size) return res.status(400).json({ error: "Choose a file", code: "no_file" });
    const saved = await saveChatFile({
      conversationId: conversation.id,
      uploaderId: user.id,
      filePath: req.file.path,
      size: req.file.size,
      // The app sends the name apart: its own upload code escapes non-English ones.
      name: req.body?.name || req.file.originalname,
      width: req.body?.width,
      height: req.body?.height,
    });
    if (!saved) {
      return res.status(415).json({
        error: "This type of file can't be sent. Use a picture, a PDF, an audio file, or a Word, PowerPoint or Excel file.",
        code: "file_type",
      });
    }
    void cleanLeftoverFiles(user.id).catch((err) => logger.warn({ err }, "[chat] leftover files not cleaned"));
    return res.status(201).json({ attachment: serializeAttachment(saved, { signed: filesFor(req) === "signed" }) });
  } catch (error) {
    if (error instanceof multer.MulterError) {
      const tooLarge = error.code === "LIMIT_FILE_SIZE";
      return res.status(tooLarge ? 413 : 400).json({
        error: tooLarge ? `Files can be up to ${CHAT_FILE_MAX_BYTES / (1024 * 1024)} MB` : "This file couldn't be read",
        code: tooLarge ? "file_too_large" : "no_file",
      });
    }
    // The scanner said no, or didn't answer.
    if (error?.statusCode === 422) return res.status(422).json({ error: error.message, code: "file_rejected" });
    if (error?.statusCode === 503) return res.status(503).json({ error: error.message, code: "file_scan" });
    if (res.destroyed) return undefined;
    return fail(res, error, "POST /chat/conversations/:id/attachments failed");
  } finally {
    if (counted) activeUploads -= 1;
    if (folder) await fs.rm(folder, { recursive: true, force: true }).catch(() => {});
  }
});

router.get("/chat/attachments/:id", async (req, res) => {
  try {
    const { user, impersonating } = await chatViewer(req);
    const attachment = await prisma.chatAttachment.findUnique({
      where: { id: String(req.params.id) },
      include: { conversation: { select: { teacherId: true, learnerId: true } } },
    });
    const side = chatSide(user.role);
    const inConversation = side && attachment?.conversation[side === "teacher" ? "teacherId" : "learnerId"] === user.id;
    const isAdmin = req.user.role === "admin" && !impersonating;
    // Not sent yet: only the person who attached it sees it.
    const visible = attachment && (inConversation || isAdmin) && (attachment.messageId || attachment.uploaderId === user.id);
    if (!visible) return res.status(404).json({ error: "File not found", code: "not_found" });
    return await sendChatFile(req, res, attachment, { download: req.query.download === "1" });
  } catch (error) {
    if (res.headersSent) return res.destroy();
    return fail(res, error, "GET /chat/attachments/:id failed");
  }
});

router.delete("/chat/attachments/:id", async (req, res) => {
  try {
    const { user, impersonating } = await chatViewer(req);
    if (impersonating) return res.status(403).json({ error: "Switch back to your own account", code: "impersonating" });
    const attachment = await prisma.chatAttachment.findFirst({ where: { id: String(req.params.id), uploaderId: user.id, messageId: null } });
    if (attachment) await removeChatFiles([attachment]);
    return res.json({ ok: true });
  } catch (error) {
    return fail(res, error, "DELETE /chat/attachments/:id failed");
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
