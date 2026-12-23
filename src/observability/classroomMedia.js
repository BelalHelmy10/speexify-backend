// Explicit allowlist. Never copy stats, candidate descriptions, addresses or
// device identifiers from the client into the quality report.
export function mediaDetails(input) {
  const result = {};
  if (typeof input.attemptId === "string" && /^(?:app-)?[a-z0-9-]{12,64}$/i.test(input.attemptId)) result.attemptId = input.attemptId;
  if (["p2p", "bridge"].includes(input.route)) result.route = input.route;
  if (["android", "ios", "desktop"].includes(input.platform)) result.platform = input.platform;
  if (typeof input.build === "string" && /^[a-z0-9._-]{1,40}$/i.test(input.build)) result.build = input.build;
  for (const key of ["audioMuted", "videoMuted"]) {
    if (typeof input[key] === "boolean") result[key] = input[key];
  }
  if (["waiting", "in_call", "cached", "loaded"].includes(input.stage)) result.stage = input.stage;
  for (const [key, max] of Object.entries({
    elapsedMs: 300000, rttMs: 60000, jitterBufferMs: 60000, lossPermille: 1000, concealPermille: 1000,
    freezeMs: 300000, height: 4320, uploadKbps: 1000000, participants: 500,
  })) {
    if (Number.isFinite(input[key])) result[key] = Math.max(0, Math.min(max, Math.round(input[key])));
  }
  return result;
}
