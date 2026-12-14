// src/services/adminSessionRemoval.js
// Admins can cancel or delete any session: upcoming, running or finished.
//
// • Cancelling a finished session takes away the trainer's unpaid pay for it
//   (and its pending payroll job). Pay already handed out stays.
// • Deleting removes what would otherwise block it: the trainer's written
//   feedback, the unpaid pay and its payroll job. A session the trainer was
//   already paid for is cancelled instead, so the payout keeps its record.

import { prisma } from "../lib/prisma.js";
import { followTrialSessionQuietly } from "./trialBookings.js";

/** Take away a session's unpaid trainer pay and its payroll job. */
export async function clearUnpaidPay(tx, sessionId) {
  await tx.teacherEarningSnapshotJob.deleteMany({ where: { sessionId } });
  await tx.teacherEarning.deleteMany({ where: { sessionId, status: "PENDING" } });
}

/**
 * Delete a session for an admin. Returns { deleted: true }, or
 * { deleted: false, canceledInstead: true } when the trainer was already paid.
 */
export async function deleteSessionForAdmin(sessionId, db = prisma) {
  const id = Number(sessionId);
  // Deleting a trial's session unlinks its booking, so find the booking first
  // and cancel it afterwards.
  const trial = await db.trialBooking.findUnique({ where: { sessionId: id }, select: { id: true } }).catch(() => null);
  const result = await removeSession(db, id);
  if (trial) await followTrialSessionQuietly({ bookingId: trial.id }, db);
  return result;
}
function removeSession(db, id) {
  return db.$transaction(async (tx) => {
    const paid = await tx.teacherEarning.findFirst({
      where: { sessionId: id, status: { not: "PENDING" } },
      select: { id: true },
    });
    if (paid) {
      await tx.session.update({ where: { id }, data: { status: "canceled" } });
      return { deleted: false, canceledInstead: true };
    }
    await clearUnpaidPay(tx, id);
    await tx.sessionFeedback.deleteMany({ where: { sessionId: id } });
    await tx.session.delete({ where: { id } });
    return { deleted: true };
  });
}
