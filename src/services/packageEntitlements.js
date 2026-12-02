/**
 * Session lengths a learner may choose for a pack. One-on-one packs sell a
 * fixed amount of coaching time: 60-minute sessions, or twice as many
 * 30-minute sessions for the same price. Group packs keep their set length,
 * because one group session runs on one shared schedule.
 */
export function sessionLengthOptions(pkg) {
  const base = pkg?.durationMin;
  if (!Number.isInteger(base) || base <= 0) return [];
  const oneOnOne = pkg.lessonType === "ONE_ON_ONE" ||
    (!pkg.lessonType && String(pkg.catalogKey || "").startsWith("1on1-"));
  if (oneOnOne && base === 60) return [60, 30];
  return [base];
}

/** Immutable fulfillment terms, captured when the customer creates an order. */
export function snapshotEntitlements(pkg, chosenMinutes = null) {
  const packSessions = pkg.sessionsPerPack ?? 1;
  if (!Number.isInteger(packSessions) || packSessions < 1) {
    throw new Error("Package has invalid session entitlement");
  }
  const baseMinutes = pkg.durationMin ?? null;
  if (baseMinutes !== null && (!Number.isInteger(baseMinutes) || baseMinutes <= 0)) {
    throw new Error("Package has invalid session duration");
  }

  let sessionsTotal = packSessions;
  let minutesPerSession = baseMinutes;
  if (chosenMinutes !== null && chosenMinutes !== undefined && chosenMinutes !== baseMinutes) {
    if (!sessionLengthOptions(pkg).includes(chosenMinutes)) {
      throw Object.assign(new Error("This session length is not available for this pack."), {
        status: 400, code: "SESSION_LENGTH_UNAVAILABLE",
      });
    }
    // Same coaching time, split into shorter sessions.
    sessionsTotal = (packSessions * baseMinutes) / chosenMinutes;
    if (!Number.isInteger(sessionsTotal)) {
      throw Object.assign(new Error("This session length is not available for this pack."), {
        status: 400, code: "SESSION_LENGTH_UNAVAILABLE",
      });
    }
    minutesPerSession = chosenMinutes;
  }

  return { version: 1, lessonType: pkg.lessonType ?? null, title: pkg.title, sessionsTotal, minutesPerSession,
    validityDays: pkg.sessionsPerPack ? 365 : null };
}

export function fulfillmentTerms(order, pkg) {
  const saved = order.pricingSnapshot?.entitlements;
  // Older orders predate snapshots. Retain their existing fulfillment policy.
  if (!saved) return snapshotEntitlements(pkg);
  if (saved.version !== 1 || !Number.isInteger(saved.sessionsTotal) || saved.sessionsTotal < 1 ||
      typeof saved.title !== "string" ||
      (saved.minutesPerSession !== null && (!Number.isInteger(saved.minutesPerSession) || saved.minutesPerSession <= 0)) ||
      (saved.validityDays !== null && (!Number.isInteger(saved.validityDays) || saved.validityDays <= 0))) {
    throw new Error("Invalid stored entitlement snapshot");
  }
  return saved;
}
