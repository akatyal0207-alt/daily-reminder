# Daily Reminder Apps Script

These files are the live Version 6 backend, plus two additions: an `edit` action and a morning summary that marks overdue tasks.

The GitHub repo is public. Do not paste the sync key, ntfy topic, VAPID private key, or any other secret into these files.

## Files to paste when redeploying

Paste all four into the existing Apps Script project bound to the Daily Reminder spreadsheet:

1. `Code.gs`
2. `Logic.gs`
3. `Es256.gs`
4. `appsscript.json` (manifest; keep the existing scopes, including `userinfo.email` for the connect page)

Do not replace this project with a different sheet layout. Tasks stay on the Tasks, Reminders, Settings, Notices, and PushSubs sheets.

Keep the existing Script Properties: `SYNC_KEY`, `NTFY_TOPIC`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `WEB_APP_URL`, `SITE_URL`, and `NTFY_FALLBACK`. Do not run `setup()` unless the project has never been set up. `setup()` logs the sync key.

## After pasting

1. Leave the existing `checkReminders` trigger as it is. `installReminderTriggers()` is only needed if that trigger is missing.
2. Deploy > Manage deployments > pencil > New version. Keep the same public `/exec` URL.
3. The connect page stays on its own owner-only deployment (`?connect=1`). Do not change that deployment's access.

## What this update adds

- `edit` changes a task title and its time or date. Location reminders stay. A repeating time reminder keeps its repeat.
- The morning summary lists overdue pending tasks first and marks each one `(overdue)`.
- Marking a task done still sets `completedAt`. The phone uses that for the 7-day cleanup of done tasks. Pending tasks and repeating reminders are not removed by that cleanup.

Every earlier action stays: `get`, `add`, `addMany`, `done`, `undo`, `snooze`, `place`, `delete`, `settings`, `ack`, `pending`, `pushConfig`, `pushSubscribe`, `testPush`, `places`, `location`, and `convert`. The one-tap connect page is unchanged.
