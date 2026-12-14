// Arabic first, then English, in a single website/device notification.
export function learnerNotificationCopy(type, { sessionTitle, teacherName, title, refunded, scope } = {}) {
  const copy = {
    booking_confirmed: ["تم تأكيد حجز جلستك", "Lesson booked", `تم تأكيد حجز جلستك «${sessionTitle}». افتح تفاصيل الجلسة لمعرفة الموعد والدخول.`, `Your lesson "${sessionTitle}" is confirmed. Open the session details to see the time and join.`],
    session_updated: ["تم تغيير موعد جلستك", "Session time updated", `تم تغيير موعد جلستك «${sessionTitle}». افتح تفاصيل الجلسة للاطّلاع على الموعد الجديد.`, `The time of "${sessionTitle}" has changed. Open the session details for the new time.`],
    teacher_updated: ["تم تحديث مدرّب الجلسة", "Session teacher updated", `تم تحديث مدرّب جلستك «${sessionTitle}». افتح تفاصيل الجلسة لمعرفة آخر تحديث.`, `The teacher for "${sessionTitle}" has changed. Open the session details for the latest update.`],
    session_canceled: [scope === "participant" ? "تم إلغاء حجزك في الجلسة" : "تم إلغاء جلستك", scope === "participant" ? "Seat canceled" : "Session canceled", `تم إلغاء حجزك في جلسة «${sessionTitle}».${refunded ? " تمت إعادة الرصيد إلى حسابك." : ""} افتح تفاصيل الجلسة.`, `Your booking for "${sessionTitle}" was canceled.${refunded ? " Your credit has been refunded." : ""} Open the session details.`],
    session_completed: ["انتهت جلستك", "Session completed", `انتهت جلستك «${sessionTitle}». افتح صفحة الجلسة لمراجعتها. ستجد ملاحظات المدرّب عند نشرها.`, `Your session "${sessionTitle}" is complete. Open the lesson page to review it. Your teacher's feedback will appear when published.`],
    feedback_received: ["وصلتك ملاحظات المدرّب", "New feedback from your teacher", `أرسل لك ${teacherName} ملاحظات عن جلسة «${sessionTitle}». اضغط لقراءة الملاحظات في ملخص الجلسة.`, `${teacherName} left feedback for "${sessionTitle}". Open your lesson recap to read it.`],
    homework_assigned: ["لديك واجب جديد", "New homework", `أرسل لك ${teacherName} واجب «${title}». اضغط لفتح الواجب والبدء في الحل.`, `${teacherName} assigned you "${title}". Open the homework to get started.`],
    homework_reviewed: ["تمت مراجعة واجبك", "Homework reviewed", `راجع ${teacherName} واجب «${title}». اضغط لفتح الواجب وقراءة التعليقات.`, `${teacherName} reviewed "${title}". Open the homework to read the comments.`],
    // The Arabic leaves the plan's (often English) name out, so no line mixes scripts.
    plan_ending: ["باقتك تنتهي قريبًا", "Your plan ends soon", "تنتهي باقتك خلال أيام وما زالت فيها جلسات. احجزها قبل أن تنتهي.", `Your plan "${title}" ends within a week and still has sessions in it. Book them before it ends.`],
    plan_used_up: ["استخدمت كل جلسات باقتك", "You've used all your sessions", "استخدمت كل الجلسات في باقتك. أضف جلسات لتواصل التدريب مع مدرّبك.", `You've used every session in "${title}". Add sessions to keep going with your coach.`],
    training_booked: ["تم حجز جلستك التدريبية", "Training scheduled", `تم حجز جلستك التدريبية «${sessionTitle}». افتح تفاصيل الجلسة لمعرفة الموعد والدخول.`, `Your training session "${sessionTitle}" is scheduled. Open the session details to see the time and join.`],
  }[type];
  if (!copy) throw new Error(`Unsupported learner notification: ${type}`);
  return { title: `${copy[0]} | ${copy[1]}`, body: `${copy[2]}\n${copy[3]}` };
}
