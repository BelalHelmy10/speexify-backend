import { arSessions } from "./learnerNotificationCopy.js";

const COPY = {
  en: {
    team: "The Speexify Team",
    hi: "Hi",
    bookingLearnerSubject: "Speexify — Lesson Confirmed! 🎉",
    bookingLearnerTitle: "🎉 Lesson Confirmed!",
    bookingLearnerIntro: "Great news! Your lesson has been successfully booked.",
    bookingTeacherSubject: "Speexify — New Lesson Booked",
    bookingTeacherTitle: "📅 New Lesson Booked",
    bookingTeacherIntro: "A new lesson has been scheduled with you.",
    session: "Session",
    teacher: "Teacher",
    learner: "Learner",
    learners: "Learners",
    when: "When",
    scheduledFor: "Was scheduled for",
    joinClassroom: "Join your classroom",
    joinSession: "Join your session",
    joinLinkNote: "This button takes you straight into your session, with no password. It's just for you, so please don't share it.",
    reminderStartJoin: "It's time for your session. Tap the button to join.",
    viewSession: "View Session Details",
    bookingLearnerNote: "You'll receive reminder emails before your session starts.",
    sessionUpdatedSubject: "Speexify — Session Time Updated",
    sessionUpdatedTitle: "🕒 Session Time Updated",
    sessionUpdatedLearnerIntro: "The time of your session has been updated.",
    sessionUpdatedTeacherIntro: "The time of a session on your schedule has been updated.",
    previousTime: "Previous time",
    newTime: "New time",
    sessionUpdatedNote: "Please use the new time below. Your session details remain unchanged.",
    canceledSubject: "Speexify — Session Canceled",
    canceledTitle: "❌ Session Canceled",
    canceledIntro: "Unfortunately, your session has been canceled.",
    refund: "✅ Your credit has been refunded.",
    canceledLearnerNote: "We apologize for any inconvenience. You can book a new session anytime from your dashboard.",
    canceledTeacherIntro: "A session has been canceled",
    canceledTeacherNote: "Your schedule has been updated automatically.",
    byAdmin: "by an administrator",
    byLearner: "by the learner",
    feedbackSubject: (teacher) => `Speexify — ${teacher} left you feedback! 💬`,
    feedbackTitle: "💬 New Feedback Received!",
    feedbackIntro: (teacher, session) => `${teacher} has left feedback for your session “${session}”.`,
    messageFrom: (teacher) => `Message from ${teacher}:`,
    viewDashboard: "View in Dashboard",
    feedbackNote: "Log in and go to your past sessions to view the full feedback.",
    openLessonRecap: "Open your lesson recap",
    lessonRecapNote: "Your recap has the corrections from the lesson, practice made from them, and any homework.",
    feedbackTip: "💡 Reviewing feedback helps you track your progress and prepare for future sessions.",
    homeworkAssignedSubject: (teacher) => `Speexify: new homework from ${teacher} 📝`,
    homeworkAssignedTitle: "📝 You have new homework",
    homeworkAssignedIntro: (teacher, title) => `${teacher} assigned you “${title}”. You can do it on the platform, and it saves as you go.`,
    homeworkDue: (date) => `Due: ${date}`,
    homeworkOpen: "Open my homework",
    homeworkAssignedNote: "You can stop at any time and continue later from your phone or computer.",
    homeworkSubmittedSubject: (learner) => `Speexify: ${learner} submitted homework ✅`,
    homeworkSubmittedTitle: "✅ Homework submitted",
    homeworkSubmittedIntro: (learner, title) => `${learner} submitted “${title}”. It is ready for your review.`,
    homeworkReview: "Review homework",
    chatMessageSubject: (sender) => `Speexify: new message from ${sender}`,
    chatMessageTitle: "💬 New message",
    chatMessageIntro: (sender) => `${sender} sent you a message on Speexify.`,
    chatMessageReply: "Read and reply",
    homeworkReviewedSubject: (teacher) => `Speexify: ${teacher} reviewed your homework 💬`,
    homeworkReviewedTitle: "💬 Your homework has been reviewed",
    homeworkReviewedIntro: (teacher, title) => `${teacher} reviewed “${title}” and left you comments.`,
    homeworkSeeComments: "See the comments",
    placementReportSubject: (band) => `Speexify: your placement report is ready (${band})`,
    placementReportTitle: "Your placement report is ready",
    placementReportIntro: (band) => `Your coach has published your placement report. Your Speexify level is ${band}.`,
    placementReportBody: "It shows your skills, what you can do now, and your learning path. You can download it in English or Arabic.",
    placementReportButton: "See my report",
    reminderTitle: { "24h": "Session reminder (tomorrow)", "6h": "Session reminder (today)", "1h": "Session starting in one hour", "30m": "Session starting in 30 minutes", "15m": "Session starting in 15 minutes", start: "Your session starts now" },
    reminderSubject: (title) => `Speexify — ${title}`,
    reminderLearnerIntro: (time) => `Your session is coming up in ${time}!`,
    reminderReady: "⚡ Your session starts very soon. Please be ready!",
    reminderPrepare: "💡 Make sure to prepare any questions or materials before the session.",
    startSession: "Start Session",
    confirmSubject: "Confirm your Speexify email",
    confirmTitle: "Confirm your email",
    confirmIntro: (name) => `Welcome to Speexify${name ? `, ${name}` : ""}! Your account is ready.`,
    confirmBody: "Tap the button below to confirm this is your email, so your session reminders and receipts reach you.",
    confirmButton: "Confirm my email",
    confirmIgnore: "If you didn’t create a Speexify account, you can ignore this email.",
    resetSubject: "Your Speexify password reset code",
    resetIntro: "Use this code to reset your password:",
    codeExpiry: "This code expires in 10 minutes.",
  },
  ar: {
    team: "فريق Speexify",
    hi: "مرحبًا",
    bookingLearnerSubject: "Speexify — تم تأكيد الجلسة! 🎉",
    bookingLearnerTitle: "🎉 تم تأكيد الجلسة!",
    bookingLearnerIntro: "خبر رائع! تم حجز جلستك بنجاح.",
    bookingTeacherSubject: "Speexify — تم حجز جلسة جديدة",
    bookingTeacherTitle: "📅 تم حجز جلسة جديدة",
    bookingTeacherIntro: "تم جدولة جلسة جديدة معك.",
    session: "الجلسة",
    teacher: "المدرب",
    learner: "المتعلم",
    learners: "المتعلمون",
    when: "الموعد",
    scheduledFor: "كان موعدها",
    joinClassroom: "ادخل إلى الفصل",
    joinSession: "ادخل الجلسة",
    joinLinkNote: "هذا الزر يُدخلك الجلسة مباشرة، بدون كلمة سر. الرابط خاص بك، فلا تشاركه مع أحد.",
    reminderStartJoin: "حان موعد جلستك. اضغط على الزر للدخول.",
    viewSession: "عرض تفاصيل الجلسة",
    bookingLearnerNote: "ستصلك رسائل تذكير قبل بدء الجلسة.",
    sessionUpdatedSubject: "Speexify — تم تحديث موعد الجلسة",
    sessionUpdatedTitle: "🕒 تم تحديث موعد الجلسة",
    sessionUpdatedLearnerIntro: "تم تحديث موعد جلستك.",
    sessionUpdatedTeacherIntro: "تم تحديث موعد جلسة في جدولك.",
    previousTime: "الموعد السابق",
    newTime: "الموعد الجديد",
    sessionUpdatedNote: "يرجى اعتماد الموعد الجديد أدناه. تفاصيل الجلسة الأخرى لم تتغير.",
    canceledSubject: "Speexify — تم إلغاء الجلسة",
    canceledTitle: "❌ تم إلغاء الجلسة",
    canceledIntro: "للأسف، تم إلغاء جلستك.",
    refund: "✅ تمت إعادة الرصيد إلى حسابك.",
    canceledLearnerNote: "نعتذر عن أي إزعاج. يمكنك حجز جلسة جديدة من لوحة التحكم في أي وقت.",
    canceledTeacherIntro: "تم إلغاء جلسة",
    canceledTeacherNote: "تم تحديث جدولك تلقائيًا.",
    byAdmin: "بواسطة الإدارة",
    byLearner: "بواسطة المتعلم",
    feedbackSubject: (teacher) => `Speexify — ${teacher} أرسل لك ملاحظات! 💬`,
    feedbackTitle: "💬 وصلتك ملاحظات جديدة!",
    feedbackIntro: (teacher, session) => `${teacher} أرسل ملاحظات عن جلستك “${session}”.`,
    messageFrom: (teacher) => `رسالة من ${teacher}:`,
    viewDashboard: "عرضها في لوحة التحكم",
    feedbackNote: "سجّل الدخول وافتح جلساتك السابقة لعرض الملاحظات كاملة.",
    openLessonRecap: "افتح ملخص الجلسة",
    lessonRecapNote: "ستجد في الملخص تصحيحات الجلسة، وتمارين مبنية عليها، والواجب إن وُجد.",
    feedbackTip: "💡 مراجعة الملاحظات تساعدك على متابعة تقدمك والاستعداد للجلسات القادمة.",
    homeworkAssignedSubject: (teacher) => `Speexify: واجب جديد من ${teacher} 📝`,
    homeworkAssignedTitle: "📝 لديك واجب جديد",
    homeworkAssignedIntro: (teacher, title) => `أرسل لك ${teacher} واجب “${title}”. يمكنك حله على المنصة، ويُحفظ تلقائيًا أثناء الحل.`,
    homeworkDue: (date) => `آخر موعد للتسليم: ${date}`,
    homeworkOpen: "افتح الواجب",
    homeworkAssignedNote: "يمكنك التوقف في أي وقت وإكمال الحل لاحقًا من هاتفك أو حاسوبك.",
    homeworkSubmittedSubject: (learner) => `Speexify: سلّم ${learner} الواجب ✅`,
    homeworkSubmittedTitle: "✅ تم تسليم الواجب",
    homeworkSubmittedIntro: (learner, title) => `سلّم ${learner} واجب “${title}”، وهو جاهز لمراجعتك.`,
    homeworkReview: "راجع الواجب",
    chatMessageSubject: (sender) => `Speexify: رسالة جديدة من ${sender}`,
    chatMessageTitle: "💬 رسالة جديدة",
    chatMessageIntro: (sender) => `أرسل لك ${sender} رسالة على Speexify.`,
    chatMessageReply: "اقرأ وردّ",
    homeworkReviewedSubject: (teacher) => `Speexify: راجع ${teacher} واجبك 💬`,
    homeworkReviewedTitle: "💬 تمت مراجعة واجبك",
    homeworkReviewedIntro: (teacher, title) => `راجع ${teacher} واجب “${title}” وترك لك تعليقات.`,
    homeworkSeeComments: "اطّلع على التعليقات",
    // No English in these lines: mixing the two can scramble right-to-left
    // text. The level gets its own line instead.
    placementReportSubject: "تقرير تحديد مستواك جاهز",
    placementReportTitle: "تقرير تحديد مستواك جاهز",
    placementReportIntro: "نشر مدرّبك تقرير تحديد مستواك. مستواك الآن:",
    placementReportBody: "يعرض التقرير مهاراتك، وما يمكنك فعله الآن، وخطتك للتعلّم. ويمكنك تحميله بالعربية أو بالإنجليزية.",
    placementReportButton: "عرض التقرير",
    reminderTitle: { "24h": "تذكير بالجلسة (غدًا)", "6h": "تذكير بالجلسة (اليوم)", "1h": "جلستك تبدأ بعد ساعة", "30m": "جلستك تبدأ بعد 30 دقيقة", "15m": "جلستك تبدأ بعد 15 دقيقة", start: "حان موعد جلستك الآن" },
    reminderSubject: (title) => `Speexify — ${title}`,
    reminderLearnerIntro: (time) => `موعد جلستك سيبدأ خلال ${time}!`,
    reminderReady: "⚡ ستبدأ جلستك قريبًا جدًا. كن مستعدًا!",
    reminderPrepare: "💡 جهّز أي أسئلة أو مواد تحتاجها قبل الجلسة.",
    startSession: "ابدأ الجلسة",
    confirmSubject: "أكّد بريدك الإلكتروني على Speexify",
    confirmTitle: "أكّد بريدك الإلكتروني",
    confirmIntro: (name) => `أهلًا بك في Speexify${name ? ` يا ${name}` : ""}! حسابك جاهز.`,
    confirmBody: "اضغط على الزر بالأسفل لتأكيد بريدك الإلكتروني، حتى تصلك تذكيرات الجلسات والإيصالات.",
    confirmButton: "تأكيد بريدي",
    confirmIgnore: "إذا لم تنشئ حسابًا على Speexify، تجاهل هذه الرسالة.",
    resetSubject: "رمز إعادة تعيين كلمة مرور Speexify",
    resetIntro: "استخدم هذا الرمز لإعادة تعيين كلمة المرور:",
    codeExpiry: "ينتهي هذا الرمز خلال 10 دقائق.",
  },
};

const FALLBACK_EMAIL_TIMEZONE = "Africa/Cairo";

function resolveEmailTimeZone(timeZone) {
  const candidate = String(timeZone || "").trim() || FALLBACK_EMAIL_TIMEZONE;

  try {
    Intl.DateTimeFormat("en-US", { timeZone: candidate }).format(new Date());
    return candidate;
  } catch {
    return FALLBACK_EMAIL_TIMEZONE;
  }
}

function formatEmailTimeZoneOffset(date, timeZone) {
  const value = new Intl.DateTimeFormat("en-US", {
    timeZone,
    timeZoneName: "shortOffset",
  })
    .formatToParts(date)
    .find((part) => part.type === "timeZoneName")?.value;

  if (!value || value === "GMT") return "UTC+00:00";

  const match = value.match(/^GMT([+-])(\d{1,2})(?::(\d{2}))?$/);
  if (!match) return value.replace(/^GMT/, "UTC");

  const [, sign, hours, minutes = "00"] = match;
  return `UTC${sign}${hours.padStart(2, "0")}:${minutes}`;
}

export function normalizeEmailLocale(value) {
  return String(value || "").toLowerCase().startsWith("ar") ? "ar" : "en";
}

export function emailCopy(locale, key, ...args) {
  const value = COPY[normalizeEmailLocale(locale)][key];
  return typeof value === "function" ? value(...args) : value ?? key;
}

export function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function safeHref(value) {
  const url = String(value || "");
  return /^https?:\/\//i.test(url) ? escapeHtml(url) : "";
}

export function formatEmailDate(date, timeZone, locale) {
  try {
    const instant = new Date(date);
    const resolvedTimeZone = resolveEmailTimeZone(timeZone);
    const formatted = new Intl.DateTimeFormat(normalizeEmailLocale(locale) === "ar" ? "ar-EG" : "en-US", {
      timeZone: resolvedTimeZone,
      weekday: "short",
      year: "numeric",
      month: "short",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    }).format(instant);
    const offset = formatEmailTimeZoneOffset(instant, resolvedTimeZone);

    // Email clients and provider dashboards commonly display transport
    // timestamps in UTC. Keep the session time unambiguous in the message
    // body by stating both the recipient's IANA zone and its offset at the
    // scheduled instant (which also handles daylight-saving changes).
    return `${formatted} [${resolvedTimeZone}, ${offset}]`;
  } catch {
    return new Date(date).toISOString();
  }
}

export function formatEmailTimeUntil(startAt, locale = "en") {
  const diffMs = new Date(startAt).getTime() - Date.now();
  const diffHours = Math.floor(diffMs / (1000 * 60 * 60));
  const diffMinutes = Math.max(0, Math.floor((diffMs % (1000 * 60 * 60)) / 60000));
  const l = normalizeEmailLocale(locale);
  if (diffHours > 24) {
    const count = Math.floor(diffHours / 24);
    return l === "ar" ? `${count} ${count === 1 ? "يوم" : "أيام"}` : `${count} day${count === 1 ? "" : "s"}`;
  }
  if (diffHours > 0) return l === "ar" ? `${diffHours} ${diffHours === 1 ? "ساعة" : "ساعات"}` : `${diffHours} hour${diffHours === 1 ? "" : "s"}`;
  return l === "ar" ? `${diffMinutes} ${diffMinutes === 1 ? "دقيقة" : "دقائق"}` : `${diffMinutes} minute${diffMinutes === 1 ? "" : "s"}`;
}

export function withEmailDirection(html, locale = "en") {
  const lang = normalizeEmailLocale(locale);
  if (/\blang=["']/.test(String(html))) return String(html);
  return `<div lang="${lang}" dir="${lang === "ar" ? "rtl" : "ltr"}"
    style="font-family:Arial,sans-serif;line-height:1.6;max-width:600px;margin:0 auto;text-align:${lang === "ar" ? "right" : "left"};">${html}</div>`;
}

function layout(locale, title, body, color = "#1a1a1a") {
  return withEmailDirection(`
    <h2 style="color:${color};">${title}</h2>
    ${body}
    <p style="margin-top:30px;">— ${emailCopy(locale, "team")}</p>
  `, locale);
}

// Learners receive one email with independent reading directions and links
// for each language, regardless of their saved website language.
export function bilingualLearnerEmail(render) {
  const arabic = render("ar");
  const english = render("en");
  return {
    subject: `${arabic.subject} | ${english.subject.replace(/^Speexify\s*[—:]\s*/, "")}`,
    html: `${arabic.html}<hr style="border:0;border-top:1px solid #e2e8f0;max-width:600px;margin:32px auto;" />${english.html}`,
  };
}

// Sent right after sign-up. The account already works; the link only marks
// the email as confirmed so the dashboard reminder goes away.
export function confirmEmailLinkEmail({ url, name = "", locale = "en" }) {
  const l = normalizeEmailLocale(locale);
  const href = safeHref(url);
  return {
    subject: emailCopy(l, "confirmSubject"),
    html: layout(l, emailCopy(l, "confirmTitle"), `
      <p>${emailCopy(l, "confirmIntro", escapeHtml(String(name || "").trim().split(/\s+/)[0] || ""))}</p>
      <p>${emailCopy(l, "confirmBody")}</p>
      ${href ? `<p><a href="${href}" style="display:inline-block;padding:12px 24px;background:#f25c2e;color:#fff;text-decoration:none;border-radius:8px;font-weight:700;">${emailCopy(l, "confirmButton")}</a></p>
      <p style="color:#666;font-size:13px;direction:ltr;word-break:break-all;">${href}</p>` : ""}
      <p style="color:#666;font-size:14px;margin-top:24px;">${emailCopy(l, "confirmIgnore")}</p>
    `),
  };
}

/**
 * Internal admin alert for a newly created learner account.
 * Keep this separate from learner-facing copy so registration delivery is
 * explicit, auditable, and safe to send to the configured admin mailbox.
 */
export function adminNewRegistrationEmail({ user, source = "email", adminUrl }) {
  const name = user?.name || "New learner";
  const subjectName = String(name).replace(/[\r\n]+/g, " ").slice(0, 120);
  const profileUrl = safeHref(adminUrl);
  const joinedAt = formatEmailDate(
    user?.createdAt || new Date(),
    user?.timezone,
    "en"
  );
  const consent = user?.marketingPhoneConsentAt ? "Granted" : "Not granted";
  const rows = [
    ["Name", name],
    ["Email", user?.email || "Not provided"],
    ["Phone", user?.phone || "Not provided"],
    ["Registration source", source === "google" ? "Google sign-in" : "Email registration"],
    ["Joined", joinedAt],
    ["Language", user?.language || "en"],
    ["Timezone", user?.timezone || "Not set"],
    ["Marketing phone consent", consent],
  ];

  return {
    subject: `Speexify — New learner joined: ${subjectName}`,
    html: layout("en", "New learner joined Speexify", `
      <p>A new learner account was created on Speexify.</p>
      <div style="background:#fff7f2;border:1px solid #ffd8c7;border-radius:16px;padding:20px;margin:20px 0;">
        ${rows
          .map(
            ([label, value]) => `
              <p style="margin:0 0 10px;"><strong style="color:#0d1b2a;">${escapeHtml(label)}:</strong> ${escapeHtml(value)}</p>
            `
          )
          .join("")}
      </div>
      ${profileUrl ? `<p><a href="${profileUrl}" style="display:inline-block;background:#f25c2e;color:#ffffff;text-decoration:none;padding:12px 18px;border-radius:10px;font-weight:700;">View learner profile</a></p>` : ""}
    `, "#f25c2e"),
  };
}

export function passwordResetEmail({ code, locale = "en" }) {
  return {
    subject: emailCopy(locale, "resetSubject"),
    html: layout(locale, emailCopy(locale, "resetSubject"), `
      <p>${emailCopy(locale, "resetIntro")}</p>
      <p style="font-size:20px;font-weight:700;letter-spacing:2px;direction:ltr;">${escapeHtml(code)}</p>
      <p>${emailCopy(locale, "codeExpiry")}</p>
    `),
  };
}

export function bookingLearnerEmail({ name, sessionTitle, teacherName, when, joinUrl, joinLink, sessionId, meetUrl, locale }) {
  const l = normalizeEmailLocale(locale);
  return {
    subject: emailCopy(l, "bookingLearnerSubject"),
    html: layout(l, emailCopy(l, "bookingLearnerTitle"), `
      <p>${emailCopy(l, "hi")}${name ? ` ${escapeHtml(name)}` : ""},</p>
      <p>${emailCopy(l, "bookingLearnerIntro")}</p>
      <div style="background:#f8f9fa;border-radius:12px;padding:20px;margin:20px 0;">
        <p><strong>📚 ${emailCopy(l, "session")}:</strong> ${escapeHtml(sessionTitle)}</p>
        <p><strong>👨‍🏫 ${emailCopy(l, "teacher")}:</strong> ${escapeHtml(teacherName)}</p>
        <p><strong>📅 ${emailCopy(l, "when")}:</strong> ${escapeHtml(when)}</p>
      </div>
      ${joinLink ? joinLinkButton(joinLink, l) : sessionId ? emailButton(sessionDetailsUrl(sessionId, l), emailCopy(l, "viewSession")) : safeHref(joinUrl) ? emailButton(joinUrl, emailCopy(l, "joinClassroom")) : ""}
      ${meetUrl ? meetBlock(meetUrl, l, "learner") : ""}
      <p style="color:#666;font-size:14px;margin-top:30px;">${emailCopy(l, "bookingLearnerNote")}</p>
    `),
  };
}

export function bookingTeacherEmail({ name, sessionTitle, learnerNames, learnerCount, when, joinUrl, meetUrl, locale }) {
  const l = normalizeEmailLocale(locale);
  return {
    subject: emailCopy(l, "bookingTeacherSubject"),
    html: layout(l, emailCopy(l, "bookingTeacherTitle"), `
      <p>${emailCopy(l, "hi")}${name ? ` ${escapeHtml(name)}` : ""},</p>
      <p>${emailCopy(l, "bookingTeacherIntro")}</p>
      <div style="background:#f8f9fa;border-radius:12px;padding:20px;margin:20px 0;">
        <p><strong>📚 ${emailCopy(l, "session")}:</strong> ${escapeHtml(sessionTitle)}</p>
        <p><strong>👨‍🎓 ${learnerCount > 1 ? emailCopy(l, "learners") : emailCopy(l, "learner")}:</strong> ${escapeHtml(learnerNames)}</p>
        <p><strong>📅 ${emailCopy(l, "when")}:</strong> ${escapeHtml(when)}</p>
      </div>
      ${safeHref(joinUrl) ? `<p><a href="${safeHref(joinUrl)}" style="display:inline-block;padding:12px 24px;background:#0066ff;color:#fff;text-decoration:none;border-radius:8px;font-weight:600;">${emailCopy(l, "viewSession")}</a></p>` : ""}
      ${meetUrl ? meetBlock(meetUrl, l, "teacher") : ""}
    `),
  };
}

export function sessionUpdatedLearnerEmail({
  name,
  sessionTitle,
  teacherName,
  previousWhen,
  when,
  joinUrl,
  joinLink,
  sessionId,
  locale,
}) {
  const l = normalizeEmailLocale(locale);
  return {
    subject: emailCopy(l, "sessionUpdatedSubject"),
    html: layout(l, emailCopy(l, "sessionUpdatedTitle"), `
      <p>${emailCopy(l, "hi")}${name ? ` ${escapeHtml(name)}` : ""},</p>
      <p>${emailCopy(l, "sessionUpdatedLearnerIntro")}</p>
      <div style="background:#fff7ed;border-radius:12px;padding:20px;margin:20px 0;border-left:4px solid #f97316;">
        <p><strong>📚 ${emailCopy(l, "session")}:</strong> ${escapeHtml(sessionTitle)}</p>
        <p><strong>👨‍🏫 ${emailCopy(l, "teacher")}:</strong> ${escapeHtml(teacherName)}</p>
        <p style="color:#64748b;"><strong>${emailCopy(l, "previousTime")}:</strong> ${escapeHtml(previousWhen)}</p>
        <p style="color:#c2410c;font-weight:700;"><strong>📅 ${emailCopy(l, "newTime")}:</strong> ${escapeHtml(when)}</p>
      </div>
      ${joinLink ? joinLinkButton(joinLink, l) : sessionId ? emailButton(sessionDetailsUrl(sessionId, l), emailCopy(l, "viewSession")) : safeHref(joinUrl) ? emailButton(joinUrl, emailCopy(l, "joinClassroom")) : ""}
      <p style="color:#64748b;font-size:14px;margin-top:30px;">${emailCopy(l, "sessionUpdatedNote")}</p>
    `, "#c2410c"),
  };
}

export function sessionUpdatedTeacherEmail({
  name,
  sessionTitle,
  learnerNames,
  learnerCount,
  previousWhen,
  when,
  joinUrl,
  locale,
}) {
  const l = normalizeEmailLocale(locale);
  return {
    subject: emailCopy(l, "sessionUpdatedSubject"),
    html: layout(l, emailCopy(l, "sessionUpdatedTitle"), `
      <p>${emailCopy(l, "hi")}${name ? ` ${escapeHtml(name)}` : ""},</p>
      <p>${emailCopy(l, "sessionUpdatedTeacherIntro")}</p>
      <div style="background:#fff7ed;border-radius:12px;padding:20px;margin:20px 0;border-left:4px solid #f97316;">
        <p><strong>📚 ${emailCopy(l, "session")}:</strong> ${escapeHtml(sessionTitle)}</p>
        <p><strong>👨‍🎓 ${learnerCount > 1 ? emailCopy(l, "learners") : emailCopy(l, "learner")}:</strong> ${escapeHtml(learnerNames)}</p>
        <p style="color:#64748b;"><strong>${emailCopy(l, "previousTime")}:</strong> ${escapeHtml(previousWhen)}</p>
        <p style="color:#c2410c;font-weight:700;"><strong>📅 ${emailCopy(l, "newTime")}:</strong> ${escapeHtml(when)}</p>
      </div>
      ${safeHref(joinUrl) ? `<p><a href="${safeHref(joinUrl)}" style="display:inline-block;padding:12px 24px;background:#0066ff;color:#fff;text-decoration:none;border-radius:8px;font-weight:600;">${emailCopy(l, "viewSession")}</a></p>` : ""}
      <p style="color:#64748b;font-size:14px;margin-top:30px;">${emailCopy(l, "sessionUpdatedNote")}</p>
    `, "#c2410c"),
  };
}

export function cancellationLearnerEmail({ name, sessionTitle, when, refunded, sessionId, locale }) {
  const l = normalizeEmailLocale(locale);
  return {
    subject: emailCopy(l, "canceledSubject"),
    html: layout(l, emailCopy(l, "canceledTitle"), `
      <p>${emailCopy(l, "hi")}${name ? ` ${escapeHtml(name)}` : ""},</p>
      <p>${emailCopy(l, "canceledIntro")}</p>
      <div style="background:#fef2f2;border-radius:12px;padding:20px;margin:20px 0;border-left:4px solid #dc2626;">
        <p><strong>📚 ${emailCopy(l, "session")}:</strong> ${escapeHtml(sessionTitle)}</p>
        <p><strong>📅 ${emailCopy(l, "scheduledFor")}:</strong> ${escapeHtml(when)}</p>
      </div>
      ${refunded ? `<p style="color:#22c55e;font-weight:600;">${emailCopy(l, "refund")}</p>` : ""}
      ${sessionId ? emailButton(sessionDetailsUrl(sessionId, l), emailCopy(l, "viewSession")) : ""}
      <p>${emailCopy(l, "canceledLearnerNote")}</p>
    `, "#dc2626"),
  };
}

export function cancellationTeacherEmail({ name, sessionTitle, learnerNames, when, cancelInfo, locale }) {
  const l = normalizeEmailLocale(locale);
  return {
    subject: emailCopy(l, "canceledSubject"),
    html: layout(l, `📅 ${emailCopy(l, "canceledTitle").replace(/^❌\s*/, "")}`, `
      <p>${emailCopy(l, "hi")}${name ? ` ${escapeHtml(name)}` : ""},</p>
      <p>${emailCopy(l, "canceledTeacherIntro")}${cancelInfo ? ` ${escapeHtml(cancelInfo)}` : ""}.</p>
      <div style="background:#fef2f2;border-radius:12px;padding:20px;margin:20px 0;border-left:4px solid #dc2626;">
        <p><strong>📚 ${emailCopy(l, "session")}:</strong> ${escapeHtml(sessionTitle)}</p>
        <p><strong>👨‍🎓 ${emailCopy(l, "learners")}:</strong> ${escapeHtml(learnerNames)}</p>
        <p><strong>📅 ${emailCopy(l, "scheduledFor")}:</strong> ${escapeHtml(when)}</p>
      </div>
      <p>${emailCopy(l, "canceledTeacherNote")}</p>
    `, "#dc2626"),
  };
}

// The learner-facing site, as the order emails use it.
export function siteUrl() {
  return String(process.env.FRONTEND_URL || "https://speexify.com").replace(/\/+$/, "");
}

export function sessionDetailsUrl(sessionId, locale) {
  const prefix = normalizeEmailLocale(locale) === "ar" ? "/ar" : "";
  return `${siteUrl()}${prefix}/dashboard/sessions/${encodeURIComponent(sessionId)}`;
}

// The lesson page is where the learner reads the report, practises it and
// opens the homework, so the email links there.
export function lessonRecapUrl(sessionId, locale) {
  const prefix = normalizeEmailLocale(locale) === "ar" ? "/ar" : "";
  return sessionId
    ? `${siteUrl()}${prefix}/dashboard/sessions/${encodeURIComponent(sessionId)}#lesson`
    : `${siteUrl()}${prefix}/dashboard`;
}

export function feedbackEmail({ name, teacherName, sessionTitle, messagePreview, sessionId, locale }) {
  const l = normalizeEmailLocale(locale);
  return {
    subject: emailCopy(l, "feedbackSubject", teacherName),
    html: layout(l, emailCopy(l, "feedbackTitle"), `
      <p>${emailCopy(l, "hi")}${name ? ` ${escapeHtml(name)}` : ""},</p>
      <p>${escapeHtml(emailCopy(l, "feedbackIntro", teacherName, sessionTitle))}</p>
      ${messagePreview ? `<div style="background:#f0fdf4;border-left:4px solid #22c55e;border-radius:8px;padding:16px;margin:20px 0;"><p style="font-weight:600;color:#166534;">${escapeHtml(emailCopy(l, "messageFrom", teacherName))}</p><p dir="auto" style="font-style:italic;">“${escapeHtml(messagePreview)}”</p></div>` : ""}
      ${emailButton(lessonRecapUrl(sessionId, l), emailCopy(l, "openLessonRecap"))}
      <p style="color:#64748b;font-size:13px;">${emailCopy(l, "lessonRecapNote")}</p>
      <p style="color:#64748b;font-size:13px;">${emailCopy(l, "feedbackTip")}</p>
    `),
  };
}

const homeworkUrl = (locale = "en") => `${siteUrl()}${normalizeEmailLocale(locale) === "ar" ? "/ar" : ""}/dashboard/homework`;

function emailButton(href, label) {
  const url = safeHref(href);
  return url ? `<p><a href="${url}" style="display:inline-block;padding:14px 28px;background:#f25c2e;color:#fff;text-decoration:none;border-radius:10px;font-weight:700;">${escapeHtml(label)}</a></p>` : "";
}

// A free session's one-tap join link (see trialJoinLinks.js): no sign-in.
function joinLinkButton(href, locale) {
  const button = emailButton(href, emailCopy(locale, "joinSession"));
  return button ? `${button}<p style="color:#64748b;font-size:13px;">${escapeHtml(emailCopy(locale, "joinLinkNote"))}</p>` : "";
}

export function homeworkAssignedEmail({ name, teacherName, title, dueLabel, note, assignmentId, locale }) {
  const l = normalizeEmailLocale(locale);
  return {
    subject: emailCopy(l, "homeworkAssignedSubject", teacherName),
    html: layout(l, emailCopy(l, "homeworkAssignedTitle"), `
      <p>${emailCopy(l, "hi")}${name ? ` ${escapeHtml(name)}` : ""},</p>
      <p>${escapeHtml(emailCopy(l, "homeworkAssignedIntro", teacherName, title))}</p>
      ${dueLabel ? `<p><strong>${escapeHtml(emailCopy(l, "homeworkDue", dueLabel))}</strong></p>` : ""}
      ${note ? `<div style="background:#fdf0eb;border-left:4px solid #f25c2e;border-radius:8px;padding:16px;margin:20px 0;"><p style="font-weight:600;color:#c2431b;">${escapeHtml(emailCopy(l, "messageFrom", teacherName))}</p><p dir="auto" style="font-style:italic;">“${escapeHtml(note)}”</p></div>` : ""}
      ${emailButton(`${homeworkUrl(l)}/${encodeURIComponent(assignmentId)}`, emailCopy(l, "homeworkOpen"))}
      <p style="color:#64748b;font-size:13px;">${emailCopy(l, "homeworkAssignedNote")}</p>
    `),
  };
}

export function homeworkSubmittedEmail({ name, learnerName, title, assignmentId, locale }) {
  const l = normalizeEmailLocale(locale);
  return {
    subject: emailCopy(l, "homeworkSubmittedSubject", learnerName),
    html: layout(l, emailCopy(l, "homeworkSubmittedTitle"), `
      <p>${emailCopy(l, "hi")}${name ? ` ${escapeHtml(name)}` : ""},</p>
      <p>${escapeHtml(emailCopy(l, "homeworkSubmittedIntro", learnerName, title))}</p>
      ${emailButton(`${homeworkUrl()}/${encodeURIComponent(assignmentId)}`, emailCopy(l, "homeworkReview"))}
    `),
  };
}

// Trainer–learner messages: the page with the conversation open.
export function chatMessagesUrl(conversationId, locale) {
  const prefix = normalizeEmailLocale(locale) === "ar" ? "/ar" : "";
  return `${siteUrl()}${prefix}/dashboard/messages?c=${encodeURIComponent(conversationId)}`;
}

// A message waited unread for a while: who wrote, the start of it, and a link.
export function chatMessageEmail({ name, senderName, preview, conversationId, locale }) {
  const l = normalizeEmailLocale(locale);
  return {
    subject: emailCopy(l, "chatMessageSubject", senderName),
    html: layout(l, emailCopy(l, "chatMessageTitle"), `
      <p>${emailCopy(l, "hi")}${name ? ` ${escapeHtml(name)}` : ""},</p>
      <p>${escapeHtml(emailCopy(l, "chatMessageIntro", senderName))}</p>
      ${preview ? `<div style="background:#fdf0eb;border-left:4px solid #f25c2e;border-radius:8px;padding:16px;margin:20px 0;"><p dir="auto" style="font-style:italic;white-space:pre-line;">“${escapeHtml(preview)}”</p></div>` : ""}
      ${emailButton(chatMessagesUrl(conversationId, l), emailCopy(l, "chatMessageReply"))}
    `),
  };
}

export function homeworkReviewedEmail({ name, teacherName, title, overall, assignmentId, locale }) {
  const l = normalizeEmailLocale(locale);
  return {
    subject: emailCopy(l, "homeworkReviewedSubject", teacherName),
    html: layout(l, emailCopy(l, "homeworkReviewedTitle"), `
      <p>${emailCopy(l, "hi")}${name ? ` ${escapeHtml(name)}` : ""},</p>
      <p>${escapeHtml(emailCopy(l, "homeworkReviewedIntro", teacherName, title))}</p>
      ${overall ? `<div style="background:#e7f3f1;border-left:4px solid #0f766e;border-radius:8px;padding:16px;margin:20px 0;"><p style="font-weight:600;color:#0f766e;">${escapeHtml(emailCopy(l, "messageFrom", teacherName))}</p><p dir="auto" style="font-style:italic;">“${escapeHtml(overall)}”</p></div>` : ""}
      ${emailButton(`${homeworkUrl(l)}/${encodeURIComponent(assignmentId)}`, emailCopy(l, "homeworkSeeComments"))}
    `),
  };
}

function formatAmount(amountCents, currency, locale) {
  const amount = Number(amountCents || 0) / 100;
  const code = String(currency || "EGP").toUpperCase();
  try {
    return new Intl.NumberFormat(locale === "ar" ? "ar-EG" : "en", { style: "currency", currency: code }).format(amount);
  } catch {
    return `${amount.toFixed(2)} ${code}`;
  }
}

/** Payment confirmed, for the learner. The Arabic leaves the plan's
 * (usually English) name out, so no Arabic line mixes scripts. */
export function paymentReceiptEmail({ name, packageTitle, amountCents, currency, sessions, locale }) {
  const l = normalizeEmailLocale(locale);
  const ar = l === "ar";
  const first = String(name || "").trim().split(/\s+/)[0] || "";
  const amount = escapeHtml(formatAmount(amountCents, currency, l));
  const n = Number.isInteger(Number(sessions)) && Number(sessions) > 0 ? Number(sessions) : null;
  const title = ar ? "الدفع اتأكد" : "Payment confirmed";
  const intro = ar
    ? `وصلنا دفعك بقيمة <bdi>${amount}</bdi>، وباقتك اتفعّلت${n ? ` وفيها ${arSessions(n)}` : ""}.`
    : `Your payment of <strong>${amount}</strong> was confirmed. <strong>${escapeHtml(packageTitle || "Your plan")}</strong> is now active${n ? ` with ${n === 1 ? "1 session" : `${n} sessions`}` : ""}.`;
  return {
    subject: `Speexify — ${title}`,
    html: layout(l, title, `
      <p>${ar ? "أهلًا" : "Hi"}${first ? ` <bdi>${escapeHtml(first)}</bdi>` : ""}${ar ? "،" : ","}</p>
      <p>${intro}</p>
      ${emailButton(`${siteUrl()}${ar ? "/ar" : ""}/dashboard`, ar ? "احجز أول جلسة" : "Book your first session")}
    `),
  };
}

export function placementReportUrl(locale) {
  const prefix = normalizeEmailLocale(locale) === "ar" ? "/ar" : "";
  return `${siteUrl()}${prefix}/dashboard/level`;
}

export function placementReportEmail({ name, band, locale }) {
  const l = normalizeEmailLocale(locale);
  return {
    subject: emailCopy(l, "placementReportSubject", band),
    html: layout(l, emailCopy(l, "placementReportTitle"), `
      <p>${emailCopy(l, "hi")}${name ? ` <bdi>${escapeHtml(name)}</bdi>` : ""}${l === "ar" ? "،" : ","}</p>
      <p>${escapeHtml(emailCopy(l, "placementReportIntro", band))}</p>
      ${l === "ar" ? `<p style="font-size:28px;font-weight:700;color:#f25c2e;margin:0 0 16px;">${escapeHtml(band)}</p>` : ""}
      <p>${escapeHtml(emailCopy(l, "placementReportBody"))}</p>
      ${emailButton(placementReportUrl(l), emailCopy(l, "placementReportButton"))}
    `),
  };
}

/**
 * The coach's Google Meet link, inside their own reminder: the one place they
 * can still find it when Speexify itself won't open.
 */
function coachBackupBlock(url, locale) {
  const ar = locale === "ar";
  const href = safeHref(url);
  const box = (inner) => `<div style="border:1px solid #e2e8f0;border-radius:12px;padding:14px 16px;margin:16px 0;font-size:14px;line-height:1.6;">${inner}</div>`;
  if (href) {
    return box(`<p style="margin:0 0 6px;"><strong>${ar ? "رابطك البديل" : "Your backup link"}</strong></p>
      <p style="margin:0 0 6px;direction:ltr;text-align:${ar ? "right" : "left"};word-break:break-all;"><a href="${href}">${href}</a></p>
      <p style="margin:0;color:#64748b;">${ar ? "إذا لم يفتح الموقع وقت الجلسة، أرسل هذا الرابط إلى المتعلّم وانضم إليه هناك." : "If Speexify won't open at lesson time, send this link to your learner and meet them there."}</p>`);
  }
  const settings = safeHref(`${siteUrl()}${ar ? "/ar" : ""}/settings#backup`);
  return box(`<p style="margin:0 0 6px;"><strong>${ar ? "ليس لديك رابط بديل بعد" : "You have no backup link yet"}</strong></p>
    <p style="margin:0;color:#64748b;">${ar ? "أضف رابطك البديل حتى لا تضيع الجلسة إذا تعطّلت صفحتها." : "Add your Google Meet link, so the lesson can go on if the classroom has a problem."} <a href="${settings}">${ar ? "أضف الرابط" : "Add the link"}</a></p>`);
}

/** The link of a lesson planned on Google Meet, for its coach or its learner. */
function meetBlock(url, locale, role) {
  const ar = locale === "ar";
  const href = safeHref(url);
  if (!href) return "";
  return `<div style="border:1px solid #e2e8f0;border-radius:12px;padding:14px 16px;margin:16px 0;font-size:14px;line-height:1.6;">
      <p style="margin:0 0 6px;"><strong>${ar ? "رابط الجلسة" : "Your Google Meet link"}</strong></p>
      <p style="margin:0 0 6px;direction:ltr;text-align:${ar ? "right" : "left"};word-break:break-all;"><a href="${href}">${href}</a></p>
      <p style="margin:0;color:#64748b;">${role === "teacher"
        ? (ar ? "ادخل بحسابك المسجّل لدينا لهذه الجلسات، ثم اسمح للمتعلّم بالدخول إذا طلب ذلك." : "Join with the Google account Speexify has for you, and let your learner in if they ask.")
        : (ar ? "إذا طُلب منك الانتظار، فسيسمح لك مدرّبك بالدخول." : "If you're asked to wait, your coach will let you in.")}</p></div>`;
}

export function reminderEmail({ role, kind, name, sessionTitle, teacherName, learnerNames, learnerCount, when, timeUntil, joinUrl, joinLink, backupUrl, meetUrl, locale }) {
  const l = normalizeEmailLocale(locale);
  const title = emailCopy(l, "reminderTitle")[kind] || emailCopy(l, "reminderTitle")["24h"];
  const intro = kind === "start"
    ? joinLink ? emailCopy(l, "reminderStartJoin") : (l === "ar" ? "حان موعد جلستك. افتح تفاصيل الجلسة للدخول." : "It is time for your session. Open the session page to join.")
    : emailCopy(l, "reminderLearnerIntro", timeUntil);
  const buttonLabel = emailCopy(l, "viewSession");
  return {
    subject: emailCopy(l, "reminderSubject", title),
    html: layout(l, `${kind === "1h" ? "🚨" : kind === "6h" ? "⏰" : "📅"} ${title}`, `
      <p>${emailCopy(l, "hi")}${name ? ` ${escapeHtml(name)}` : ""},</p>
      <p>${intro}</p>
      <div style="background:${kind === "1h" ? "#fef3c7" : "#f8f9fa"};border-radius:12px;padding:20px;margin:20px 0;">
        <p><strong>📚 ${emailCopy(l, "session")}:</strong> ${escapeHtml(sessionTitle)}</p>
        <p><strong>${role === "teacher" ? "👨‍🎓" : "👨‍🏫"} ${role === "teacher" ? (learnerCount > 1 ? emailCopy(l, "learners") : emailCopy(l, "learner")) : emailCopy(l, "teacher")}:</strong> ${escapeHtml(role === "teacher" ? learnerNames : teacherName)}</p>
        <p><strong>📅 ${emailCopy(l, "when")}:</strong> ${escapeHtml(when)}</p>
      </div>
      ${joinLink ? joinLinkButton(joinLink, l) : safeHref(joinUrl) ? `<p><a href="${safeHref(joinUrl)}" style="display:inline-block;padding:14px 28px;background:#0066ff;color:#fff;text-decoration:none;border-radius:10px;font-weight:700;">${buttonLabel}</a></p>` : ""}
      ${meetUrl ? meetBlock(meetUrl, l, role) : role === "teacher" && backupUrl !== undefined ? coachBackupBlock(backupUrl, l) : ""}
      <p style="color:#64748b;font-size:13px;">${kind === "1h" ? emailCopy(l, "reminderReady") : emailCopy(l, "reminderPrepare")}</p>
    `),
  };
}

// ── Trial booking alert (to the Speexify team) ──────────────────────────────
// Always English and left-to-right, so phone numbers and times never flip,
// even when the learner booked from the Arabic page.
export function formatTrialPhone(phone) {
  const digits = String(phone || "").replace(/[^\d+]/g, "");
  const egypt = digits.match(/^\+20(\d{3})(\d{3})(\d{4})$/);
  return egypt ? `+20 ${egypt[1]} ${egypt[2]} ${egypt[3]}` : digits;
}
const TRIAL_ALERT = {
  booked: {
    subject: "Trial booked",
    title: "A new learner booked their trial",
    intro: "It’s already on the trainer’s timetable as a classroom session. The learner and the trainer have their confirmation emails, and the usual reminders go out before it starts. A warm hello on WhatsApp now is still a lovely first impression.",
    steps: ["Send a short welcome on WhatsApp (optional).", "Want another trainer? Open the booking and choose one. The learner and both trainers are told."],
    whatsapp: { en: "Hi {name}, welcome to Speexify! Your free trial is booked for {date} at {time} (Cairo time). You’ll find it in your account, and we’ll remind you before it starts.", ar: "أهلاً {name}، أهلاً بيك في Speexify! جلستك التجريبية المجانية اتحجزت يوم {date} الساعة {time} بتوقيت القاهرة. هتلاقيها في حسابك، وهنفكّرك قبلها." },
  },
  waiting: {
    subject: "Trial needs you",
    title: "A new trial is waiting for you",
    intro: "Someone chose a time for their free trial, but it couldn’t go on a timetable by itself, so nobody has been emailed yet.",
    steps: ["Open the booking, choose a trainer and link the learner’s account.", "Set it to Confirmed. That makes the classroom session and emails the learner and the trainer."],
    whatsapp: { en: "Hi {name}, thank you for booking your free Speexify trial on {date} at {time} (Cairo time). We’d love to confirm it with you.", ar: "أهلاً {name}، شكرًا إنك حجزت جلستك التجريبية المجانية يوم {date} الساعة {time} بتوقيت القاهرة. حابين نأكد معاك الميعاد." },
  },
  rescheduled: {
    subject: "Trial moved",
    title: "A trial moved to a new time",
    intro: "The learner picked a new time, which means they still want to come. Confirm the change with them and make sure the trainer is free.",
    scheduledIntro: "The learner picked a new time, which means they still want to come. The classroom session moved with it, and the learner and trainer have been told.",
    steps: ["Message the learner to confirm the new time.", "Check the trainer, then mark the booking Confirmed."],
    scheduledSteps: ["Nothing else to do. A quick WhatsApp message is a nice touch."],
    whatsapp: { en: "Hi {name}, we saw your new time for the free Speexify trial: {date} at {time} (Cairo time). We’d love to confirm it with you.", ar: "أهلاً {name}، وصلنا الميعاد الجديد لجلستك التجريبية: يوم {date} الساعة {time} بتوقيت القاهرة. حابين نأكد معاك." },
  },
  cancelled: {
    subject: "Trial cancelled",
    title: "A trial was cancelled",
    intro: "The learner cancelled, so this place is open again. A short, friendly message often brings people back, so it is worth offering another time.",
    scheduledIntro: "The learner cancelled, so the classroom session is cancelled too and the trainer has been told. A short, friendly message often brings people back, so it is worth offering another time.",
    steps: ["Send a short message offering another time."],
    whatsapp: { en: "Hi {name}, we saw you cancelled your free Speexify trial. Would another time suit you better? We’d be happy to find one.", ar: "أهلاً {name}، شفنا إنك لغيت الجلسة التجريبية. يناسبك ميعاد تاني؟ يسعدنا نلاقيلك وقت مناسب." },
  },
};
// Why a trial couldn't be scheduled by itself.
const TRIAL_WAITING_REASON = {
  NO_TRAINER: "This time has no trainer on it.",
  NO_ACCOUNT: "The booking isn’t linked to a learner account.",
  SCHEDULE_CLASH: "The trainer or the learner already has a session at this time.",
};
// Older callers say "reserved" for a booking that waits for the team.
TRIAL_ALERT.reserved = TRIAL_ALERT.waiting;

export function adminTrialBookingEmail({ booking, action = "waiting", trainerName, adminUrl, scheduled = false, reason = null }) {
  const base = TRIAL_ALERT[action] || TRIAL_ALERT.waiting;
  const why = base === TRIAL_ALERT.waiting && TRIAL_WAITING_REASON[reason] ? ` ${TRIAL_WAITING_REASON[reason]}` : "";
  const copy = { ...base, intro: (scheduled && base.scheduledIntro ? base.scheduledIntro : base.intro) + why, steps: scheduled && base.scheduledSteps ? base.scheduledSteps : base.steps };
  const cairo = { timeZone: "Africa/Cairo" };
  const start = new Date(booking.slot.startAt); const end = new Date(booking.slot.endAt);
  const date = new Intl.DateTimeFormat("en-GB", { ...cairo, weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(start);
  const clock = (d) => new Intl.DateTimeFormat("en-GB", { ...cairo, hour: "numeric", minute: "2-digit", hourCycle: "h12" }).format(d);
  // Built from parts: whether Node puts a comma after the weekday depends on its ICU version.
  const short = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { ...cairo, weekday: "short", day: "numeric", month: "short" }).formatToParts(start).map(({ type, value }) => [type, value]));
  const shortDate = `${short.weekday}, ${short.day} ${short.month}`;
  const name = String(booking.name || "").replace(/[\r\n]+/g, " ").trim();
  const firstName = name.split(/\s+/)[0] || name;
  const learnerLocale = booking.locale === "ar" ? "ar" : "en";
  const whenForLearner = new Intl.DateTimeFormat(learnerLocale === "ar" ? "ar-EG" : "en-GB", { ...cairo, weekday: "long", day: "numeric", month: "long" }).format(start);
  const timeForLearner = new Intl.DateTimeFormat(learnerLocale === "ar" ? "ar-EG" : "en-GB", { ...cairo, hour: "numeric", minute: "2-digit", hourCycle: "h12" }).format(start);
  const message = copy.whatsapp[learnerLocale].replace("{name}", firstName).replace("{date}", whenForLearner).replace("{time}", timeForLearner);
  const digits = String(booking.phone || "").replace(/\D/g, "");
  const phone = formatTrialPhone(booking.phone);
  const bookingsUrl = safeHref(adminUrl || `${siteUrl()}/admin/free-sessions?tab=bookings`);
  const rows = [
    ["Learner", `<bdi>${escapeHtml(name)}</bdi>`],
    ["Phone", `<a href="tel:${escapeHtml(digits ? `+${digits}` : "")}" style="color:#0d1b2a;text-decoration:none;" dir="ltr">${escapeHtml(phone)}</a>`],
    ["Date", escapeHtml(date)],
    ["Time", `${escapeHtml(clock(start))} – ${escapeHtml(clock(end))} <span style="color:#5a6a7a;">(Cairo time)</span>`],
    ...(booking.timezone && booking.timezone !== "Africa/Cairo" ? [["Learner’s time zone", escapeHtml(booking.timezone.replaceAll("_", " "))]] : []),
    ["Trainer", escapeHtml(trainerName || "Not assigned yet")],
    ["Booked from", learnerLocale === "ar" ? "Arabic page" : "English page"],
    ["Reference", escapeHtml(String(booking.id || "").slice(0, 8).toUpperCase())],
  ];
  const button = (href, label, primary) => `<a href="${href}" style="display:inline-block;margin:0 8px 10px 0;padding:13px 22px;border-radius:999px;font-weight:700;font-size:15px;text-decoration:none;${primary ? "background:#f25c2e;color:#ffffff;" : "background:#ffffff;color:#0d1b2a;border:1px solid #e8e0d5;"}">${escapeHtml(label)}</a>`;
  const html = `
    <div style="background:#f5f0ea;padding:28px 12px;">
      <div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e8e0d5;border-radius:20px;overflow:hidden;">
        <div style="padding:22px 28px;border-bottom:1px solid #f0e8de;">
          <span style="font-size:20px;font-weight:800;color:#0d1b2a;letter-spacing:-0.3px;">Speexify</span>
          <span style="float:right;font-size:12px;font-weight:700;letter-spacing:1.2px;color:#d94b1f;line-height:28px;">FREE TRIAL</span>
        </div>
        <div style="padding:28px;">
          <h1 style="margin:0 0 12px;font-size:24px;line-height:1.3;color:#0d1b2a;">${escapeHtml(copy.title)}</h1>
          <p style="margin:0 0 22px;font-size:15px;line-height:1.7;color:#3d4b59;">${escapeHtml(copy.intro)}</p>
          <table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;background:#fdf0eb;border-radius:14px;">
            ${rows.map(([label, value], i) => `<tr><td style="padding:${i ? 9 : 16}px 0 ${i === rows.length - 1 ? 16 : 9}px 18px;width:38%;font-size:13px;color:#5a6a7a;vertical-align:top;">${escapeHtml(label)}</td><td style="padding:${i ? 9 : 16}px 18px ${i === rows.length - 1 ? 16 : 9}px 0;font-size:15px;font-weight:600;color:#0d1b2a;">${value}</td></tr>`).join("")}
          </table>
          <div style="margin:24px 0 8px;">
            ${digits ? button(`https://wa.me/${digits}?text=${encodeURIComponent(message)}`, "Message on WhatsApp", true) : ""}
            ${bookingsUrl ? button(bookingsUrl, "Open trial bookings", false) : ""}
          </div>
          <p style="margin:0 0 22px;font-size:12px;color:#8a96a3;">The WhatsApp button opens a chat with a greeting in the learner’s language. Nothing is sent until you press send.</p>
          <p style="margin:0 0 8px;font-size:14px;font-weight:700;color:#0d1b2a;">Next steps</p>
          <ol style="margin:0 0 4px;padding-left:20px;font-size:14px;line-height:1.8;color:#3d4b59;">${copy.steps.map((s) => `<li>${escapeHtml(s)}</li>`).join("")}</ol>
        </div>
        <div style="padding:20px 28px;background:#0d1b2a;color:#ffffff;">
          <p style="margin:0 0 4px;font-size:14px;line-height:1.6;">Every first conversation can change how someone feels about speaking English. Let’s make this one count.</p>
          <p style="margin:0;font-size:12px;color:#c9d1d9;">Speexify · Speak it. Don’t study it.</p>
        </div>
      </div>
    </div>`;
  return { subject: `${copy.subject}: ${name} · ${shortDate}, ${clock(start)} (Cairo)`, html: withEmailDirection(html, "en") };
}

// ── Plan B: the lesson moved to Google Meet ────────────────────────────────
// One email, Arabic then English, sent the moment the teacher switches.
// The Arabic says «رابط بديل» and «مدرّبك», like the Plan B notice: no
// "Google Meet" or coach name (often in Latin letters) inside an Arabic line.
export function backupMeetingEmail({ name, teacherName, url }) {
  const first = String(name || "").trim().split(/\s+/)[0] || "";
  const teacher = String(teacherName || "").trim();
  return bilingualLearnerEmail((l) => {
    const ar = l === "ar";
    const title = ar ? "جلستك اتنقلت لرابط بديل" : "Your lesson moved to Google Meet";
    const intro = ar
      ? "حصلت مشكلة في صفحة الجلسة، فمدرّبك نقل جلسة النهارده لرابط بديل. مستنيك هناك دلوقتي."
      : `${teacher ? escapeHtml(teacher) : "Your teacher"} moved today's lesson to Google Meet because the Speexify classroom had a problem. They're waiting for you now.`;
    return {
      subject: `Speexify — ${title}`,
      html: layout(l, title, `
        <p>${emailCopy(l, "hi")}${first ? ` <bdi>${escapeHtml(first)}</bdi>` : ""}${ar ? "،" : ","}</p>
        <p>${intro}</p>
        ${emailButton(url, ar ? "ادخل على الرابط البديل" : "Join on Google Meet")}
        <p style="color:#666;font-size:13px;direction:ltr;word-break:break-all;">${safeHref(url)}</p>
      `),
    };
  });
}
