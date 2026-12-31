// Says whether the lesson maker's keys are there and accepted, as one word each:
// ok, refused, none, or unknown. Asked once when the server starts, shown with
// the server's version, so a wrong key in Render is found from outside. The key
// itself is never shown or logged.
import { logger } from "../../lib/logger.js";

const status = { lessons: "none", photos: "none" };
export const keyStatus = () => `lessons=${status.lessons}, photos=${status.photos}`;

const value = (name) => process.env[name]?.trim() || "";
const root = (name, usual) => (process.env[name] || usual).replace(/\/+$/, "");
async function accepted(url, headers = {}) {
  try {
    const response = await fetch(url, { headers, signal: AbortSignal.timeout(15_000) });
    await response.body?.cancel();
    return response.ok ? "ok" : [400, 401, 403].includes(response.status) ? "refused" : "unknown";
  } catch {
    return "unknown"; // an error could carry the address, and one address has its key in it
  }
}

export async function checkKeys() {
  const gemini = value("GEMINI_API_KEY");
  const pixabay = value("PIXABAY_API_KEY");
  // A list of models and one search: neither counts for the AI's daily limit.
  [status.lessons, status.photos] = await Promise.all([
    gemini ? accepted(`${root("GEMINI_BASE_URL", "https://generativelanguage.googleapis.com")}/v1beta/models?pageSize=1`, { "x-goog-api-key": gemini }) : "none",
    pixabay ? accepted(`${root("PIXABAY_BASE_URL", "https://pixabay.com")}/api/?key=${encodeURIComponent(pixabay)}&q=hotel&per_page=3`) : "none",
  ]);
  logger.info({ ...status }, "lesson maker keys checked");
  return { ...status };
}
