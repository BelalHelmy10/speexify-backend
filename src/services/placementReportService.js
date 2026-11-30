// Placement reports: the level report a coach writes for a learner after the
// placement test, in English and Arabic. Each band fills in default wording;
// the coach can change every line before publishing.
//
// Arabic copy is written without gender endings (يمكنك, nouns instead of
// second-person verbs), so one text fits every learner.
import { z } from "zod";

export const BANDS = ["A0", "A1.1", "A1.2", "A2.1", "A2.2", "B1.1", "B1.2", "B2.1", "B2.2", "C1.1", "C1.2", "C2.1", "C2.2"];
export const SKILLS = ["speaking", "listening", "reading", "writing", "grammar"];
export const REPORT_STATUSES = ["draft", "published"];

const LEVELS = {
  A0: {
    en: {
      levelName: "Starter",
      description: "You are at the start of your English journey. You know some words and understand very simple phrases when people speak slowly.",
      canDo: [
        "Say hello, your name and where you're from.",
        "Understand numbers, days and simple everyday words.",
        "Ask very simple questions, like What's your name?",
      ],
    },
    ar: {
      levelName: "تمهيدي",
      description: "هذه بداية رحلتك مع اللغة الإنجليزية: بعض الكلمات المعروفة، وفهم العبارات البسيطة جدًا عندما يتحدث الناس ببطء.",
      canDo: [
        "إلقاء التحية وذكر اسمك ومن أين أنت.",
        "فهم الأرقام والأيام والكلمات اليومية البسيطة.",
        "طرح أسئلة بسيطة جدًا، مثل السؤال عن الاسم.",
      ],
    },
  },
  A1: {
    en: {
      levelName: "Beginner",
      description: "You can introduce yourself, ask and answer simple questions about familiar things, and understand slow, clear speech.",
      canDo: [
        "Introduce yourself and talk about your family, home and work.",
        "Ask for and give simple information: times, prices and directions.",
        "Understand short, slow conversations about everyday things.",
      ],
    },
    ar: {
      levelName: "مبتدئ",
      description: "يمكنك تقديم نفسك، وطرح أسئلة بسيطة والإجابة عنها في موضوعات مألوفة، وفهم الكلام البطيء الواضح.",
      canDo: [
        "تقديم نفسك والحديث عن عائلتك وبيتك وعملك.",
        "طلب معلومات بسيطة وتقديمها: المواعيد والأسعار والاتجاهات.",
        "فهم المحادثات القصيرة البطيئة عن الأشياء اليومية.",
      ],
    },
  },
  A2: {
    en: {
      levelName: "Elementary",
      description: "You can handle everyday situations like shopping, travel and short chats, talk about your life and work in simple sentences, and understand short, clear messages.",
      canDo: [
        "Shop, order food and get around when you travel.",
        "Talk about your past, your routine and your plans in simple sentences.",
        "Write short messages and simple emails.",
      ],
    },
    ar: {
      levelName: "أساسي",
      description: "يمكنك التعامل مع مواقف الحياة اليومية مثل التسوق والسفر والمحادثات القصيرة، والحديث عن حياتك وعملك بجمل بسيطة، وفهم الرسائل القصيرة الواضحة.",
      canDo: [
        "التسوق وطلب الطعام والتنقل عند السفر.",
        "الحديث عن ماضيك وروتينك وخططك بجمل بسيطة.",
        "كتابة رسائل قصيرة ورسائل بريد إلكتروني بسيطة.",
      ],
    },
  },
  B1: {
    en: {
      levelName: "Intermediate",
      description: "You can take part in everyday and work conversations on familiar topics, follow the main points of clear speech, and write simple, connected texts.",
      canDo: [
        "Talk about work, travel and plans in simple, connected sentences.",
        "Understand the main points of clear everyday conversations and short talks.",
        "Write short emails and messages about familiar topics.",
      ],
    },
    ar: {
      levelName: "متوسط",
      description: "يمكنك المشاركة في محادثات يومية وفي العمل عن موضوعات مألوفة، وفهم الأفكار الرئيسية في الكلام الواضح، وكتابة نصوص بسيطة ومترابطة.",
      canDo: [
        "التحدث عن العمل والسفر والخطط بجمل بسيطة ومترابطة.",
        "فهم الأفكار الرئيسية في المحادثات اليومية الواضحة والعروض القصيرة.",
        "كتابة رسائل قصيرة ورسائل بريد إلكتروني عن موضوعات مألوفة.",
      ],
    },
  },
  B2: {
    en: {
      levelName: "Upper-intermediate",
      description: "You can speak fluently on a wide range of topics, follow detailed discussions at work, and give clear opinions with reasons.",
      canDo: [
        "Take an active part in meetings and give your opinion with reasons.",
        "Follow films, news and talks on familiar topics.",
        "Write clear, detailed emails and reports.",
      ],
    },
    ar: {
      levelName: "فوق المتوسط",
      description: "يمكنك التحدث بطلاقة في موضوعات كثيرة، ومتابعة النقاشات المفصلة في العمل، والتعبير عن رأيك بوضوح مع ذكر الأسباب.",
      canDo: [
        "المشاركة بفاعلية في الاجتماعات وإبداء رأيك مع ذكر الأسباب.",
        "متابعة الأفلام والأخبار والعروض في موضوعات مألوفة.",
        "كتابة رسائل بريد إلكتروني وتقارير واضحة ومفصلة.",
      ],
    },
  },
  C1: {
    en: {
      levelName: "Advanced",
      description: "You can express yourself fluently and precisely in social, academic and professional situations, and understand long, complex texts and talks.",
      canDo: [
        "Lead discussions and presentations with confidence.",
        "Understand long, complex texts and meaning that isn't said directly.",
        "Write well-organised texts on complex subjects.",
      ],
    },
    ar: {
      levelName: "متقدم",
      description: "يمكنك التعبير عن نفسك بطلاقة ودقة في المواقف الاجتماعية والدراسية والمهنية، وفهم النصوص والعروض الطويلة والمعقدة.",
      canDo: [
        "إدارة النقاشات وتقديم العروض بثقة.",
        "فهم النصوص الطويلة والمعقدة والمعاني الضمنية.",
        "كتابة نصوص جيدة التنظيم في موضوعات معقدة.",
      ],
    },
  },
  C2: {
    en: {
      levelName: "Proficient",
      description: "You can understand almost everything you hear or read, and express yourself naturally and precisely, even in complex situations.",
      canDo: [
        "Express fine differences in meaning naturally.",
        "Understand almost anything you hear or read.",
        "Summarise information from many sources and present it clearly.",
      ],
    },
    ar: {
      levelName: "متمكّن",
      description: "يمكنك فهم كل ما يُسمع أو يُقرأ تقريبًا، والتعبير عن نفسك بطبيعية ودقة حتى في المواقف المعقدة.",
      canDo: [
        "التعبير عن الفروق الدقيقة في المعنى بشكل طبيعي.",
        "فهم كل ما يُسمع أو يُقرأ تقريبًا.",
        "تلخيص المعلومات من مصادر متعددة وعرضها بوضوح.",
      ],
    },
  },
};

// Ready-made phrases the coach can tick. Each one carries both languages.
export const PHRASES = {
  strengths: [
    { id: "conversations", en: "Understands everyday conversations", ar: "فهم المحادثات اليومية" },
    { id: "vocabulary", en: "Good everyday vocabulary", ar: "مفردات يومية جيدة" },
    { id: "reading_speed", en: "Reads short texts quickly", ar: "قراءة النصوص القصيرة بسرعة" },
    { id: "pronunciation", en: "Clear pronunciation", ar: "نطق واضح" },
    { id: "confidence", en: "Speaks with confidence", ar: "التحدث بثقة" },
    { id: "grammar", en: "Accurate grammar", ar: "قواعد دقيقة" },
    { id: "writing", en: "Well-organised writing", ar: "كتابة منظمة" },
    { id: "natural_speed", en: "Follows speech at natural speed", ar: "متابعة الكلام بسرعته الطبيعية" },
  ],
  focus: [
    { id: "longer_answers", en: "Longer spoken answers, with fewer pauses", ar: "إجابات أطول في الكلام مع توقف أقل" },
    { id: "past_tenses", en: "Past tenses when telling a story", ar: "أزمنة الماضي عند حكي قصة" },
    { id: "linking", en: "Linking ideas in writing", ar: "ربط الأفكار في الكتابة" },
    { id: "fast_speech", en: "Understanding fast speech", ar: "فهم الكلام السريع" },
    { id: "work_vocabulary", en: "Work vocabulary", ar: "مفردات العمل" },
    { id: "word_stress", en: "Word stress and pronunciation", ar: "النبر والنطق" },
    { id: "questions", en: "Asking questions correctly", ar: "صياغة الأسئلة بشكل صحيح" },
    { id: "no_translating", en: "Speaking without translating first", ar: "التحدث دون الترجمة في الذهن أولًا" },
  ],
};

export function cefrOf(band) {
  return String(band || "").split(".")[0];
}

export function bandNumber(band) {
  return BANDS.indexOf(band) + 1;
}

export function nextBand(band) {
  const i = BANDS.indexOf(band);
  return i >= 0 && i < BANDS.length - 1 ? BANDS[i + 1] : null;
}

/** The wording a new report starts with for this band. Every field stays editable. */
export function defaultReportContent(band, { coachName = "" } = {}) {
  if (!BANDS.includes(band)) throw new Error(`Unknown band: ${band}`);
  const level = LEVELS[cefrOf(band)];
  const next = nextBand(band);
  const course = band === "A0" ? "Speexify General A0" : `Speexify General ${band}`;
  return {
    version: 1,
    band,
    coachName,
    skills: Object.fromEntries(SKILLS.map((skill) => [skill, band])),
    en: {
      levelName: level.en.levelName,
      description: level.en.description,
      canDo: [...level.en.canDo],
      strengths: [],
      focus: [],
      start: `${course}, Unit 01`,
      practise: "2 sessions a week + homework",
      goal: next ? `Reach ${next}` : "Keep your English at its best",
      note: "",
    },
    ar: {
      levelName: level.ar.levelName,
      description: level.ar.description,
      canDo: [...level.ar.canDo],
      strengths: [],
      focus: [],
      start: `${course}، الوحدة 01`,
      practise: "جلستان في الأسبوع مع الواجب",
      goal: next ? `الوصول إلى مستوى ${next}` : "الحفاظ على مستواك في أفضل حال",
      note: "",
    },
  };
}

const line = (max) => z.string().trim().max(max);
const list = (maxItems, maxLength) => z.array(line(maxLength)).max(maxItems).transform((items) => items.filter(Boolean));
const LangContent = z
  .object({
    levelName: line(60),
    description: line(500),
    canDo: list(5, 200),
    strengths: list(6, 120),
    focus: list(6, 120),
    start: line(120),
    practise: line(120),
    goal: line(120),
    note: line(600).default(""),
  })
  .strict();
const Band = z.enum(BANDS);

export const ReportContentSchema = z
  .object({
    version: z.literal(1).default(1),
    band: Band,
    coachName: line(80).default(""),
    skills: z.object(Object.fromEntries(SKILLS.map((skill) => [skill, Band]))).strict(),
    en: LangContent,
    ar: LangContent,
  })
  .strict();

/** The safe, stored shape of a report, or a zod error. */
export function parseReportContent(input) {
  return ReportContentSchema.safeParse(input);
}

/** What the learner and the admin page read. */
export function toReportView(report, learner) {
  if (!report) return null;
  const content = report.content || {};
  const year = new Date(report.publishedAt || report.createdAt || Date.now()).getUTCFullYear();
  return {
    id: report.id,
    number: `SPX-${year}-${String(report.id).padStart(4, "0")}`,
    status: report.status,
    band: report.band,
    bandNumber: bandNumber(report.band),
    bandCount: BANDS.length,
    nextBand: nextBand(report.band),
    learner: learner ? { id: learner.id, name: learner.name || "" } : undefined,
    content,
    publishedAt: report.publishedAt || null,
    createdAt: report.createdAt,
    updatedAt: report.updatedAt,
  };
}
