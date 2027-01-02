// Learner profiles (/admin/learners). Admins only, and the learner never sees
// what is written here. See src/services/learnerProfile.js.
import { Router } from "express";
import { z } from "zod";
import { prisma } from "../../lib/prisma.js";
import { requireAuth, requireAdmin } from "../../middleware/auth-helpers.js";
import { validateRequest } from "../../middleware/validateRequest.js";
import { logger } from "../../lib/logger.js";
import { audit } from "./shared.js";
import {
  ABOUT_FIELDS,
  LearnerProfileError,
  NOTE_KINDS,
  addNote,
  deleteNote,
  editNote,
  listLearners,
  loadLearnerProfile,
  saveAbout,
} from "../../services/learnerProfile.js";

const router = Router();

const Id = z.coerce.number().int().positive();
const LearnerParams = z.object({ id: Id });
const NoteParams = z.object({ id: Id, noteId: Id });
const Birthday = z
  .string()
  .regex(/^(19|20)\d{2}-\d{2}-\d{2}$/)
  .refine((v) => {
    const date = new Date(`${v}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(v) && date < new Date();
  }, "Not a real birthday")
  .nullable();
const AboutBody = z
  .object({
    ...Object.fromEntries(ABOUT_FIELDS.map((key) => [key, z.string().trim().max(1000)])),
    birthday: Birthday,
    tags: z.array(z.string().trim().min(1).max(30)).max(12),
  })
  .partial()
  .strict()
  .refine((body) => Object.keys(body).length > 0, "Nothing to change");
const NoteBody = z
  .object({ kind: z.enum(NOTE_KINDS).default("note"), body: z.string().trim().min(1).max(5000), pinned: z.boolean().default(false) })
  .strict();
const NoteEdit = z
  .object({ kind: z.enum(NOTE_KINDS), body: z.string().trim().min(1).max(5000), pinned: z.boolean() })
  .partial()
  .strict()
  .refine((body) => Object.keys(body).length > 0, "Nothing to change");

const handle = (what, run) => async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  try {
    res.json(await run(req, res));
  } catch (err) {
    if (err instanceof LearnerProfileError) return res.status(err.status).json({ code: err.code, error: err.message });
    logger.error({ err, adminId: req.user?.id }, `${what} failed`);
    return res.status(500).json({ error: "Something went wrong. Please try again." });
  }
};

router.get("/admin/learner-profiles", requireAuth, requireAdmin, handle("learner list", async () => ({ items: await listLearners(prisma) })));

router.get("/admin/learner-profiles/:id", requireAuth, requireAdmin, validateRequest({ params: LearnerParams }),
  handle("learner profile", (req) => loadLearnerProfile(prisma, req.params.id)));

// The log keeps who changed what, never the words themselves.
router.patch("/admin/learner-profiles/:id", requireAuth, requireAdmin, validateRequest({ params: LearnerParams, body: AboutBody }),
  handle("learner profile save", async (req) => {
    const about = await saveAbout(prisma, req.params.id, req.body);
    await audit(req.user.id, "learner_profile_update", "User", req.params.id, { fields: Object.keys(req.body) });
    return { about };
  }));

router.post("/admin/learner-profiles/:id/notes", requireAuth, requireAdmin, validateRequest({ params: LearnerParams, body: NoteBody }),
  handle("learner note add", async (req, res) => {
    const note = await addNote(prisma, req.params.id, req.body, req.user.id);
    res.status(201);
    return { note };
  }));

router.patch("/admin/learner-profiles/:id/notes/:noteId", requireAuth, requireAdmin, validateRequest({ params: NoteParams, body: NoteEdit }),
  handle("learner note edit", async (req) => ({ note: await editNote(prisma, req.params.id, req.params.noteId, req.body) })));

router.delete("/admin/learner-profiles/:id/notes/:noteId", requireAuth, requireAdmin, validateRequest({ params: NoteParams }),
  handle("learner note delete", async (req) => {
    await deleteNote(prisma, req.params.id, req.params.noteId);
    await audit(req.user.id, "learner_note_delete", "User", req.params.id, { noteId: req.params.noteId });
    return { ok: true };
  }));

export default router;
