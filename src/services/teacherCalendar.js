import { prisma } from "../lib/prisma.js";
import { localToInstant, fail } from "./trialBookings.js";

const DAY = 86400000;
const CAIRO = "Africa/Cairo";
const dateKey = (d) => d.toISOString().slice(0, 10);
const plusDays = (d, count) => new Date(+d + count * DAY);
const padTime = (t) => t.padStart(5, "0");
const clock = new Intl.DateTimeFormat("sv-SE", {
  timeZone: CAIRO,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

// Keep the existing profile's local weekday and time zone. A shift can
// land on a different Cairo date, including in the adjacent week.
export function projectHours(rows, start, zones) {
  const hours = [];
  let skipped = 0;
  for (const row of rows) {
    const timezone = row.timezone || zones.get(row.userId) || "UTC";
    for (let n = -1; n <= 7; n++) {
      const d = plusDays(start, n);
      if (
        row.isRecurring
          ? row.dayOfWeek !== d.getUTCDay()
          : !row.specificDate || dateKey(row.specificDate) !== dateKey(d)
      )
        continue;
      try {
        const startAt = localToInstant(dateKey(d), padTime(row.startTime), timezone);
        const endAt =
          row.endTime === "24:00"
            ? localToInstant(dateKey(plusDays(d, 1)), "00:00", timezone)
            : localToInstant(dateKey(d), padTime(row.endTime), timezone);
        if (endAt <= startAt) {
          skipped++;
          continue;
        }
        hours.push({ ...row, timezone, startAt, endAt });
      } catch (error) {
        if (!(error instanceof RangeError) && error.code !== "AMBIGUOUS_OR_INVALID_TIME") throw error;
        skipped++;
      }
    }
  }
  return { hours, skipped };
}

const bookingInfo = {
  name: true,
  status: true,
  slot: { select: { startAt: true, endAt: true, bufferMin: true } },
};
const identity = { id: true, name: true, avatarUrl: true };
const learnerFields = { id: true, name: true, email: true, role: true };
const teacherFields = { ...identity, timezone: true };
const availabilityFields = {
  id: true,
  userId: true,
  dayOfWeek: true,
  specificDate: true,
  startTime: true,
  endTime: true,
  isRecurring: true,
  timezone: true,
  updatedAt: true,
};

// Who a lesson is with: its owner and everyone booked on it, coaches left out.
export function learnerNames(session) {
  const people = [session.user, ...session.participants.map((p) => p.user)];
  const learners = new Map(people.filter((u) => u && u.role !== "teacher").map((u) => [u.id, u]));
  return [...learners.values()].map((u) => u.name?.trim() || u.email).join(", ") || null;
}

export async function readTeacherWeek(date, db = prisma) {
  const start = new Date(date);
  const from = plusDays(start, -1),
    to = plusDays(start, 8);
  // Read one snapshot. Linked reservations only come through their session,
  // so moving the classroom never leaves a duplicate at the original time.
  const [teachers, rows, sessions, pending] = await db.$transaction(
    [
      db.user.findMany({
        where: { role: "teacher", isDisabled: false },
        select: teacherFields,
        orderBy: [{ name: "asc" }, { id: "asc" }],
      }),
      db.availability.findMany({
        where: {
          status: "active",
          user: { role: "teacher", isDisabled: false },
          OR: [{ isRecurring: true }, { specificDate: { gte: from, lt: to } }],
        },
        select: availabilityFields,
      }),
      db.session.findMany({
        where: {
          status: { not: "canceled" },
          startAt: { lt: to },
          AND: [
            { OR: [{ endAt: { gt: from } }, { endAt: null, startAt: { gte: plusDays(from, -1) } }] },
            {
              OR: [
                { teacherId: { not: null } },
                { isTrial: true },
                { trialBooking: { isNot: null } },
                { participants: { some: { user: { role: "teacher" }, status: { not: "canceled" } } } },
              ],
            },
          ],
        },
        select: {
          id: true,
          title: true,
          isTrial: true,
          status: true,
          startAt: true,
          endAt: true,
          teacherId: true,
          teacher: { select: identity },
          user: { select: learnerFields },
          trialBooking: { select: bookingInfo },
          participants: {
            where: { status: { not: "canceled" } },
            select: { userId: true, user: { select: learnerFields } },
          },
        },
      }),
      db.trialBooking.findMany({
        where: {
          sessionId: null,
          status: { not: "CANCELLED" },
          slot: { startAt: { lt: to }, endAt: { gt: from } },
        },
        select: { ...bookingInfo, id: true, trainerId: true, trainer: { select: identity } },
      }),
    ],
    { isolationLevel: "RepeatableRead" },
  );
  const roster = new Map(teachers.map((t) => [t.id, t]));
  const { hours, skipped } = projectHours(rows, start, new Map(teachers.map((t) => [t.id, t.timezone])));
  const events = [];
  function add(id, teacher, booking, session) {
    const trial = Boolean(booking || session?.isTrial);
    if (!trial && !roster.has(teacher?.id)) return;
    const startAt = session?.startAt ?? booking.slot.startAt;
    const duration = booking ? +booking.slot.endAt - +booking.slot.startAt : 3600000;
    const endAt = session?.endAt ?? new Date(+startAt + duration);
    const teacherId = teacher?.id ?? null;
    if (teacher && !roster.has(teacherId)) roster.set(teacherId, { ...teacher, readOnly: true });
    const buffer = (booking?.slot.bufferMin || 0) * 60000;
    if (buffer && teacher) {
      events.push(
        {
          id: id + "-before",
          teacherId,
          kind: "buffer",
          startAt: new Date(+startAt - buffer),
          endAt: startAt,
        },
        { id: id + "-after", teacherId, kind: "buffer", startAt: endAt, endAt: new Date(+endAt + buffer) },
      );
    }
    events.push({
      id,
      teacherId,
      startAt,
      endAt,
      kind: trial ? "trial" : "class",
      name: trial ? session?.user?.name || booking?.name || null : learnerNames(session),
      title: session?.title || null,
      sessionId: session?.id ?? null,
      status: booking?.status || session.status,
    });
  }
  for (const s of sessions) {
    if (s.trialBooking?.status === "CANCELLED") continue;
    add("s" + s.id, s.teacher, s.trialBooking, s);
    for (const p of s.participants) {
      if (p.userId !== s.teacherId && roster.has(p.userId))
        add("p" + s.id + "-" + p.userId, roster.get(p.userId), null, { ...s, isTrial: false });
    }
  }
  for (const b of pending) add("b" + b.id, b.trainer, b, null);
  const endKey = dateKey(plusDays(start, 7));
  function inWeek(list) {
    return list
      .map(({ startAt, endAt, ...rest }) => ({
        ...rest,
        start: clock.format(startAt),
        end: clock.format(endAt),
      }))
      .filter((r) => r.start < endKey && r.end > date + " 00:00");
  }
  return {
    date,
    teachers: [...roster.values()].map(({ id, name, avatarUrl, readOnly }) => ({
      id,
      name,
      avatarUrl,
      readOnly,
    })),
    hours: inWeek(hours),
    events: inWeek(events),
    skipped,
  };
}

// A pattern is one ordinary Availability row per weekday. Editing one
// weekday keeps all the other days, reservations and public slots intact.
export async function writeHours(input, db = prisma) {
  const { teacherId, id, updatedAt, startTime, endTime, weekdays, date, remove } = input;
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(38162, ${teacherId}::int)`;
    const teacher = await tx.user.findFirst({
      where: { id: teacherId, role: "teacher", isDisabled: false },
      select: { timezone: true },
    });
    if (!teacher) fail("NO_TEACHER", 404);
    const changes = { userId: teacherId, status: "active" };
    const match = { ...changes, id, updatedAt: new Date(updatedAt || 0) };
    const old = id ? await tx.availability.findFirst({ where: match, select: availabilityFields }) : null;
    if (id && !old) fail("STALE_HOURS");
    if (remove) {
      const { count } = await tx.availability.updateMany({ where: match, data: { status: "inactive" } });
      if (!count) fail("STALE_HOURS");
      return;
    }
    const ranges = old
      ? [old]
      : (weekdays?.length ? weekdays : [null]).map((dayOfWeek) => ({
          isRecurring: dayOfWeek !== null,
          dayOfWeek,
          specificDate: dayOfWeek === null ? new Date(date) : null,
          timezone: CAIRO,
        }));
    const existing = await tx.availability.findMany({
      where: { ...changes, ...(id ? { id: { not: id } } : {}) },
      select: availabilityFields,
    });
    for (const range of ranges) {
      const zone = range.timezone || teacher.timezone || "UTC";
      if (!range.isRecurring) {
        const key = dateKey(range.specificDate);
        localToInstant(key, startTime, zone);
        if (endTime !== "24:00") localToInstant(key, endTime, zone);
      }
      if (
        existing.some((row) => {
          if ((row.timezone || teacher.timezone || "UTC") !== zone || row.isRecurring !== range.isRecurring)
            return false;
          const same = range.isRecurring
            ? row.dayOfWeek === range.dayOfWeek
            : row.specificDate && dateKey(row.specificDate) === dateKey(range.specificDate);
          return same && padTime(row.startTime) < endTime && padTime(row.endTime) > startTime;
        })
      )
        fail("OVERLAPPING_HOURS");
    }
    if (old) {
      const { count } = await tx.availability.updateMany({ where: match, data: { startTime, endTime } });
      if (!count) fail("STALE_HOURS");
    } else {
      await tx.availability.createMany({
        data: ranges.map((range) => ({ ...range, userId: teacherId, startTime, endTime })),
      });
    }
  });
}
