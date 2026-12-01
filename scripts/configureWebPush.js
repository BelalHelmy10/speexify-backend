import fs from "node:fs";
import path from "node:path";
import { generateVAPIDKeys } from "web-push";
import { parse } from "dotenv";

// Keep private keys out of terminal output, source control, and frontend env.
const file = path.resolve(".env");
const contents = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
const existing = parse(contents);
if (existing.VAPID_PUBLIC_KEY || existing.VAPID_PRIVATE_KEY) {
  if (!existing.VAPID_PUBLIC_KEY || !existing.VAPID_PRIVATE_KEY) {
    throw new Error("An incomplete VAPID key pair exists in .env. Complete it before continuing; existing keys were not changed.");
  }
  console.log("Web Push keys already exist in .env; kept the existing pair.");
} else {
  const keys = generateVAPIDKeys();
  fs.appendFileSync(file, `\n# Device session notifications\nVAPID_PUBLIC_KEY=${keys.publicKey}\nVAPID_PRIVATE_KEY=${keys.privateKey}\nVAPID_SUBJECT=mailto:support@speexify.com\n`, { mode: 0o600 });
  console.log("Saved a Web Push key pair to the backend .env. Copy these three VAPID values to the production backend environment using your secret manager.");
}
