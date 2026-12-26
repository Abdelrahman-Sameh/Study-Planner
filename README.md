# Time Planner

Turns a list of tasks into a day-by-day schedule that fits the hours you actually have. It runs entirely in the browser: no account, no server, no build step, and it works offline once loaded.

Open it at `https://abdelrahman-sameh.github.io/Study-Planner/`, or run it locally (see below). On a phone, use "Add to Home Screen".

## What it does

- **Automatic scheduling:** each task gets the next free time, split into sessions where needed, with breaks between them.
- **Your availability:** hours and a planned amount per weekday, holidays and exceptions, and repeating busy times (meals, commute, sleep, prayers). Hours can run past midnight.
- **Priorities and due dates:** high priority first, then the earliest due date. You get a warning when a task will finish late or there is no free time for it.
- **Rescheduling:** missed sessions move to your next free time in one click. Finished and pinned sessions stay where they are.
- **Fixed events:** the schedule is planned around them.
- **Calendar export** (`.ics`), JSON backup, printing, and undo.
- **Optional sync** between devices through your own Firebase project.

## Using it

Add tasks on **Today** by typing them:

```text
Write report 1h 30m #work !high due:2027-01-15
```

Only the name is required. The default length is 30 minutes. Durations also accept `90m`, `1.5h` and, in the Planner tab, `1:30`.

Set weekly hours, busy times and rules in **Planner**, then press **Update schedule**. Moving a session by hand pins it, so later updates leave it alone.

[`examples/study-plan.json`](examples/study-plan.json) is a complete plan (80 tasks: Rust, Design Patterns, QNX, CCNA, with prayer times). Load it with **Data → Import backup**.

### Upgrading from the first version

Your saved plan is converted automatically the first time you open the new version, including progress, comments, rules and prayer times. The old data stays untouched in the browser under `study_planner_app_v1`. If you sync, reload the app on **every** device before editing: the old version cannot read the new format.

## Run locally

```bash
python -m http.server 5500   # then open http://localhost:5500
node --test                  # tests, needs Node 20 or later
```

## Sync between devices (optional)

Firebase's free Spark plan is enough for this and has no time limit. The 30-day limit applies only to Firestore's *test mode* rules: once they expire, access is blocked (your data stays) until you publish the rules below.

1. In the Firebase Console, create a project, then **Build → Firestore Database → Create database**.
2. Under **Firestore Database → Rules**, publish:
   ```text
   rules_version = '2';
   service cloud.firestore {
     match /databases/{database}/documents {
       match /timetables/{room} {
         allow get, create, update: if true;
       }
     }
   }
   ```
   These rules do not expire. Anyone who knows your project and room ID can still read and change the plan. Use a room ID that is hard to guess, or add Firebase Auth.
3. In **Data**, paste the web app config as JSON (double quotes around keys, no trailing comma), enter the same room ID on each device, and press **Connect**.

If a device already has a different plan when it joins a room, it switches to the room's plan and offers Undo.

If it does not connect: check that the database was created (not just the project), that test-mode rules have not expired after 30 days, that you opened the app over `https://` or `localhost` rather than `file://`, and that no ad blocker or VPN blocks `firestore.googleapis.com`.
