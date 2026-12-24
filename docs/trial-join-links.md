# Free session join links

A free-session learner joins with one tap, like a Zoom or Google Meet link: no
sign-in, no password. The link signs them into their own account and opens
the session (from 15 minutes before the start: its Google Meet, or the
classroom), or the session page if it's earlier than that. Once the session is
open, each opening is recorded as a Join click (see session-activity.md).

- Made in `src/services/trialJoinLinks.js`: signed, not stored. It names the
  session and the learner.
- It works only for a learner who is on that free session, and stops when the
  session is cancelled or marked done, or an hour after it ends.
- Anyone holding the link can get into that learner's account until then, so
  the messages ask the learner not to share it.
- Someone on the team who opens it while signed in stays signed in as themselves.

Where learners get it:

- the free session's booking, time-change and reminder emails (button
  **Join your session / ادخل الجلسة**);
- the WhatsApp reminder an hour before, once the template below is approved
  and switched on;
- from the team: **Admin → Trial sessions → Manage → Copy join link**, and the
  **Open WhatsApp** message ends with it.

Emails carry the code after `#` (`/join#token=…`), so it never reaches server
logs. A WhatsApp button can only add its value to the end of the address, so
that link is `/ar/join/<code>`; the page clears it from the address bar at once.

## WhatsApp reminder for free sessions

Free sessions get their own template, because its button is the learner's join
link. Every other session keeps the usual `session_reminder`. Until the new
template is set, free sessions keep the usual one too.

### Create it in YCloud

WhatsApp → Templates → Create template:

- **Name:** `trial_session_reminder`
- **Category:** Utility
- **Language:** Arabic
- **Header:** none
- **Body:**

```
أهلاً {{1}}، جلستك المجانية بتبدأ الساعة {{2}}.
اضغط «ادخل الجلسة» تحت وهتدخل على طول من غير كلمة سر. الرابط ده ليك انت بس.
اتأكد إن الاتصال والسماعة جاهزين.

Hi {{3}}, your free session starts at {{4}}.
Tap the button below to go straight in, no password needed. The link is just for you.
Check your connection and headphones.
```

- **Body samples:** `{{1}}` أحمد · `{{2}}` ٧:٠٠ م · `{{3}}` Ahmed · `{{4}}` 7:00 PM
- **Footer:** none
- **Button:** Visit website
  - **Text:** `ادخل الجلسة`
  - **URL type:** Dynamic
  - **URL:** `https://www.speexify.com/ar/join/{{1}}`
  - **Sample:** `https://www.speexify.com/ar/join/1234-567-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcde`

The body values are the same four the usual reminder sends: first name, Arabic
time, first name, English time.

### Switch it on

When YCloud shows the template as **Approved**, add this to the backend's
environment on Render (the API service, and any separate reminder worker):

```
WHATSAPP_TRIAL_REMINDER_TEMPLATE=trial_session_reminder
```

Set `WHATSAPP_TRIAL_REMINDER_LANGUAGE` only if the template's language isn't
`ar`. Reminders are prepared up to a day ahead, so free sessions booked for the
next day may still get the usual reminder once; after that, every free session
gets the new one.
