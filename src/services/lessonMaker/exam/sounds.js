// Keeps the recordings of Listening parts where messages keep their files:
// Cloudinary, the private bucket, or this computer in development. They are
// private: only this server can read them, after checking who asks.
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { uploadRoot } from "../../../lib/uploadStorage.js";
import { classroomCloudinaryConfigured, sendCloudinaryFile, storeCloudinaryFile } from "../../classroomCloudinaryStorage.js";
import { s3Storage } from "../../classroomMaterialStorage.js";

const KEY = /^(cloudinary|s3|local):(lesson-sounds\/[a-z0-9]{10,40}\/[0-9a-f-]{36}\.mp3)$/;
const HEADERS = { "Content-Type": "audio/mpeg", "Content-Disposition": "inline", "Cache-Control": "private, no-cache", "X-Content-Type-Options": "nosniff" };
const localPath = (id) => path.join(uploadRoot, ...id.split("/"));

export async function storeSound(lessonId, mp3) {
  const id = `lesson-sounds/${lessonId}/${randomUUID()}.mp3`;
  if (classroomCloudinaryConfigured) {
    const folder = await fs.mkdtemp(path.join(os.tmpdir(), "lesson-sound-"));
    const file = path.join(folder, "sound.mp3");
    try {
      await fs.writeFile(file, mp3);
      await storeCloudinaryFile(id, file, mp3.length, { label: "recording", scan: false });
    } finally {
      await fs.rm(folder, { recursive: true, force: true });
    }
    return `cloudinary:${id}`;
  }
  const remote = await s3Storage();
  if (remote) {
    await remote.s3.send(new remote.sdk.PutObjectCommand({ Bucket: remote.bucket, Key: id, Body: mp3, ContentLength: mp3.length, ContentType: "audio/mpeg", CacheControl: "private, no-store" }), { abortSignal: AbortSignal.timeout(60_000) });
    return `s3:${id}`;
  }
  await fs.mkdir(path.dirname(localPath(id)), { recursive: true, mode: 0o700 });
  await fs.writeFile(localPath(id), mp3, { mode: 0o600 });
  return `local:${id}`;
}

/** Plays a recording to someone who was already checked. */
export async function sendSound(req, res, key) {
  const [, where, id] = KEY.exec(String(key || "")) || [];
  if (!id) return res.status(404).json({ error: "Recording not found" });
  if (where === "cloudinary") return sendCloudinaryFile(req, res, id, HEADERS, { label: "Recording" });
  if (where === "local") {
    return res.set(HEADERS).sendFile(localPath(id), { cacheControl: false }, (error) => { if (error && !res.headersSent) res.status(404).json({ error: "Recording not found" }); });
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
