// Files in trainer–learner messages: pictures, PDFs, audio and Office documents.
//
// - A file is uploaded to its conversation first, then sent with a message.
//   One that never gets sent is deleted after a day.
// - Files are private. They live where classroom PDFs do (Cloudinary, or the
//   private bucket, or this computer in development) and are only streamed
//   through this server, after checking the reader is in the conversation.
// - What a file is comes from its first bytes, never from its name alone.

import crypto from "node:crypto";
import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { prisma } from "../lib/prisma.js";
import { logger } from "../lib/logger.js";
import { uploadRoot } from "../lib/uploadStorage.js";
import { scanUploadFile } from "../lib/uploadSecurity.js";
import { CLASSROOM_CLOUDINARY_MALWARE_SCAN, CLASSROOM_UPLOADS_ENABLED } from "../config/env.js";
import {
  classroomCloudinaryConfigured,
  deleteCloudinaryFile,
  sendCloudinaryFile,
  storeCloudinaryFile,
} from "./classroomCloudinaryStorage.js";
import { matchesEtag, s3Storage } from "./classroomMaterialStorage.js";

export const CHAT_FILE_MAX_BYTES = 10 * 1024 * 1024;
export const CHAT_FILES_PER_MESSAGE = 10;
const LEFTOVER_MS = 24 * 60 * 60_000;
const localRoot = path.join(uploadRoot, "chat-files");

export function chatFilesEnabled() {
  return CLASSROOM_UPLOADS_ENABLED;
}

// ─── what kind of file is it ────────────────────────────────────────────────

const OFFICE = {
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

/**
 * Reads a file's first bytes. Returns { kind, mime, ext }, or null when it
 * isn't one of the types people may send (SVG and HTML never are: they can run
 * scripts).
 */
export function detectChatFile(head, name = "") {
  const ascii = (from, to) => head.toString("latin1", from, to);
  const nameExt = path.extname(String(name)).toLowerCase();
  if (head.length < 12) return null;
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return { kind: "image", mime: "image/jpeg", ext: ".jpg" };
  if (ascii(0, 8) === "\x89PNG\r\n\x1a\n") return { kind: "image", mime: "image/png", ext: ".png" };
  if (/^GIF8[79]a/.test(ascii(0, 6))) return { kind: "image", mime: "image/gif", ext: ".gif" };
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return { kind: "image", mime: "image/webp", ext: ".webp" };
  if (ascii(0, 5) === "%PDF-") return { kind: "pdf", mime: "application/pdf", ext: ".pdf" };
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WAVE") return { kind: "audio", mime: "audio/wav", ext: ".wav" };
  if (ascii(0, 4) === "OggS") return { kind: "audio", mime: "audio/ogg", ext: ".ogg" };
  if (ascii(0, 3) === "ID3") return { kind: "audio", mime: "audio/mpeg", ext: ".mp3" };
  if (head[0] === 0xff && (head[1] & 0xf6) === 0xf0 && nameExt === ".aac") return { kind: "audio", mime: "audio/aac", ext: ".aac" };
  if (head[0] === 0xff && (head[1] & 0xe0) === 0xe0 && nameExt === ".mp3") return { kind: "audio", mime: "audio/mpeg", ext: ".mp3" };
  // MP4 and WebM can hold video too: only taken as audio under an audio name.
  if (ascii(4, 8) === "ftyp" && (nameExt === ".m4a" || /^M4[AB] /.test(ascii(8, 12)))) return { kind: "audio", mime: "audio/mp4", ext: ".m4a" };
  if (head.readUInt32BE(0) === 0x1a45dfa3 && [".webm", ".weba"].includes(nameExt)) return { kind: "audio", mime: "audio/webm", ext: ".webm" };
  if (ascii(0, 4) === "PK\x03\x04" && OFFICE[nameExt]) return { kind: "document", mime: OFFICE[nameExt], ext: nameExt };
  return null;
}

/** The name people see: no folders, no control or text-direction characters. */
export function cleanFileName(value, ext) {
  const base = path.basename(String(value || "").replace(/\\/g, "/"))
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "")
    .trim();
  const stem = (base.replace(/\.[^.]*$/, "") || "file").slice(0, 120);
  const given = path.extname(base).toLowerCase();
  // ".jpeg" stays; a name that disagrees with the contents gets the true ending.
  return `${stem}${ext === ".jpg" && given === ".jpeg" ? given : ext}`;
}

// ─── storage ────────────────────────────────────────────────────────────────

const KEY = /^(cloudinary|s3|local):(chat-files\/conversation-[1-9]\d*\/[0-9a-f-]{36}\.[a-z0-9]{2,5})$/;

function parseKey(storageKey) {
  const match = KEY.exec(String(storageKey || ""));
  if (!match) throw new Error("Invalid chat file storage key");
  return { where: match[1], id: match[2], localPath: path.join(localRoot, ...match[2].split("/").slice(1)) };
}

async function storeFile({ conversationId, id, type, filePath, size }) {
  const objectId = `chat-files/conversation-${conversationId}/${id}${type.ext}`;
  // Documents can carry malware, so they are scanned the way classroom PDFs
  // are. Pictures and audio only ever play in the browser, from checked bytes.
  const scan = type.kind === "pdf" || type.kind === "document";
  const label = type.kind === "pdf" ? "PDF" : "file";
  if (scan && !(classroomCloudinaryConfigured && CLASSROOM_CLOUDINARY_MALWARE_SCAN)) await scanUploadFile(filePath);
  if (classroomCloudinaryConfigured) {
    await storeCloudinaryFile(objectId, filePath, size, { label, scan: scan && CLASSROOM_CLOUDINARY_MALWARE_SCAN });
    return `cloudinary:${objectId}`;
  }
  const remote = await s3Storage();
  if (remote) {
    const body = createReadStream(filePath);
    try {
      await remote.s3.send(new remote.sdk.PutObjectCommand({
        Bucket: remote.bucket, Key: objectId, Body: body, ContentLength: size,
        ContentType: type.mime, CacheControl: "private, no-store",
      }), { abortSignal: AbortSignal.timeout(60_000) });
    } finally { body.destroy(); }
    return `s3:${objectId}`;
  }
  const { localPath } = parseKey(`local:${objectId}`);
  await fs.mkdir(path.dirname(localPath), { recursive: true, mode: 0o700 });
  await fs.copyFile(filePath, localPath);
  await fs.chmod(localPath, 0o600);
  return `local:${objectId}`;
}

export async function deleteStoredFile(storageKey) {
  const { where, id, localPath } = parseKey(storageKey);
  if (where === "cloudinary") return deleteCloudinaryFile(id);
  if (where === "local") return fs.rm(localPath, { force: true });
  const remote = await s3Storage();
  if (!remote) throw new Error("The private bucket is not configured");
  await remote.s3.send(new remote.sdk.DeleteObjectCommand({ Bucket: remote.bucket, Key: id }), { abortSignal: AbortSignal.timeout(30_000) });
}

// A stored file never changes, so browsers may keep it; they still ask first,
// which repeats the membership check.
function fileHeaders(attachment, download) {
  const inline = attachment.kind !== "document" && !download;
  const plain = attachment.name.replace(/[^\x20-\x7e]|["\\%]/g, "_");
  return {
    "Content-Type": attachment.mime,
    "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${plain}"; filename*=UTF-8''${encodeURIComponent(attachment.name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`,
    "Cache-Control": "private, no-cache",
    "X-Content-Type-Options": "nosniff",
    ETag: `"c-${attachment.id}"`,
  };
}

export async function sendChatFile(req, res, attachment, { download = false } = {}) {
  const headers = fileHeaders(attachment, download);
  if (matchesEtag(req, headers.ETag)) return res.status(304).set({ ETag: headers.ETag, "Cache-Control": headers["Cache-Control"] }).end();
  const { where, id, localPath } = parseKey(attachment.storageKey);
  if (where === "cloudinary") return sendCloudinaryFile(req, res, id, headers);
  if (where === "local") {
    res.set(headers);
    return res.sendFile(localPath, { etag: false, lastModified: false, cacheControl: false }, (error) => {
      if (error && !res.headersSent) res.status(error.statusCode || 404).json({ error: "File not found" });
    });
  }
  const remote = await s3Storage();
  if (!remote) return res.status(503).json({ error: "File storage is unavailable" });
  const range = req.headers.range;
  if (range && !/^bytes=\d*-\d*$/.test(range)) return res.status(416).end();
  const controller = new AbortController();
  const abort = () => { if (!res.writableFinished) controller.abort(); };
  res.on("close", abort);
  try {
    const object = await remote.s3.send(new remote.sdk.GetObjectCommand({
      Bucket: remote.bucket, Key: id, ...(range ? { Range: range } : {}),
    }), { abortSignal: controller.signal });
    res.set({ ...headers, "Accept-Ranges": "bytes" });
    if (object.ContentLength != null) res.set("Content-Length", String(object.ContentLength));
    if (object.ContentRange) res.status(206).set("Content-Range", object.ContentRange);
    await pipeline(object.Body, res);
  } catch (error) {
    if (controller.signal.aborted || res.destroyed) return;
    if (res.headersSent) { res.destroy(); return; }
    const status = error.$metadata?.httpStatusCode;
    if (status === 416) return res.status(416).end();
    if (status === 404) return res.status(404).json({ error: "File not found" });
    throw error;
  } finally { res.off("close", abort); }
}

// ─── uploading ──────────────────────────────────────────────────────────────

const side = (value) => {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 && n <= 20_000 ? n : null;
};

/** Checks, stores and records one uploaded file. Returns the row, or null when the type isn't allowed. */
export async function saveChatFile({ conversationId, uploaderId, filePath, size, name, width, height }, { db = prisma } = {}) {
  const handle = await fs.open(filePath, "r");
  const head = Buffer.alloc(Math.min(size, 64));
  try { await handle.read(head, 0, head.length, 0); } finally { await handle.close(); }
  const type = detectChatFile(head, name);
  if (!type) return null;
  const id = crypto.randomUUID();
  const storageKey = await storeFile({ conversationId, id, type, filePath, size });
  try {
    return await db.chatAttachment.create({
      data: {
        id, conversationId, uploaderId, kind: type.kind, name: cleanFileName(name, type.ext), mime: type.mime, size, storageKey,
        ...(type.kind === "image" ? { width: side(width), height: side(height) } : {}),
      },
    });
  } catch (error) {
    await deleteStoredFile(storageKey).catch((err) => logger.error({ err }, "[chat] file rollback failed"));
    throw error;
  }
}

/** Deletes rows and their stored files. A file that won't delete is logged, not kept in the chat. */
export async function removeChatFiles(attachments, { db = prisma } = {}) {
  if (!attachments.length) return 0;
  const { count } = await db.chatAttachment.deleteMany({ where: { id: { in: attachments.map((a) => a.id) } } });
  for (const attachment of attachments) {
    await deleteStoredFile(attachment.storageKey).catch((err) =>
      logger.error({ err, attachmentId: attachment.id }, "[chat] stored file was not deleted"));
  }
  return count;
}

/** This person's files that were uploaded over a day ago and never sent. */
export async function cleanLeftoverFiles(uploaderId, { db = prisma, now = Date.now() } = {}) {
  const leftovers = await db.chatAttachment.findMany({
    where: { uploaderId, messageId: null, createdAt: { lt: new Date(now - LEFTOVER_MS) } },
    select: { id: true, storageKey: true },
    take: 20,
  });
  return removeChatFiles(leftovers, { db });
}

// ─── showing them ───────────────────────────────────────────────────────────

// The learner app opens pictures, audio and PDFs in players that don't have
// its sign-in cookie, so it gets links that work on their own for a while.
// The expiry is rounded, so a link stays the same (and cached) for hours.
const LINK_STEP_S = 6 * 3600;

function linkSignature(id, expires) {
  const secret = String(process.env.SESSION_SECRET || "");
  if (!secret) return null;
  return crypto.createHmac("sha256", secret).update(`chat-file:${id}:${expires}`).digest("base64url");
}

export function signedFilePath(id, now = Date.now()) {
  const expires = (Math.floor(now / 1000 / LINK_STEP_S) + 2) * LINK_STEP_S;
  const signature = linkSignature(id, expires);
  return signature ? `/chat/files/${id}/${expires}/${signature}` : null;
}

export function validFileLink(id, expires, signature, now = Date.now()) {
  if (!/^\d{10}$/.test(String(expires)) || Number(expires) * 1000 < now) return false;
  const expected = Buffer.from(linkSignature(id, Number(expires)) || "");
  const given = Buffer.from(String(signature || ""));
  return expected.length > 0 && given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

export function serializeAttachment(attachment, { signed = false } = {}) {
  return {
    id: attachment.id,
    kind: attachment.kind,
    name: attachment.name,
    mime: attachment.mime,
    size: attachment.size,
    width: attachment.width ?? null,
    height: attachment.height ?? null,
    // Under /api, like every other address the website and app call.
    path: (signed && signedFilePath(attachment.id)) || `/chat/attachments/${attachment.id}`,
  };
}

/** One line for a list, a notification or an email: "📷 Photo", "📎 homework.pdf". */
export function attachmentLine(attachments, locale = "en") {
  const first = attachments?.[0];
  if (!first) return "";
  const more = attachments.length > 1 ? ` +${attachments.length - 1}` : "";
  if (first.kind === "image") return `📷 ${locale === "ar" ? "صورة" : "Photo"}${more}`;
  return `${first.kind === "audio" ? "🎧" : "📎"} ${first.name}${more}`;
}
