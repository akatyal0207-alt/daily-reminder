# Daily Reminder Apps Script

The phone app talks to a Google Apps Script web app. This folder is the backend source for that web app.

The GitHub repo is public. Do not paste the sync key, ntfy topic, VAPID private key, or any other secret into these files.

## What changed in this update

Redeploy is required for these backend pieces:

- `edit` — change a task's words and time
- `completedAt` — stored when a task is marked done, used to group Done by day
- Auto-delete of done tasks 7 days after they were completed (pending tasks and repeating reminders are kept)
- Morning summary includes overdue tasks from earlier days
- `restore` — bring back a task after a swipe delete, during the undo window

Existing actions stay the same: `get`, `add`, `addMany`, `done`, `undo`, `snooze`, `delete`, `place`, `settings`, `ack`, `location`, `places`, `convert`, `pushConfig`, `pushSubscribe`, `testPush`, `fire`, and GET `pending`.

## Files to paste

In the Apps Script project bound to the Daily Reminder spreadsheet:

1. `Code.gs`
2. `Es256.gs` (Web Push signing)
3. `appsscript.json` if the editor shows the manifest

Keep the existing Script Properties. Do not run anything that prints or replaces `SYNC_KEY`.

## Script properties (already on the live project)

| Property | Used for |
| --- | --- |
| `SYNC_KEY` | Every phone call |
| `NTFY_TOPIC` | Optional ntfy fallback |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT` | Web Push |
| `NTFY_FALLBACK` | Set to `off` only after Web Push is confirmed |

## After pasting

1. If this is the first time these files are the live backend, run `setup()` once. It creates sheets and does **not** overwrite `SYNC_KEY` if one already exists.
2. Run `installTriggers()` so the clock still fires reminders, the morning summary, and the 7-day cleanup.
3. Deploy > Manage deployments > pencil > New version. Keep the same `/exec` URL. Access stays Anyone.
4. Do not create a second deployment URL unless the phone config is updated too.

## If the live project already has a different sheet layout

Back up the current script and the spreadsheet first. `setup()` writes tasks into a `ReminderState` sheet as JSON. If the live list lives in other tabs, copy those tasks into `ReminderState` before switching, or add only the new actions (`edit`, `restore`, `completedAt`, purge, overdue morning text) to the current script.

## Clock

Time zone is America/Vancouver. `tickReminders` should run every 5–15 minutes. `morningSummary` runs around the saved morning time. `purgeOldDone` can run daily; `get` also purges.
