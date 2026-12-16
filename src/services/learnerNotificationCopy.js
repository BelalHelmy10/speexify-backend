// What learners read in their notifications: Speexify's professional
// Egyptian Arabic, then English, stored together ("AR | EN" titles,
// "AR\nEN" bodies). Phones, browsers and the bell each show one half.
//
// House rules for the Arabic: nothing in Latin letters inside an Arabic line
// (no session titles, plan names, coach names, levels like B1 or "Google
// Meet"), «جلسة» and «مدرّب», no English words written in Arabic letters,
// times and counts in Arabic digits.

const FALLBACK_ZONE = "Africa/Cairo";

function zone(timeZone) {
  try {
    new Intl.DateTimeFormat("en", { timeZone: timeZone || FALLBACK_ZONE });
    return timeZone || FALLBACK_ZONE;
  } catch {
    return FALLBACK_ZONE;
  }
}

function parts(date, locale, options, timeZone) {
  const values = Object.fromEntries(new Intl.DateTimeFormat(locale, { ...options, timeZone })
    .formatToParts(date).map((part) => [part.type, part.value]));
  return values;
}

/** Day and time of a session in the learner's time zone, in both languages:
 * «الثلاثاء ٢٢ ديسمبر» / «٧:٠٠ م» and "Tuesday 22 December" / "7:00 PM". */
export function noticeTime(date, timeZone) {
  const instant = new Date(date);
  if (!Number.isFinite(instant.getTime())) return null;
  const tz = zone(timeZone);
  const arDay = parts(instant, "ar-EG", { weekday: "long", day: "numeric", month: "long" }, tz);
  const enDay = parts(instant, "en-GB", { weekday: "long", day: "numeric", month: "long" }, tz);
  return {
    ar: {
      day: `${arDay.weekday} ${arDay.day} ${arDay.month}`,
      time: new Intl.DateTimeFormat("ar-EG", { hour: "numeric", minute: "2-digit", timeZone: tz }).format(instant),
    },
    en: {
      day: `${enDay.weekday} ${enDay.day} ${enDay.month}`,
      time: new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: tz }).format(instant),
    },
  };
}

const arDigits = (n) => Number(n).toLocaleString("ar-EG", { useGrouping: false });

/** A whole number of sessions, or null when the count isn't a whole number. */
function sessionCount(value) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/** «جلسة واحدة»، «جلستين»، «٣ جلسات»، «١١ جلسة». */
export function arSessions(n) {
  if (n === 1) return "جلسة واحدة";
  if (n === 2) return "جلستين";
  return n >= 3 && n <= 10 ? `${arDigits(n)} جلسات` : `${arDigits(n)} جلسة`;
}

const enSessions = (n) => (n === 1 ? "1 session" : `${n} sessions`);

function texts(type, { startAt, timeZone, refunded, scope, assigned = true, dueAt, scored, remaining, sessions, band, free = true, minutes = 30, again = false } = {}) {
  const when = noticeTime(startAt, timeZone);
  const due = dueAt ? noticeTime(dueAt, timeZone) : null;
  const arOn = when ? ` ${when.ar.day}` : "";
  const enOn = when ? ` on ${when.en.day}` : "";
  const arAt = when ? `يوم ${when.ar.day} الساعة ${when.ar.time}` : "";
  const enAt = when ? `${when.en.day} at ${when.en.time}` : "";
  switch (type) {
    case "booking_confirmed":
      return {
        ar: ["جلستك اتحجزت", when ? `${arAt} مع مدرّبك. هنفكّرك قبلها.` : "هنفكّرك قبل ميعادها."],
        en: ["Session booked", when ? `${enAt} with your coach. We'll remind you before it starts.` : "We'll remind you before it starts."],
      };
    case "trial_booked":
      return {
        ar: ["جلستك المجانية اتحجزت", `${when ? `${arAt}. ` : ""}فكّر في موقف عايز تتمرّن عليه بالإنجليزي، وهنبدأ منه.`],
        en: ["Your free session is booked", `${when ? `${enAt}. ` : ""}Think of one situation you want to practise in English, and we'll start there.`],
      };
    case "coach_waiting":
      return {
        ar: ["مدرّبك مستنيك", "مدرّبك دخل الجلسة. اضغط وادخل، ولو هتتأخر عرّفه."],
        en: ["Your coach is waiting", "Your coach is in the session. Tap to join, or let them know you're running late."],
      };
    case "session_missed":
      return {
        ar: ["فاتتك جلستك", "ولا يهمك. احجز ميعاد جديد يناسبك."],
        en: ["You missed your session", "No problem. Book a new time that suits you."],
      };
    // A missed free session can be booked again for free, once: the team books it.
    case "trial_missed":
      return free
        ? {
          ar: ["فاتتك جلستك المجانية", "ولا يهمك. كلّمنا ونحجزلك ميعاد تاني مجانًا."],
          en: ["You missed your free session", "No problem. Message us and we'll book you another free time."],
        }
        : {
          ar: ["فاتتك جلستك المجانية", "لو عايز ميعاد تاني، كلّمنا."],
          en: ["You missed your free session", "If you'd like another time, message us."],
        };
    case "book_next": {
      const n = sessionCount(remaining);
      return {
        ar: ["احجز جلستك الجاية", n ? `فاضل في باقتك ${arSessions(n)}. خلّي التمرين مستمر واختار ميعادك الجاي.` : "خلّي التمرين مستمر واختار ميعادك الجاي."],
        en: ["Book your next session", n ? `You have ${enSessions(n)} left. Keep the practice going and pick your next time.` : "Keep the practice going and pick your next time."],
      };
    }
    case "homework_due":
      return {
        ar: ["واجبك مطلوب بكرة", "خلّصه وابعته لمدرّبك قبل الميعاد."],
        en: ["Homework due tomorrow", "Finish it and send it to your coach before it's due."],
      };
    case "plan_one_left":
      return {
        ar: ["فاضل جلسة واحدة في باقتك", "جدّد باقتك عشان تكمّل مع مدرّبك من غير ما تقف."],
        en: ["One session left in your plan", "Renew to keep going with your coach without a break."],
      };
    // Tips and offers (only for learners who said yes).
    // Signed up, free session not booked yet: soon after, then once more.
    case "free_session_waiting": {
      const mins = Number(minutes) > 0 ? Math.round(Number(minutes)) : 30;
      return again
        ? {
          ar: ["جلستك المجانية لسه مستنياك", `اختار ميعاد يناسبك، وفي ${arDigits(mins)} دقيقة نعرف مستواك ونرسم خطتك.`],
          en: ["Your free session is still waiting", `Pick a time that suits you. In ${mins} minutes we'll find your level and plan your next step.`],
        }
        : {
          ar: ["جلستك المجانية مستنياك", `${arDigits(mins)} دقيقة مع مدرّب، نعرف مستواك ونرسم خطتك. اختار الميعاد اللي يناسبك.`],
          en: ["Your free session is waiting", `${mins} minutes with a coach to find your level and plan your next step. Pick a time that suits you.`],
        };
    }
    case "trial_followup":
      return {
        ar: ["كمّل اللي بدأته في جلستك المجانية", "مدرّبك عرف مستواك. اختار باقة تناسب وقتك، من شهر واحد."],
        en: ["Keep going from your free session", "Your coach knows your level now. Choose a plan that fits your time, from one month."],
      };
    case "sessions_waiting": {
      const n = sessionCount(remaining);
      return {
        ar: [n ? `لسه في باقتك ${arSessions(n)}` : "لسه في باقتك جلسات", "احجز جلسة الأسبوع ده وكمّل من مكانك."],
        en: [n ? `You still have ${enSessions(n)}` : "You still have sessions in your plan", "Book one this week and pick up where you left off."],
      };
    }
    case "ready_again":
      return {
        ar: ["جاهز ترجع تتمرّن؟", "عندك موقف مهم جاي؟ اتمرّن عليه بالإنجليزي قبل ما يحصل."],
        en: ["Ready to practise again?", "Got something important coming up? Rehearse it in English before it happens."],
      };
    case "training_booked":
      return {
        ar: ["جلستك التدريبية اتحجزت", when ? `${arAt}. هنفكّرك قبلها.` : "هنفكّرك قبل ميعادها."],
        en: ["Training session booked", when ? `${enAt}. We'll remind you before it starts.` : "We'll remind you before it starts."],
      };
    case "session_updated":
      return {
        ar: ["ميعاد جلستك اتغيّر", when ? `الميعاد الجديد: ${when.ar.day} الساعة ${when.ar.time}.` : "اضغط وشوف الميعاد الجديد."],
        en: ["Your session time changed", when ? `New time: ${enAt}.` : "Tap to see the new time."],
      };
    case "teacher_updated":
      return assigned
        ? {
          ar: ["جلستك مع مدرّب جديد", `جلسة${arOn} هتكون مع مدرّب تاني. اضغط وشوف التفاصيل.`],
          en: ["New coach for your session", `Your session${enOn} is now with a different coach. Tap for details.`],
        }
        : {
          ar: ["تحديث في جلستك", `هنأكّدلك مدرّب جلسة${arOn} قريب.`],
          en: ["Update to your session", `We'll confirm the coach for your session${enOn} soon.`],
        };
    case "session_canceled": {
      const seat = scope === "participant";
      const arBack = refunded ? "، والجلسة رجعت لباقتك" : "";
      const enBack = refunded ? (seat ? " and the session is back in your plan" : " and is back in your plan") : "";
      return {
        ar: [seat ? "حجزك اتلغى" : "جلستك اتلغت", `${seat ? `حجزك في جلسة${arOn} اتلغى` : `جلسة${arOn} اتلغت`}${arBack}. احجز ميعاد تاني.`],
        en: [seat ? "Booking cancelled" : "Session cancelled", `${seat ? `Your place in the session${enOn} was cancelled` : `Your session${enOn} was cancelled`}${enBack}. Book a new time.`],
      };
    }
    case "session_completed":
      return {
        ar: ["جلستك خلصت", "ملاحظات مدرّبك هتوصلك هنا أول ما تجهز."],
        en: ["Session done", "Your coach's notes will be here as soon as they're ready."],
      };
    case "feedback_received":
      return {
        ar: ["ملاحظات مدرّبك وصلت", "شوف مدرّبك كتبلك إيه عن جلستك، وتركّز على إيه بعدها."],
        en: ["Your coach's notes are here", "See what your coach wrote about your session and what to focus on next."],
      };
    case "homework_assigned":
      return {
        ar: ["عندك واجب جديد", due ? `مدرّبك بعتلك واجب. خلّصه قبل يوم ${due.ar.day}.` : "مدرّبك بعتلك واجب. خلّصه قبل جلستك الجاية."],
        en: ["New homework", due ? `Your coach sent you homework. Finish it by ${due.en.day}.` : "Your coach sent you homework. Finish it before your next session."],
      };
    case "homework_reviewed":
      return {
        ar: ["مدرّبك صحّح واجبك", scored ? "اضغط وشوف درجتك وتعليقاته." : "اضغط وشوف تعليقاته."],
        en: ["Homework reviewed", scored ? "Tap to see your score and your coach's comments." : "Tap to see your coach's comments."],
      };
    case "plan_ending": {
      const n = sessionCount(remaining);
      return {
        ar: ["باقتك بتخلص خلال أسبوع", n ? `لسه فيها ${arSessions(n)}. ${n === 1 ? "احجزها" : "احجزهم"} قبل ما الباقة تخلص.` : "لسه فيها جلسات. احجزهم قبل ما الباقة تخلص."],
        en: ["Your plan ends within a week", n ? `You still have ${enSessions(n)}. Book ${n === 1 ? "it" : "them"} before it ends.` : "It still has sessions in it. Book them before it ends."],
      };
    }
    case "plan_used_up":
      return {
        ar: ["خلّصت جلسات باقتك", "جدّد باقتك عشان تكمّل تمرينك. فيه باقات تبدأ من شهر واحد."],
        en: ["You've used all your sessions", "Renew to keep practising. Plans start from one month."],
      };
    case "payment_receipt": {
      const n = sessionCount(sessions);
      return {
        ar: ["الدفع اتأكد", n ? `باقتك اتفعّلت وفيها ${arSessions(n)}. احجز أول جلسة.` : "باقتك اتفعّلت. احجز أول جلسة."],
        en: ["Payment confirmed", n ? `Your plan is active with ${enSessions(n)}. Book your first one.` : "Your plan is active. Book your first session."],
      };
    }
    case "placement_report_published":
      return {
        ar: ["تقرير مستواك جاهز", "اعرف مستواك ومهاراتك، والخطة اللي تناسبك."],
        en: ["Your level report is ready", band ? `Your level is ${band}. See your skills and the plan that fits you.` : "See your level, your skills and the plan that fits you."],
      };
    case "backup_meeting":
      return {
        ar: ["جلستك اتنقلت لرابط بديل", "مدرّبك مستنيك على الرابط البديل دلوقتي. اضغط وادخل."],
        en: ["Your session moved to Google Meet", "Your coach is waiting for you on Google Meet now. Tap to join."],
      };
    default:
      return null;
  }
}

/** One learner notice in both languages, as stored. */
export function learnerNotificationCopy(type, params = {}) {
  const copy = texts(type, params);
  if (!copy) throw new Error(`Unsupported learner notification: ${type}`);
  return { title: `${copy.ar[0]} | ${copy.en[0]}`, body: `${copy.ar[1]}\n${copy.en[1]}` };
}

/** A learner's session reminder in one language. `kind` is 24h, 6h, 1h, 30m, 15m or start. */
export function learnerReminderText(kind, { startAt, timeZone, trial = false } = {}, language = "ar") {
  const when = noticeTime(startAt, timeZone);
  const ar = language === "ar";
  const time = when ? (ar ? when.ar.time : when.en.time) : "";
  const at = ar ? (time ? `الساعة ${time}` : "") : (time ? `At ${time}` : "");
  const check = ar ? "اتأكد إن الاتصال والسماعة جاهزين." : "Check your connection and headphones.";
  const copy = {
    // A free session: a first-timer needs the check more than a practice idea.
    "24h": trial
      ? (ar
        ? ["جلستك المجانية بكرة", `${time ? `بكرة الساعة ${time}. ` : ""}${check}`]
        : ["Your free session is tomorrow", `${time ? `Tomorrow at ${time}. ` : ""}${check}`])
      : ar
      ? ["جلستك بكرة", `${time ? `بكرة الساعة ${time} مع مدرّبك.` : "بكرة مع مدرّبك."} جهّز موقف واحد عايز تتمرّن عليه.`]
      : ["Your session is tomorrow", `${time ? `Tomorrow at ${time} with your coach.` : "Tomorrow with your coach."} Bring one situation you want to practise.`],
    "6h": ar
      ? [`جلستك كمان ${arDigits(6)} ساعات`, time ? `${at} مع مدرّبك.` : "مع مدرّبك."]
      : ["Your session is in 6 hours", time ? `${at} with your coach.` : "With your coach."],
    "1h": ar ? ["جلستك كمان ساعة", `${at ? `${at}. ` : ""}${check}`] : ["Your session is in 1 hour", `${at ? `${at}. ` : ""}${check}`],
    "30m": ar ? ["باقي نص ساعة على جلستك", `${at ? `${at}. ` : ""}${check}`] : ["30 minutes to your session", `${at ? `${at}. ` : ""}${check}`],
    "15m": ar ? ["باقي ربع ساعة على جلستك", "اضغط عشان تجهّز وتدخل في ميعادك."] : ["15 minutes to your session", "Tap to get ready and join on time."],
    start: ar ? ["جلستك بتبدأ دلوقتي", "اضغط وادخل الجلسة."] : ["Your session is starting", "Tap to join now."],
  }[kind];
  if (!copy) throw new Error(`Unsupported reminder: ${kind}`);
  return { title: copy[0], body: copy[1] };
}

/** A learner's session reminder in both languages, as stored for the bell. */
export function learnerReminderCopy(kind, params = {}) {
  const ar = learnerReminderText(kind, params, "ar");
  const en = learnerReminderText(kind, params, "en");
  return { title: `${ar.title} | ${en.title}`, body: `${ar.body}\n${en.body}` };
}
