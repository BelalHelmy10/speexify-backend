// The one lesson maker the server uses, for its own routes and for homework.
import { prisma } from "../../lib/prisma.js";
import { createLessonMaker } from "./index.js";
import { lessonNews } from "./news.js";

export const lessonMaker = createLessonMaker({ prisma, tell: lessonNews });
