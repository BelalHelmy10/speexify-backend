-- Trainer–learner messages: files (pictures, PDFs, audio, documents) and who is online.
-- A file is uploaded first and belongs to no message until the message is sent.
CREATE TABLE "ChatAttachment" (
    "id" TEXT NOT NULL,
    "conversationId" INTEGER NOT NULL,
    "messageId" INTEGER,
    "uploaderId" INTEGER,
    "kind" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "width" INTEGER,
    "height" INTEGER,
    "storageKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ChatAttachment_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ChatAttachment_messageId_idx" ON "ChatAttachment"("messageId");
CREATE INDEX "ChatAttachment_uploaderId_messageId_createdAt_idx" ON "ChatAttachment"("uploaderId", "messageId", "createdAt");
CREATE INDEX "ChatAttachment_conversationId_idx" ON "ChatAttachment"("conversationId");
ALTER TABLE "ChatAttachment" ADD CONSTRAINT "ChatAttachment_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "ChatConversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ChatAttachment" ADD CONSTRAINT "ChatAttachment_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "ChatMessage"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ChatAttachment" ADD CONSTRAINT "ChatAttachment_uploaderId_fkey" FOREIGN KEY ("uploaderId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "ChatAttachment" ENABLE ROW LEVEL SECURITY;

-- When each person last had Speexify open. Kept apart from "User" so it doesn't
-- touch that row's "updatedAt" every minute.
CREATE TABLE "ChatPresence" (
    "userId" INTEGER NOT NULL,
    "seenAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ChatPresence_pkey" PRIMARY KEY ("userId")
);
ALTER TABLE "ChatPresence" ADD CONSTRAINT "ChatPresence_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ChatPresence" ENABLE ROW LEVEL SECURITY;
