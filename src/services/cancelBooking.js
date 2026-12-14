import { bookingTransaction, lockSession } from './bookingTransaction.js';
import { refundOneCreditWithClient } from './sessionsService.js';
import { assertSessionCanBeCanceled } from './sessionLifecycleService.js';
import { clearUnpaidPay } from './adminSessionRemoval.js';
import { followTrialSessionQuietly } from './trialBookings.js';

/**
 * Cancel a seat or session and reverse its recorded debits atomically.
 * `force` (admins only) also cancels a completed session, taking away the
 * trainer's unpaid pay for it (see services/adminSessionRemoval.js).
 */
export async function cancelBooking(sessionId, options = {}) {
  const result = await cancelInTransaction(sessionId, options);
  // A cancelled trial session cancels its trial booking too, freeing the time.
  if (!result.alreadyCanceled) await followTrialSessionQuietly({ sessionId });
  return result;
}
function cancelInTransaction(sessionId, { userId = null, refund = true, force = false } = {}) {
  return bookingTransaction(async tx => {
    await lockSession(tx, sessionId);
    const session = await tx.session.findUnique({where: {id: sessionId}, include: {participants: true}});
    if (!session) throw new Error('Session not found');
    if (session.status === 'canceled') return {session, refundResults: [], alreadyCanceled: true};
    if (!force) assertSessionCanBeCanceled(session);
    const ids = userId ? [userId] : [...new Set([
      ...(session.userId ? [session.userId] : []),
      ...session.participants.filter(p => p.status !== 'canceled').map(p => p.userId),
    ])];
    if (userId) {
      const seat = session.participants.find(p => p.userId === userId);
      if (!seat || seat.status === 'canceled') return {session, refundResults: [], alreadyCanceled: true};
      await tx.sessionParticipant.updateMany({where: {sessionId, userId}, data: {status: 'canceled'}});
      if (session.type === 'TRAINING' && session.teacherId === userId) {
        const remainingIds = session.participants.filter(p => p.status !== 'canceled' && p.userId !== userId).map(p => p.userId);
        const nextTeacher = await tx.user.findFirst({where: {id: {in: remainingIds}, role: 'teacher', isDisabled: false}, select: {id: true}});
        await tx.session.update({where: {id: sessionId}, data: {teacherId: nextTeacher?.id || null}});
      }
    } else {
      await tx.session.update({where: {id: sessionId}, data: {status:'canceled'}});
      if (session.status === 'completed') await clearUnpaidPay(tx, sessionId);
    }
    const refundResults = [];
    if (refund && session.type !== 'TRAINING' && session.status !== 'completed') {
      for (const learnerId of ids) {
        const result = await refundOneCreditWithClient(tx, learnerId, sessionId);
        refundResults.push({learnerId, refunded: result.ok, credits: result.credits, reason: result.reason});
      }
    }
    return {session: {...session, status: userId ? session.status : 'canceled'}, refundResults, alreadyCanceled:false};
  });
}
