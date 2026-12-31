// Keeps a lesson's recordings and photos where messages keep their files:
// Cloudinary, the private bucket, or this computer in development. They are
// private: only this server can read them, after checking who asks.
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { uploadRoot } from "../../lib/uploadStorage.js";
import { classroomCloudinaryConfigured, sendCloudinaryFile, storeCloudinaryFile } from "../classroomCloudinaryStorage.js";
import { s3Storage } from "../classroomMaterialStorage.js";

const KEY = /^(cloudinary|s3|local):(lesson-(sounds|photos)\/[a-z0-9]{10,40}\/[0-9a-f-]{36}\.(?:mp3|jpg))$/;
const KINDS = {
  sounds: { ext: "mp3", type: "audio/mpeg", label: "Recording", cache: "private, no-cache" },
  photos: { ext: "jpg", type: "image/jpeg", label: "Photo", cache: "private, max-age=86400" }, // a photo never changes under its address
};
const headersOf = (kind) => ({ "Content-Type": kind.type, "Content-Disposition": "inline", "Cache-Control": kind.cache, "X-Content-Type-Options": "nosniff" });
const localPath = (id) => path.join(uploadRoot, ...id.split("/"));

/** `what` is "sounds" (MP3) or "photos" (JPEG). Returns the key to find it again. */
export async function storeFile(lessonId, data, what) {
  const kind = KINDS[what];
  const id = `lesson-${what}/${lessonId}/${randomUUID()}.${kind.ext}`;
  if (classroomCloudinaryConfigured) {
    const folder = await fs.mkdtemp(path.join(os.tmpdir(), "lesson-file-"));
    const file = path.join(folder, `file.${kind.ext}`);
    try {
      await fs.writeFile(file, data);
      await storeCloudinaryFile(id, file, data.length, { label: kind.label.toLowerCase(), scan: false });
    } finally {
      await fs.rm(folder, { recursive: true, force: true });
    }
    return `cloudinary:${id}`;
  }
  const remote = await s3Storage();
  if (remote) {
    await remote.s3.send(new remote.sdk.PutObjectCommand({ Bucket: remote.bucket, Key: id, Body: data, ContentLength: data.length, ContentType: kind.type, CacheControl: "private, no-store" }), { abortSignal: AbortSignal.timeout(60_000) });
    return `s3:${id}`;
  }
  await fs.mkdir(path.dirname(localPath(id)), { recursive: true, mode: 0o700 });
  await fs.writeFile(localPath(id), data, { mode: 0o600 });
  return `local:${id}`;
}

/** Sends a file to someone who was already checked. */
export async function sendFile(req, res, key) {
  const [, where, id, what] = KEY.exec(String(key || "")) || [];
  if (!id) return res.status(404).json({ error: "File not found" });
  const kind = KINDS[what];
  const HEADERS = headersOf(kind);
  if (where === "cloudinary") return sendCloudinaryFile(req, res, id, HEADERS, { label: kind.label });
  if (where === "local") {
    return res.set(HEADERS).sendFile(localPath(id), { cacheControl: false }, (error) => { if (error && !res.headersSent) res.status(404).json({ error: "File not found" }); });
  }
  const remote = await s3Storage();
  if (!remote) return res.status(503).json({ error: "File storage is unavailable" });
  const { range } = req.headers;
  if (range && !/^bytes=\d*-\d*$/.test(range)) return res.status(416).end();
  const object = await remote.s3.send(new remote.sdk.GetObjectCommand({ Bucket: remote.bucket, Key: id, ...(range ? { Range: range } : {}) }), { abortSignal: AbortSignal.timeout(60_000) });
  res.set({ ...HEADERS, "Accept-Ranges": "bytes" });
  if (object.ContentLength != null) res.set("Content-Length", String(object.ContentLength));
  if (object.ContentRange) res.status(206).set("Content-Range", object.ContentRange);
  return pipeline(object.Body, res).catch(() => res.destroy());
}
