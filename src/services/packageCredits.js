/** Package balances use whole credits plus an exact minute remainder. */
export function minutesPerCredit(pack) {
  return pack.minutesPerSession > 0 ? pack.minutesPerSession : 1;
}

export function sessionDurationMinutes(startAt, endAt) {
  return endAt ? Math.max(0, Math.ceil((new Date(endAt) - new Date(startAt)) / 60000)) : 0;
}

export function bookingCreditMinutes(pack, lessonType, durationMin) {
  return lessonType === "ONE_ON_ONE" && durationMin ? durationMin : minutesPerCredit(pack);
}

export function usedCreditMinutes(pack) {
  return pack.sessionsUsed * minutesPerCredit(pack) + (pack.partialMinutesUsed ?? 0);
}

export function remainingCreditMinutes(pack) {
  return Math.max(0, pack.sessionsTotal * minutesPerCredit(pack) - usedCreditMinutes(pack));
}

export function formatCreditAmount(credits) {
  return Number(credits.toFixed(4));
}

export function serializePackageCredits({ partialMinutesUsed, ...pack }) {
  const balance = { ...pack, partialMinutesUsed };
  return {
    ...pack,
    sessionsUsed: formatCreditAmount(usedCreditMinutes(balance) / minutesPerCredit(pack)),
    remaining: formatCreditAmount(remainingCreditMinutes(balance) / minutesPerCredit(pack)),
  };
}

/** Allocate each booking entirely to one package, in the same order as booking. */
export function previewPackageCredits(packs, lessonType, durationMin, count = 1) {
  let remaining = 0;
  let bookableSessions = 0;
  let credits = 0;
  for (const pack of packs) {
    const unit = minutesPerCredit(pack);
    const available = remainingCreditMinutes(pack);
    const cost = bookingCreditMinutes(pack, lessonType, durationMin);
    const bookable = Math.floor(available / cost);
    const allocated = Math.min(bookable, Math.max(0, count - bookableSessions));
    remaining += available / unit;
    credits += allocated * cost / unit;
    bookableSessions += bookable;
  }
  const hasCredit = bookableSessions >= count;
  return {
    remaining: formatCreditAmount(remaining),
    bookableSessions,
    hasCredit,
    requiredCredits: hasCredit ? formatCreditAmount(credits) : null,
    afterBooking: formatCreditAmount(hasCredit ? remaining - credits : remaining),
  };
}
