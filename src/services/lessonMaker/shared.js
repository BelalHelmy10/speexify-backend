// The one lesson maker the server uses, for its own routes and for homework.
import { prisma } from "../../lib/prisma.js";
import { recordPart, voiceMemory } from "./exam/voices.js";
import { storeFile } from "./files.js";
import { createLessonMaker } from "./index.js";
import { lessonNews } from "./news.js";

export const lessonMaker = createLessonMaker({
  prisma, tell: lessonNews,
  // Our own copy of a photo.
  keepPhoto: (lessonId, jpeg) => storeFile(lessonId, jpeg, "photos"),
  // One Listening part, recorded and stored.
  record: async (lessonId, part, options) => {
    const { mp3, ...sound } = await recordPart(part, { ...options, memory: voiceMemory(prisma) });
    return { ...sound, key: await storeFile(lessonId, mp3, "sounds") };
  },
});
