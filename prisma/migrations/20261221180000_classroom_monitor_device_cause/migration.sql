-- Live classrooms: why a camera or microphone failed ("blocked in the
-- browser", "used by another app"…) and on which browser and device
-- ("Chrome · Android"), so the team can guide the learner on the spot.
ALTER TABLE "ClassroomMonitorSignal" ADD COLUMN "issueCause" VARCHAR(24),
ADD COLUMN "issueDevice" VARCHAR(60);
