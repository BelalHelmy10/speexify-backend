// Lesson maker, for teachers and admins. See src/services/lessonMaker.
import { Router } from "express";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { requireAuth, requireAdmin } from "../middleware/auth-helpers.js";
import { validateRequest } from "../middleware/validateRequest.js";
import { logger } from "../lib/logger.js";
import { lessonMaker } from "../services/lessonMaker/shared.js";
import { sendFile } from "../services/lessonMaker/files.js";
import { LEVEL_NAMES } from "../services/lessonMaker/levels.js";
import { LessonMakerError, MODELS } from "../services/lessonMaker/models.js";

const Id = z.object({ id: z.string().regex(/^[a-z0-9]{10,40}$/) });
const Key = z.string().regex(/^[a-f0-9]{10}$/);
const CreateBody = z.object({
  request: z.string().trim().min(8, "Write a few words about the lesson first").max(12000),
  level: z.enum(LEVEL_NAMES).nullable().default(null),
  // Kept here only, to look up what they already had. The AI never gets who it is.
  learnerId: z.number().int().positive().nullable().default(null),
  minutes: z.union([z.literal(30), z.literal(45), z.literal(60)]).nullable().default(null),
  model: z.enum(Object.keys(MODELS)).optional(),
}).strict();
const ChangeBody = z.object({ at: z.number().int().min(0).max(40), ask: z.string().trim().min(2).max(4000) }).strict();
const SettleBody = z.object({ item: Key, use: z.boolean() }).strict();
const PhotoBody = z.object({ key: Key, query: z.string().min(1).max(70), act: z.enum(["next", "remove"]) }).strict();
const RepairBody = z.object({ slides: z.array(z.object({ key: Key, problems: z.array(z.string().max(240)).min(1).max(12) }).strict()).min(1).max(20) }).strict();

/**
 * Who is asking. An admin viewing the site as a teacher is that teacher here,
 * so they see exactly what the teacher sees.
 */
async function lessonPerson(req, res, next) {
  let { id, role } = req.user;
  if (Number(req.viewUserId) !== id) {
    const viewed = role === "admin" ? await prisma.user.findUnique({ where: { id: Number(req.viewUserId) }, select: { id: true, role: true } }) : null;
    if (!viewed) return res.status(403).json({ error: "Teachers only" });
    ({ id, role } = viewed);
  }
  if (role !== "teacher" && role !== "admin") return res.status(403).json({ error: "Teachers only" });
  req.lessonPerson = { id, admin: role === "admin" };
  return next();
}

/** Teachers use /lesson-maker. /admin/lesson-maker is the same, for admins only. */
export function lessonMakerRouter(maker) {
  const router = Router();
  const handle = (what, work) => async (req, res) => {
    res.set("Cache-Control", "private, no-store");
    try {
      return await work(req, res);
    } catch (err) {
      if (err instanceof LessonMakerError) return res.status(err.status).json({ error: err.message, code: err.code });
      logger.error({ err, userId: req.user?.id }, `lessonMaker.${what} error`);
      return res.status(500).json({ error: "Something went wrong with the lesson maker" });
    }
  };
  const base = ["/lesson-maker", "/admin/lesson-maker"];
  const at = (path) => base.map((b) => `${b}${path}`);
  const one = (body) => validateRequest(body ? { params: Id, body } : { params: Id });
  const send = (work, status = 200) => async (req, res) => res.status(status).json({ lesson: await work(req, req.lessonPerson) });

  router.use("/admin/lesson-maker", requireAuth, requireAdmin);
  router.use("/lesson-maker", requireAuth);
  router.use(base, lessonPerson);
  router.get(base, handle("list", async (req, res) => res.json(await maker.overview(req.lessonPerson))));
  router.post(base, validateRequest({ body: CreateBody }), handle("create", send((req, who) => maker.create(req.body, who), 202)));
  router.get(at("/library"), handle("library", async (req, res) => res.json({ lessons: await maker.library(req.lessonPerson) })));
  router.get(at("/learners"), handle("learners", async (req, res) => res.json({ learners: await maker.learners(req.lessonPerson) })));
  router.get(at("/:id"), one(), handle("get", send((req, who) => maker.get(req.params.id, who))));
  router.post(at("/:id/finish"), one(), handle("finish", send((req, who) => maker.finish(req.params.id, who), 202)));
  router.post(at("/:id/change"), one(ChangeBody), handle("change", send((req, who) => maker.change(req.params.id, req.body, who), 202)));
  router.get(at("/:id/exam"), one(), handle("exam", async (req, res) => res.json({ exam: await maker.exam(req.params.id, req.lessonPerson) })));
  router.post(at("/:id/exam"), one(z.object({ again: z.boolean().optional() }).strict()), handle("makeExam", async (req, res) => res.status(202).json({ exam: await maker.makeExam(req.params.id, req.body, req.lessonPerson) })));
  router.get(at("/:id/exam/sound/:n"), validateRequest({ params: Id.extend({ n: z.coerce.number().int().min(1).max(4) }) }), handle("examSound", async (req, res) => sendFile(req, res, await maker.examSound(req.params.id, Number(req.params.n), req.lessonPerson))));
  router.post(at("/:id/check"), one(), handle("check", send((req, who) => maker.check(req.params.id, who), 202)));
  router.post(at("/:id/settle"), one(SettleBody), handle("settle", send((req, who) => maker.settle(req.params.id, req.body, who))));
  router.post(at("/:id/homework/settle"), one(SettleBody), handle("settleHomework", async (req, res) => res.json({ homework: await maker.settleHomework(req.params.id, req.body, req.lessonPerson) })));
  router.get(at("/:id/repeats"), one(), handle("repeats", async (req, res) => res.json({ repeats: await maker.repeats(req.params.id, req.lessonPerson) })));
  router.get(at("/:id/photo/:photo"), validateRequest({ params: Id.extend({ photo: z.coerce.number().int().positive() }) }), handle("photoFile", async (req, res) => sendFile(req, res, await maker.photoFile(req.params.id, Number(req.params.photo), req.lessonPerson))));
  router.post(at("/:id/photo"), one(PhotoBody), handle("photo", send((req, who) => maker.photo(req.params.id, req.body, who))));
  router.post(at("/:id/repair"), one(RepairBody), handle("repair", send((req, who) => maker.repair(req.params.id, req.body, who), 202)));
  router.post(at("/:id/remove-slide"), one(z.object({ key: Key }).strict()), handle("removeSlide", send((req, who) => maker.removeSlide(req.params.id, req.body.key, who))));
  router.post(at("/:id/undo"), one(), handle("undo", send((req, who) => maker.undo(req.params.id, who))));
  router.post(at("/:id/stop"), one(), handle("stop", send((req, who) => maker.stop(req.params.id, who))));
  router.post(at("/:id/save"), one(z.object({ forAll: z.boolean() }).strict()), handle("save", send((req, who) => maker.save(req.params.id, req.body, who))));
  router.post(at("/:id/decide"), one(z.object({ share: z.boolean() }).strict()), handle("decide", send((req, who) => maker.decide(req.params.id, req.body, who))));
  router.post(at("/:id/copy"), one(), handle("copy", send((req, who) => maker.copy(req.params.id, who), 201)));
  router.get(at("/:id/homework"), one(), handle("homework", async (req, res) => res.json({ homework: await maker.homework(req.params.id, req.lessonPerson) })));
  router.post(at("/:id/homework"), one(z.object({ again: z.boolean().optional(), check: z.boolean().optional() }).strict()), handle("makeHomework", async (req, res) => res.status(202).json({ homework: await maker.makeHomework(req.params.id, req.body, req.lessonPerson) })));
  router.post(at("/:id/taught"), one(), handle("taught", async (req, res) => {
    await maker.taught(req.params.id, req.lessonPerson);
    return res.json({ ok: true });
  }));
  router.delete(at("/:id"), one(), handle("delete", async (req, res) => {
    await maker.remove(req.params.id, req.lessonPerson);
    return res.json({ ok: true });
  }));
  return router;
}

export default lessonMakerRouter(lessonMaker);
