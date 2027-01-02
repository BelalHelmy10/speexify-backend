// The learner profile for trainers and for the learner themselves. What each
// of them may see is decided in src/services/learnerViews.js.
//
//   GET   /teaching/learners       a trainer's learners
//   GET   /teaching/learners/:id   one of them
//   GET   /me/journey              the learner's own page
//   PATCH /me/journey/about        what they tell us about themselves
//
// An admin who is viewing as someone gets that person's version, read-only.
import { Router } from "express";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { logger } from "../lib/logger.js";
import { requireAuth } from "../middleware/auth-helpers.js";
import { validateRequest } from "../middleware/validateRequest.js";
import { audit } from "./admin/shared.js";
import { LearnerProfileError, loadLearnerProfile, saveAbout } from "../services/learnerProfile.js";
import { OWN_ABOUT_FIELDS, learnerView, listForTrainer, loadForTrainer } from "../services/learnerViews.js";

const router = Router();

const LearnerParams = z.object({ id: z.coerce.number().int().positive() });
const AboutBody = z
  .object(Object.fromEntries(OWN_ABOUT_FIELDS.map((key) => [key, z.string().trim().max(1000)])))
  .partial()
  .strict()
  .refine((body) => Object.keys(body).length > 0, "Nothing to change");

/** Lets through only people (or the person being viewed) with this role. */
const onlyRole = (role) => async (req, res, next) => {
  try {
    const viewed = req.viewUserId === req.user.id ? req.user : await prisma.user.findUnique({ where: { id: req.viewUserId }, select: { role: true } });
    if (viewed?.role !== role) return res.status(403).json({ code: "WRONG_ROLE", error: "This page isn’t for this account" });
    return next();
  } catch (err) {
    return next(err);
  }
};

const handle = (what, run) => async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  try {
    res.json(await run(req));
  } catch (err) {
    if (err instanceof LearnerProfileError) return res.status(err.status).json({ code: err.code, error: err.message });
    logger.error({ err, userId: req.viewUserId }, `${what} failed`);
    return res.status(500).json({ error: "Something went wrong. Please try again." });
  }
};

router.get("/teaching/learners", requireAuth, onlyRole("teacher"),
  handle("trainer's learners", async (req) => ({ items: await listForTrainer(prisma, req.viewUserId) })));

router.get("/teaching/learners/:id", requireAuth, onlyRole("teacher"), validateRequest({ params: LearnerParams }),
  handle("trainer's learner", async (req) => {
    const page = await loadForTrainer(prisma, req.viewUserId, req.params.id);
    // The same answer whether the account exists or not.
    if (!page) throw new LearnerProfileError(403, "NOT_YOUR_LEARNER", "You can open this page while you teach this learner");
    return page;
  }));

router.get("/me/journey", requireAuth, onlyRole("learner"),
  handle("learner's own page", async (req) => learnerView(await loadLearnerProfile(prisma, req.viewUserId))));

router.patch("/me/journey/about", requireAuth, onlyRole("learner"), validateRequest({ body: AboutBody }),
  handle("learner's own details", async (req) => {
    if (req.viewUserId !== req.user.id) throw new LearnerProfileError(403, "READ_ONLY", "You’re viewing as this learner, so nothing can be changed");
    const about = await saveAbout(prisma, req.user.id, req.body);
    await audit(req.user.id, "learner_profile_self_update", "User", req.user.id, { fields: Object.keys(req.body) });
    return { about: Object.fromEntries(OWN_ABOUT_FIELDS.map((key) => [key, about[key]])) };
  }));

export default router;
