-- One short, replaceable take per speaking prompt. Never served by a public file URL.
CREATE TABLE "HomeworkRecording" (
  "assignmentId" TEXT NOT NULL REFERENCES "HomeworkAssignment"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "taskId" TEXT NOT NULL,
  "token" TEXT NOT NULL,
  "mime" TEXT NOT NULL,
  "audio" BYTEA NOT NULL CHECK (octet_length("audio") BETWEEN 32 AND 1048576),
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "HomeworkRecording_pkey" PRIMARY KEY ("assignmentId","taskId")
);
ALTER TABLE "HomeworkRecording" ENABLE ROW LEVEL SECURITY;
