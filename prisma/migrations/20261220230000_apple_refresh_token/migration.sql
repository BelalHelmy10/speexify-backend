-- Apple's refresh token from a learner's latest Sign in with Apple, so it can be
-- revoked when their account is deleted. Empty for everyone else.
ALTER TABLE "User" ADD COLUMN "appleRefreshToken" TEXT;
