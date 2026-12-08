BEGIN;

ALTER TABLE "UserPackage"
  ADD COLUMN "partialMinutesUsed" INTEGER NOT NULL DEFAULT 0,
  ADD CONSTRAINT "UserPackage_partialMinutesUsed_check"
    CHECK ("partialMinutesUsed" = 0 OR (
      "partialMinutesUsed" > 0 AND "minutesPerSession" IS NOT NULL
      AND "partialMinutesUsed" < "minutesPerSession"
    ));

ALTER TABLE "CreditDebit"
  ADD COLUMN "minutes" INTEGER,
  ADD CONSTRAINT "CreditDebit_minutes_check" CHECK ("minutes" > 0);

-- Correct active debits for upcoming, shorter 1:1 bookings. Keep completed,
-- canceled, deleted and unledgered historical charges at their recorded value.
WITH candidates AS (
  SELECT d.id, p.id AS "packageId", p."minutesPerSession",
    CEIL(EXTRACT(EPOCH FROM (s."endAt" - s."startAt")) / 60)::INTEGER AS minutes
  FROM "CreditDebit" d
  JOIN "UserPackage" p ON p.id = d."userPackageId" AND p."userId" = d."userId"
  JOIN "Session" s ON s.id = d."sessionId" AND s."userId" = d."userId"
  WHERE d."reversedAt" IS NULL AND s.status = 'scheduled'
    AND s."startAt" > CURRENT_TIMESTAMP AND s."endAt" > s."startAt"
    AND s.type = 'ONE_ON_ONE' AND p."lessonType" = 'ONE_ON_ONE'
    AND p.status = 'active' AND (p."expiresAt" IS NULL OR p."expiresAt" > CURRENT_TIMESTAMP)
), adjustments AS (
  SELECT "packageId", COUNT(*) AS charges, SUM("minutesPerSession" - minutes) AS "minutesReturned"
  FROM candidates WHERE minutes < "minutesPerSession"
  GROUP BY "packageId"
), corrected AS (
  UPDATE "UserPackage" p
  SET "sessionsUsed" = (p."sessionsUsed" * p."minutesPerSession" - a."minutesReturned") / p."minutesPerSession",
      "partialMinutesUsed" = (p."sessionsUsed" * p."minutesPerSession" - a."minutesReturned") % p."minutesPerSession"
  FROM adjustments a
  WHERE p.id = a."packageId" AND p."sessionsUsed" >= a.charges
  RETURNING p.id
)
UPDATE "CreditDebit" d
SET minutes = c.minutes
FROM candidates c JOIN corrected p ON p.id = c."packageId"
WHERE d.id = c.id AND c.minutes < c."minutesPerSession";

COMMIT;
