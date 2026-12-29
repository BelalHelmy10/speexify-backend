// Lesson maker, admins only for now. See src/services/lessonMaker.
import { Router } from "express";
import { z } from "zod";
import { prisma } from "../../lib/prisma.js";
import { requireAuth, requireAdmin } from "../../middleware/auth-helpers.js";
import { validateRequest } from "../../middleware/validateRequest.js";
import { logger } from "../../lib/logger.js";
import { createLessonMaker } from "../../services/lessonMaker/index.js";
import { LessonMakerError, MODELS } from "../../services/lessonMaker/models.js";

const Id = z.object({ id: z.string().regex(/^[a-z0-9]{10,40}$/) });
const Key = z.string().regex(/^[a-f0-9]{10}$/);
const CreateBody = z.object({
  request: z.string().trim().min(8, "Write a few words about the lesson first").max(12000),
  level: z.enum(["A1", "A2", "B1", "B2", "C1", "C2"]).nullable().default(null),
  minutes: z.union([z.literal(30), z.literal(45), z.literal(60)]).nullable().default(null),
  model: z.enum(Object.keys(MODELS)).optional(),
}).strict();
const ChangeBody = z.object({ at: z.number().int().min(0).max(40), ask: z.string().trim().min(2).max(4000) }).strict();
const RepairBody = z.object({ slides: z.array(z.object({ key: Key, problems: z.array(z.string().max(240)).min(1).max(12) }).strict()).min(1).max(20) }).strict();

export function lessonMakerRouter(maker) {
  const router = Router();
  const handle = (what, work) => async (req, res) => {
    res.set("Cache-Control", "private, no-store");
    try {
      return await work(req, res);
    } catch (err) {
      if (err instanceof LessonMakerError) return res.status(err.status).json({ error: err.message, code: err.code });
      logger.error({ err, adminId: req.user?.id }, `admin.lessonMaker.${what} error`);
      return res.status(500).json({ error: "Something went wrong with the lesson maker" });
    }
  };
  const base = "/admin/lesson-maker";
  const one = (body) => validateRequest(body ? { params: Id, body } : { params: Id });
  const send = (work, status = 200) => async (req, res) => res.status(status).json({ lesson: await work(req) });

  router.use(base, requireAuth, requireAdmin);
  router.get(base, handle("list", async (_req, res) => res.json(await maker.overview())));
  router.post(base, validateRequest({ body: CreateBody }), handle("create", send((req) => maker.create(req.body, req.user.id), 202)));
  router.get(`${base}/:id`, one(), handle("get", send((req) => maker.get(req.params.id))));
  router.post(`${base}/:id/finish`, one(), handle("finish", send((req) => maker.finish(req.params.id), 202)));
  router.post(`${base}/:id/change`, one(ChangeBody), handle("change", send((req) => maker.change(req.params.id, req.body), 202)));
  router.post(`${base}/:id/repair`, one(RepairBody), handle("repair", send((req) => maker.repair(req.params.id, req.body), 202)));
  router.post(`${base}/:id/remove-slide`, one(z.object({ key: Key }).strict()), handle("removeSlide", send((req) => maker.removeSlide(req.params.id, req.body.key))));
  router.post(`${base}/:id/undo`, one(), handle("undo", send((req) => maker.undo(req.params.id))));
  router.post(`${base}/:id/stop`, one(), handle("stop", send((req) => maker.stop(req.params.id))));
  router.delete(`${base}/:id`, one(), handle("delete", async (req, res) => {
    await maker.remove(req.params.id);
    return res.json({ ok: true });
  }));
  return router;
}

export default lessonMakerRouter(createLessonMaker({ prisma }));
