import { randomUUID } from "node:crypto";
import { countCompletedTasks, sanitizeAnswers } from "./homeworkService.js";

// Only the server may attach a stored take. Never trust a reference in the
// learner's answer JSON, including when a different device sends an old draft.
export function mergeAnswers(assignment, raw) {
  const clean = sanitizeAnswers(assignment.content, raw);
  for (const task of assignment.content.tasks) {
    const token = assignment.answers?.[task.id]?.recording;
    if (task.type === "journey" && task.mode === "say" && token) {
      clean[task.id] = { ...clean[task.id], recording: token, reply: "recorded" };
    }
  }
  return clean;
}

export function parseTake(data) {
  const comma = data.indexOf(",");
  if (comma < 0 || comma > 90) return null;
  const match = /^data:(audio\/(?:webm|mp4|ogg))(?:;codecs=[a-z0-9.," -]+)?;base64$/i.exec(data.slice(0, comma));
  if (!match) return null;
  const mime = match[1].toLowerCase();
  const audio = Buffer.from(data.slice(comma + 1), "base64");
  if (audio.length < 32 || audio.length > 1048576 || audio.toString("base64") !== data.slice(comma + 1)) return null;
  const head = audio.subarray(0, 4096);
  if (mime === "audio/webm" && !(head.readUInt32BE(0) === 0x1a45dfa3 && head.includes("webm") && head.includes("A_OPUS"))) return null;
  if (mime === "audio/mp4" && !(head.toString("ascii",4,8) === "ftyp" && audio.includes("soun"))) return null;
  if (mime === "audio/ogg" && !(head.toString("ascii",0,4) === "OggS" && head.includes("OpusHead"))) return null;
  return { audio, mime };
}

// Updating the assignment first serializes retakes, deletes, autosaves and submit.
// A failed blob write rolls back both the reference and the version bump.
export async function saveTake(db, assignment, taskId, baseVersion, rawAnswers, take) {
  const answers = mergeAnswers(assignment, rawAnswers);
  const answer = answers[taskId] || {};
  const token = randomUUID();
  if (take) {
    answers[taskId] = { ...answer, recording: token, reply: "recorded" };
  } else {
    delete answer.recording;
    delete answer.reply;
    if (!Object.keys(answer).length) delete answers[taskId];
  }
  const completedTasks = countCompletedTasks(assignment.content, answers);
  const assignmentId = assignment.id;
  return db.$transaction(async (tx) => {
    const result = await tx.homeworkAssignment.updateMany({
      where: { id: assignmentId, learnerId: assignment.learnerId, answersVersion: baseVersion,
        status: { in: ["ASSIGNED", "IN_PROGRESS"] } },
      data: { answers, completedTasks, lastActivityAt: new Date(), status: "IN_PROGRESS", answersVersion: { increment: 1 } },
    });
    if (!result.count) return null;
    const key = { assignmentId, taskId };
    if (take) {
      await tx.homeworkRecording.upsert({
        where: { assignmentId_taskId: key },
        create: { ...key, ...take, token },
        update: { ...take, token },
      });
    } else {
      await tx.homeworkRecording.deleteMany({ where: key });
    }
    return { answers, answersVersion: baseVersion + 1, completedTasks };
  });
}
