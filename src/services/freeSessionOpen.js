// Who can still book their free first session: a learner with no free
// session booked yet (on their account, or on the phone number they gave),
// no session of any kind and no plan ever. The app's Home offers them the
// booking, and only they get the "free session waiting" notice.

/** The ids, among `learners` ({ id, phone }), whose free session is still open. */
export async function freeSessionOpen(db, learners) {
  const ids = learners.map((l) => l.id);
  if (!ids.length) return new Set();
  const phones = [...new Set(learners.map((l) => l.phone).filter(Boolean))];
  const [trials, sessions, plans] = await Promise.all([
    db.trialBooking.findMany({
      where: { OR: [{ learnerId: { in: ids } }, ...(phones.length ? [{ phone: { in: phones } }] : [])] },
      select: { learnerId: true, phone: true },
    }),
    db.session.findMany({
      where: { OR: [{ userId: { in: ids } }, { participants: { some: { userId: { in: ids } } } }] },
      select: { userId: true, participants: { select: { userId: true } } },
      take: 5000,
    }),
    db.userPackage.findMany({ where: { userId: { in: ids } }, select: { userId: true } }),
  ]);
  const taken = new Set();
  const bookedPhones = new Set(trials.map((t) => t.phone));
  for (const t of trials) if (t.learnerId) taken.add(t.learnerId);
  for (const s of sessions) {
    if (s.userId) taken.add(s.userId);
    for (const p of s.participants || []) taken.add(p.userId);
  }
  for (const p of plans) taken.add(p.userId);
  return new Set(learners.filter((l) => !taken.has(l.id) && !(l.phone && bookedPhones.has(l.phone))).map((l) => l.id));
}
