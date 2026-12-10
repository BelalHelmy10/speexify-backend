# Plan B: moving a lesson to Google Meet

When the Speexify classroom fails (no microphone, the learner can't get in,
slow internet) and a quick fix hasn't worked, the teacher moves the lesson to
their own permanent Google Meet link.

## Setup (once per teacher)

1. On meet.google.com: **New meeting → Create a meeting for later**. Copy the link.
2. Speexify **Settings → Backup link**: paste it and save. Only links like
   `meet.google.com/abc-defg-hij` are accepted.
3. An admin opens **Admin → Live classrooms → Teacher backup links**, opens the
   link (it should land in the Meet waiting room) and clicks **Mark checked**.
   Changing the link clears the check.

## In class

- The teacher clicks **Switch to backup** in the control bar, picks what went
  wrong, and clicks **Switch and open Meet**. Meet opens in a new tab and the
  classroom call closes (the materials stay, so the tab can be shared in Meet).
- Learners are told at once:
  - in the classroom (and the waiting room): a full-screen **Join on Google Meet** card;
  - an in-app notification with a Join button;
  - a device notification that opens the dashboard, whose lesson card shows **Join on Google Meet**;
  - one email, Arabic then English;
  - WhatsApp, when the template below is configured.
- The teacher's dialog shows a ready message (Arabic then English) to copy.
- **Back to the classroom** undoes the switch; the record stays for admin.
- A teacher with no saved link can paste one in the dialog; it's saved for next time.

The switch works from 30 minutes before the lesson until it ends. Attendance
and pay don't change: the teacher still marks attendance as usual.

## Admin

**Live classrooms** shows a **Backup used** badge on lessons that moved, with the
time and reason, and the last 30 days of switches with a count per reason.

## WhatsApp (optional)

Submit a utility template in YCloud and set `WHATSAPP_BACKUP_TEMPLATE` to its
name (and `WHATSAPP_BACKUP_TEMPLATE_LANGUAGE` if it isn't `ar`). Nothing is sent
on WhatsApp until it is set. Suggested template:

Body:

```
{{1}}، درسك مع {{2}} انتقل إلى Google Meet لأن الفصل واجه مشكلة. مدرّبك في انتظارك الآن.

Hi {{3}}, your lesson with {{4}} moved to Google Meet because the classroom had a problem. Your teacher is waiting for you now.
```

URL button "Join on Google Meet" → `https://meet.google.com/{{1}}` (the meeting code).

Parameters sent: `{{1}}` learner first name, `{{2}}` teacher name, `{{3}}` learner
first name, `{{4}}` teacher name; button suffix: the meeting code (`abc-defg-hij`).
