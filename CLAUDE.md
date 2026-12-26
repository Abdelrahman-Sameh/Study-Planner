# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Overview

Generic time planner: a static, dependency-free web app (vanilla JS, no build step, no package.json) that schedules a task list into the user's available hours. GitHub Pages serves it from `master` / root, so pushing to `master` deploys. `index.html` and `sw.js` must stay at the root, with relative asset paths.

Keep it generic: no built-in courses, categories or personal routines in the code. Presets belong in `TEMPLATES` / `BLOCK_PRESETS` in `store.js`, full plans in `examples/`.

## Commands

```bash
python -m http.server 5500                      # serve (service worker and sync need http, not file://)
node --test                                     # all tests
node --test --test-name-pattern="merge"         # tests matching a name
node --check frontend/app.js                    # syntax check; app.js has no unit tests
```

There is no linter. Tests load the browser scripts by setting `global.window = {}` before `require`.

## Architecture

Scripts load in this order, each an IIFE in ES5 style:

1. `frontend/scheduler.js` → `window.PlannerEngine`: time math, availability, `generateSchedule`. Pure.
2. `frontend/store.js` → `window.PlannerStore`: defaults, presets, `normalize` (validation and v1 migration), sync `merge`, quick-add parsing, `.ics`. Pure.
3. `frontend/importer.js` → `window.PlannerImporter`: folders, files, CSV and pasted text to tasks. New material types are one entry in `KINDS`. Only file measuring touches the browser.
4. `frontend/calendar.js` → `window.PlannerCalendar`: week view with drag and resize. Reports through callbacks and never changes state.
5. `frontend/library.js` → `window.PlannerLibrary`: the set of plans in localStorage, and `diff` for syncing that set. Takes the storage as an argument, so it is testable.
6. `frontend/autosave.js` → `window.PlannerAutosave`: writes each plan to its own JSON file in a picked folder (File System Access API). One-way; files are matched by the `planId` inside them, and files it does not recognise are never changed.
7. `frontend/app.js`: the `state` object (the open plan), rendering, dialogs, localStorage, Firestore. Exposes nothing.

Buttons use `data-action` (looked up in the `actions` map in `app.js`) or `data-tab`. Build DOM with `el()`, never `innerHTML`: titles and notes can come from imports or the cloud.

New frontend files must be added to `FILES` in `sw.js`, or offline mode breaks.

### State (version 4)

`{ version, planId, rev, updatedAt, notes, notesMt, dirty, rules, stories, queue, schedule }`, one per plan. Each is stored under `time_planner_plan_<planId>`, with the index in `time_planner_plans`. `study_planner_app_v1`/`_v2` are single-plan leftovers: read once, never written. Code that writes a plan to storage must also call `files.save(plan)` (`persist()` does). Switch plans only through `showPlan()`, which pushes pending edits and drops the old plan's Undo.

- `queue` (tasks; `min1x` = estimated minutes) and `rules` are inputs; `schedule` (days of slots) is output that the user also edits directly.
- A story is only a grouping: its steps are ordinary tasks with `storyId`. The scheduler never sees stories; always pass it `planQueue(state)`, which applies the story's dates and priority to its steps.
- Slot times are `at` + `dur` in minutes from the day's midnight. `at` can exceed 1440 for sessions after midnight that belong to the previous day's window.
- `slot.itemId` links to a task, never by title. `slot.credit` is how much of the task's `min1x` the slot covers, so finished work survives changes of pace, budget or duration.
- All data from storage, files or the cloud must pass through `normalize()`. A new field has to be added there or it is silently dropped. Create tasks with `newTask()`.
- For a format change, raise `VERSION` and add a step to `MIGRATIONS` in `store.js`. Older app versions refuse newer data, and sync stops rather than overwrite it.

To change state: mutate it, then `changed()` (save and render). Use `inputsChanged()` for rules and tasks, which replans at once or, when `rules.auto` is off, sets `dirty`. Use `undoable()` for anything that removes or replans (inside it, `inputsEdited()` replaces `inputsChanged()`). Set `slot.mt` via `touch()` when changing `done` or `comment`.

### Scheduling

- `generateSchedule` keeps `done` and `pinned` slots exactly in place, subtracts their credit, and lays out the rest from now. Work with no free time within three years is returned in `unscheduled`, not dropped.
- For each date, `dayPlan` takes the first matching exception, else the weekday. Busy time includes blocks and slots of the neighbouring days, because windows can cross midnight.
- Task order: priority, due date, list order. `balanced` mode gives each category its own lane and picks the one with the least time so far.
- A manual move pins the slot and replans everything else (`moveSlot`). Changing its length also changes its `credit`, so the difference is planned elsewhere; finishing early keeps the credit.
- `task.from` means "not before" and is how postponing works.

### Sync

In the Firestore collection `timetables`, `ROOM~index` lists the plans and `ROOM~p~<planId>` holds one plan each; the document `ROOM` is from single-plan versions and is only read. The Firebase SDK is loaded from the CDN only when connecting. Only the open plan has a live listener; the others are merged on connect and when the index changes.

- `merge` takes the plan from the newer side (`rev`, then `updatedAt`), then overlays each slot's `done`/`comment` and the notes by their own newest timestamp. It only pushes back when it added something, which prevents ping-pong between devices.
- Plans are matched by `planId`; different ids are different plans and never merge. Migrated v1 plans all share the id `"v1"`, so two devices that migrated the same plan do merge.
- Deleted plans stay in the index as markers, and `diff` lets the newest add or delete win. A plan edited after it was deleted elsewhere is kept.
- A plan still blank when the device joins a room is dropped in favour of the cloud's plans.
- Firestore's own cache is deliberately unused: localStorage is the offline copy. The flush/wake listeners work around iOS Safari suspending background tabs.
