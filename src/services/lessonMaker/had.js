// Which lessons a learner has had, so a coach is warned before repeating one.
// Lessons made here are remembered when they are presented in a class or their
// homework is given. Course lessons come from what was opened in class.
import { normalizeReviewResources } from "../sessionReviewService.js";

const DAY_MS = 24 * 60 * 60_000;
const MINUTE_MS = 60_000;
const PEOPLE = { userId: true, participants: { where: { status: { not: "canceled" } }, select: { userId: true } } };
const learnersOf = (session) => [...new Set([session.userId, ...(session.participants || []).map((p) => p.userId)].filter(Boolean))];
const normal = (t) => String(t || "").toLowerCase().replace(/[^\p{L}\p{N}' ]+/gu, " ").replace(/\s+/g, " ").trim();
const words = (t) => new Set(normal(t).split(" ").filter((w) => w.length > 2 && !["the", "and", "for", "with", "your", "copy"].includes(w)));
const shared = (a, b) => [...a].filter((x) => b.has(x)).length;

/** Is this lesson the same as, or very close to, one from before? */
export function isAlike(a, b) {
  if (a.id && (a.id === b.id || a.copyOfId === b.id || b.copyOfId === a.id)) return true;
  const phrases = [a, b].map((l) => new Set((l.targets || []).map(normal).filter(Boolean)));
  const fewest = Math.min(phrases[0].size, phrases[1].size);
  if (fewest >= 3 && shared(...phrases) / fewest >= 0.5) return true;
  const titles = [words(a.title), words(b.title)];
  return titles[0].size > 1 && titles[1].size > 1 && shared(...titles) / new Set([...titles[0], ...titles[1]]).size >= 0.75;
}

export function createHistory(prisma) {
  /** The learners a coach teaches, for the menu. Admins have the ones they teach themselves. */
  async function learners(who) {
    const now = Date.now();
    const sessions = await prisma.session.findMany({
      where: { teacherId: who.id, type: { not: "TRAINING" }, status: { not: "canceled" }, startAt: { gte: new Date(now - 90 * DAY_MS), lte: new Date(now + 60 * DAY_MS) } },
      orderBy: { startAt: "desc" }, take: 400, select: PEOPLE,
    });
    const ids = [...new Set(sessions.flatMap(learnersOf))].slice(0, 200);
    if (!ids.length) return [];
    const people = await prisma.user.findMany({ where: { id: { in: ids }, isDisabled: false }, select: { id: true, name: true } });
    return people.map((p) => ({ id: p.id, name: p.name || "Learner" })).sort((a, b) => a.name.localeCompare(b.name));
  }

  /** What one learner has had, newest first: { title, targets, date, id? }. */
  async function lessons(learnerId, { except = null } = {}) {
    const [uses, sessions] = await Promise.all([
      prisma.lessonUse.findMany({ where: { learnerId }, orderBy: { usedAt: "desc" }, take: 40, select: { usedAt: true, lesson: { select: { id: true, title: true, copyOfId: true, plan: true, deletedAt: true } } } }),
      prisma.session.findMany({
        where: { type: { not: "TRAINING" }, status: { not: "canceled" }, startAt: { lte: new Date() }, OR: [{ userId: learnerId }, { participants: { some: { userId: learnerId, status: { not: "canceled" } } } }] },
        orderBy: { startAt: "desc" }, take: 40, select: { startAt: true, resourcesUsed: true, resourcesUsedAt: true },
      }),
    ]);
    const made = uses.filter((u) => u.lesson && !u.lesson.deletedAt && u.lesson.id !== except)
      .map((u) => ({ id: u.lesson.id, copyOfId: u.lesson.copyOfId, title: u.lesson.title, targets: u.lesson.plan?.targets || [], date: u.usedAt }));
    const course = sessions.flatMap((s) => normalizeReviewResources(s.resourcesUsed, s.resourcesUsedAt || {}).filter((r) => r.title).map((r) => ({ title: r.title, targets: [], date: s.startAt })));
    const seen = new Set();
    return [...made, ...course].filter((l) => { const key = l.id || normal(l.title); return !seen.has(key) && seen.add(key); }).slice(0, 40);
  }

  /** The coach's class that is on now, or the next one today. */
  async function classNow(who, { ahead = 0 } = {}) {
    const now = Date.now();
    const sessions = await prisma.session.findMany({
      where: { teacherId: who.id, type: { not: "TRAINING" }, status: { not: "canceled" }, startAt: { gte: new Date(now - 100 * MINUTE_MS), lte: new Date(now + ahead) } },
      orderBy: { startAt: "asc" }, take: 8, select: { id: true, startAt: true, endAt: true, ...PEOPLE },
    });
    const ends = (s) => (s.endAt ? +s.endAt : +s.startAt + 60 * MINUTE_MS) + 10 * MINUTE_MS;
    const open = sessions.filter((s) => ends(s) >= now && learnersOf(s).length);
    // Back-to-back classes: the one that started last is the one being taught.
    const started = open.filter((s) => +s.startAt <= now + 10 * MINUTE_MS);
    return started.at(-1) || open[0] || null;
  }

  async function remember(lessonId, learnerIds, sessionId) {
    if (learnerIds.length) await prisma.lessonUse.createMany({ data: learnerIds.map((learnerId) => ({ lessonId, learnerId, sessionId })), skipDuplicates: true });
  }

  return { learners, lessons, classNow, remember, learnersOf };
}
