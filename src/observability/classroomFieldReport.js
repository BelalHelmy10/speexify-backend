// Summarises the classroom events in exported backend logs: how often people
// get into the call, how long it takes, and how often it is interrupted.
// Output has no names, user ids or session ids.

const MESSAGE = "Classroom client connection event";
const GAP_MS = 10 * 60 * 1000;

/** Reads one exported log line; hosts often put their own text before the JSON. */
export function parseClassroomEvent(line) {
  const start = String(line).indexOf("{");
  if (start < 0) return null;
  let entry;
  try {
    entry = JSON.parse(String(line).slice(start));
  } catch {
    return null;
  }
  if (entry?.msg !== MESSAGE || !entry.report?.event || entry.sessionId == null || entry.userId == null) return null;
  // An admin viewing as someone else is not that person's connection.
  if (entry.viewUserId != null && Number(entry.viewUserId) !== Number(entry.userId)) return null;
  const at = new Date(entry.time).getTime();
  if (!Number.isFinite(at)) return null;
  return {
    at,
    sessionId: String(entry.sessionId),
    userId: String(entry.userId),
    event: entry.report.event,
    details: entry.report.details || {},
  };
}

export function percentile(values, fraction) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * fraction) - 1)];
}

const percent = (part, whole) => (whole ? Math.round((1000 * part) / whole) / 10 : null);
const elapsedOf = (event) => (Number.isFinite(event.details.elapsedMs) ? event.details.elapsedMs : null);

export function summarizeClassroomEvents(events) {
  const times = {};
  for (const name of ["access_granted", "iframe_start", "first_audio", "first_video"]) {
    const values = events.filter(e => e.event === name).map(elapsedOf).filter(Number.isFinite);
    times[name] = { count: values.length, medianMs: percentile(values, .5), p95Ms: percentile(values, .95) };
  }
  const media = [];
  for (const route of ["p2p", "bridge"]) {
    for (const group of [false, true]) {
      const rows = events.filter(e => e.event === "media_sample" && e.details.route === route &&
        e.details.participants > 0 && (e.details.participants > 1) === group).map(e => e.details);
      if (!rows.length) continue;
      const p95 = key => percentile(rows.map(r => r[key]).filter(Number.isFinite), .95);
      media.push({ route, group, samples: rows.length, rttMsP95: p95("rttMs"), jitterBufferMsP95: p95("jitterBufferMs"),
        concealPermilleP95: p95("concealPermille"), lossPermilleP95: p95("lossPermille"),
        freezeMs: rows.reduce((total, row) => total + (row.freezeMs || 0), 0) });
    }
  }
  const people = new Map();
  for (const event of [...events].sort((a, b) => a.at - b.at)) {
    const key = `${event.sessionId}|${event.userId}`;
    if (!people.has(key)) people.set(key, []);
    people.get(key).push(event);
  }

  const joins = { tried: 0, joined: 0, times: [] };
  const interruptions = { started: 0, restoredTimes: [] };
  const failures = {};
  const devices = { camera: 0, microphone: 0 };
  let automaticRejoins = 0;
  let pathFailures = 0;
  const lessons = new Set();
  const lessonsWithRejoin = new Set();

  for (const [key, list] of people) {
    const sessionId = key.split("|")[0];
    lessons.add(sessionId);
    // A join counts once, however many automatic tries it takes; coming back
    // after a long gap is a new one.
    let attempt = null;
    let open = false;
    const finish = () => { attempt = null; };
    for (const event of list) {
      switch (event.event) {
        case "jitsi_initializing":
          if (!attempt || event.at - attempt.at > GAP_MS || attempt.joined) {
            // Building the call again after it worked is a rejoin, not a join.
            if (attempt?.joined && event.at - attempt.lastAt < GAP_MS) {
              attempt.lastAt = event.at;
              break;
            }
            attempt = { at: event.at, lastAt: event.at, joined: false };
            joins.tried += 1;
          }
          break;
        case "conference_joined":
          // A recovered call reports this again without a time.
          if (attempt && !attempt.joined) {
            attempt.joined = true;
            joins.joined += 1;
            if (elapsedOf(event) !== null) joins.times.push(elapsedOf(event));
          }
          break;
        case "conference_left":
          if (attempt && !attempt.joined) finish();
          break;
        case "connection_failed": {
          // Sent by the browser, so only code-like values are repeated here.
          const sent = String(event.details.reason || "unknown");
          const reason = /^[a-z_]{1,40}$/.test(sent) ? sent : "other";
          failures[reason] = (failures[reason] || 0) + 1;
          break;
        }
        case "media_interrupted":
          interruptions.started += 1;
          open = true;
          break;
        case "media_restored":
          if (open && elapsedOf(event) !== null) interruptions.restoredTimes.push(elapsedOf(event));
          open = false;
          break;
        case "media_path_failed":
          pathFailures += 1;
          break;
        case "call_rejoining":
          automaticRejoins += 1;
          lessonsWithRejoin.add(sessionId);
          break;
        case "camera_error":
          devices.camera += 1;
          break;
        case "microphone_error":
          devices.microphone += 1;
          break;
        default:
          break;
      }
      if (attempt) attempt.lastAt = event.at;
    }
  }

  return {
    times, media,
    lessons: lessons.size,
    joins: {
      tried: joins.tried,
      successPercent: percent(joins.joined, joins.tried),
      medianMs: percentile(joins.times, 0.5),
      p95Ms: percentile(joins.times, 0.95),
      within8sPercent: percent(joins.times.filter((ms) => ms <= 8000).length, joins.times.length),
      enoughData: joins.tried >= 30,
    },
    interruptions: {
      started: interruptions.started,
      restored: interruptions.restoredTimes.length,
      medianMs: percentile(interruptions.restoredTimes, 0.5),
      p95Ms: percentile(interruptions.restoredTimes, 0.95),
      enoughData: interruptions.started >= 30,
    },
    automaticRejoins,
    lessonsWithAutomaticRejoinPercent: percent(lessonsWithRejoin.size, lessons.size),
    pathFailures,
    failures,
    devices,
  };
}
