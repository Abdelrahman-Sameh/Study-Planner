# Time Planner

Turns a list of tasks into a day-by-day schedule that fits the hours you actually have. It runs entirely in the browser: no account, no server, no build step, and it works offline once loaded.

Open it at `https://abdelrahman-sameh.github.io/Study-Planner/`, or run it locally (see below). On a phone, use "Add to Home Screen".

## What it does

- **Automatic scheduling:** each task gets the next free time, split into sessions where needed, with breaks between them.
- **Your availability:** hours and a planned amount per weekday, holidays and exceptions, and repeating busy times (meals, commute, sleep, prayers). Hours can run past midnight.
- **Priorities and due dates:** high priority first, then the earliest due date. You get a warning when a task will finish late or there is no free time for it.
- **Several plans:** keep old, current and future plans side by side, each with its own hours, schedule and progress.
- **Stories:** split a big goal into steps, with one due date and overall progress.
- **Week calendar:** drag a session to move it, drag its lower edge to change its length, tap to edit. The rest rearranges around it.
- **Import:** course folders, videos, audio, books, CSV or a pasted list become tasks, with a preview first.
- **Last-minute changes:** "Something came up", "I have extra time", "Not today" and "Finished now".
- **Rescheduling:** missed sessions move to your next free time in one click. Finished and pinned sessions stay where they are.
- **Fixed events:** the schedule is planned around them.
- **Calendar export** (`.ics`), JSON backup, printing, and undo.
- **Optional sync** between devices through your own Firebase project.

## Using it

Add tasks on **Today** by typing them:

```text
Write report 1h 30m #work !high due:thursday from:tomorrow
Clean Code 464 pages #books
```

Only the name is required. The default length is 30 minutes. Durations also accept `90m`, `1.5h` and, in the Planner tab, `1:30`.

Set weekly hours (Sunday to Thursday by default), busy times, categories and rules in **Planner**. The schedule updates as you go; plans from an earlier version keep the manual **Update schedule** button until you switch that on under Planning rules. Moving a session by hand pins it, so later updates leave it alone.

### Keeping several plans

Tap the plan name at the top to create, open, duplicate or delete plans. Importing asks whether to add the file as a new plan or replace the open one. Plans do not avoid each other's sessions: follow one at a time, and use stories to mix several goals in one plan.

### Saving plans as files

**Data → Save plans as files → Choose folder** keeps one JSON file per plan, named after the plan, and updates it a moment after every change. This needs Edge or Chrome on a computer, with the app open. Phones cannot write to a folder, but their changes reach the files through sync the next time the app is open on the computer. The browser may ask you to allow access again after a restart; the app shows a **Continue saving** button when it does.

The files are copies: to load one, import it. A folder that is itself backed up, such as Google Drive, gives you an online backup too. Files of deleted plans are kept.

### Splitting a big story into steps

In **Planner → New story**, enter the goal, an optional due date, and one step per line:

```text
Choose a design 2h
Build:
Home page 4h
Contact form 90m
```

If you only know the total, let the app split it, for example 40h into 8 equal steps. An existing task can be turned into a story with **More → Split into steps**; finished work is kept. Steps use the story's category, due date, start date and priority, and are scheduled in order. Sessions are kept short automatically (90 minutes by default), so a step can be long.

Categories are entirely yours: add, rename, colour or delete them in **Planner → Categories**. To start from nothing, use **Clear tasks and schedule**.

### Adding many tasks at once

Use **Planner → Add many at once**. Files are only measured on your device, never uploaded.

- **Folders and files:** the top folder becomes the category. Video and audio lengths are read automatically, and PDFs count pages × minutes per page. Lengths that cannot be read (for example some `.mkv` and compressed PDF files) are highlighted for you to correct.
- **Pasted list:** one task per line. `Heading:` or `# Heading` sets the category, and `12:34` means minutes:seconds.
- **CSV:** needs a `title` column. Optional: `category`, `length`, `pages`, `due`, `from`, `priority`, `type`, `link`, `note`.

[`examples/study-plan.json`](examples/study-plan.json) is a complete plan (80 tasks: Rust, Design Patterns, QNX, CCNA, with prayer times). Load it with **Data → Import a plan or backup**.

### Upgrading from an earlier version

Your saved plan is converted automatically the first time you open the new version, including progress, comments, rules and prayer times. It becomes your first plan, and the old data stays untouched in the browser. If you sync, reload the app on **every** device before editing: older versions cannot read the new format.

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

All plans are synced. A device that joins a room keeps its own plans and gets the others. Deleting a plan removes it from every device, but its cloud copy stays in Firestore until you delete it in the console.

If it does not connect: check that the database was created (not just the project), that test-mode rules have not expired after 30 days, that you opened the app over `https://` or `localhost` rather than `file://`, and that no ad blocker or VPN blocks `firestore.googleapis.com`.
