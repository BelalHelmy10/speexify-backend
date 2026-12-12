-- Phones running the Speexify learner app, for session reminders sent
-- through Expo's push service.
CREATE TABLE "AppPushToken" (
    "id" SERIAL NOT NULL,
    "userId" INTEGER NOT NULL,
    "token" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "locale" TEXT NOT NULL DEFAULT 'en',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AppPushToken_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AppPushToken_token_key" ON "AppPushToken"("token");
CREATE INDEX "AppPushToken_userId_idx" ON "AppPushToken"("userId");

ALTER TABLE "AppPushToken" ADD CONSTRAINT "AppPushToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
