// The one lesson maker the server uses, for its own routes and for homework.
import { prisma } from "../../lib/prisma.js";
import { storeSound } from "./exam/sounds.js";
import { recordPart, voiceMemory } from "./exam/voices.js";
import { createLessonMaker } from "./index.js";
import { lessonNews } from "./news.js";

export const lessonMaker = createLessonMaker({
  prisma, tell: lessonNews,
  // One Listening part, recorded and stored.
  record: async (lessonId, part, options) => {
    const { mp3, ...sound } = await recordPart(part, { ...options, memory: voiceMemory(prisma) });
    return { ...sound, key: await storeSound(lessonId, mp3) };
  },
});
