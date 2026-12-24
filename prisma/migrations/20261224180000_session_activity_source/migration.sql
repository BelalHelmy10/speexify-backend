-- Where a Join click came from: the website, the app, an email, or a link sent
-- to someone (WhatsApp). Empty for clicks saved before this.
ALTER TABLE "SessionActivityEvent" ADD COLUMN "source" VARCHAR(16);
