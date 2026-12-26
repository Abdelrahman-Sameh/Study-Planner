const test = require("node:test");
const assert = require("node:assert/strict");
global.window = {};
require("../frontend/scheduler.js");
require("../frontend/store.js");
require("../frontend/importer.js");
require("../frontend/library.js");
require("../frontend/autosave.js");
const E = window.PlannerEngine, S = window.PlannerStore, I = window.PlannerImporter, L = window.PlannerLibrary;

const MON = "2027-01-04";
const rules = (over) => ({ ...S.defaultRules(MON), blocks: [], maxChunk: 0, ...over });
const everyDay = (start, end, budget) => Array.from({ length: 7 }, () => ({ on: true, start, end, budget }));
const task = (id, min1x, over) => ({ id, track: "A", title: id, min1x, note: "", priority: "normal", due: "", ...over });
const slots = (days) => days.flatMap((d) => d.slots.map((s) => ({ ...s, date: d.date })));
const total = (list) => list.reduce((a, s) => a + s.dur, 0);
const stateWith = (over) => ({ ...S.emptyState(MON), planId: "p", ...over });

test("parseDuration", () => {
  const cases = { "45": 45, "45m": 45, "2h": 120, "1.5h": 90, "1h 30m": 90, "1h30": 90, "1:30": 90, "2:14:19": 134, "90 min": 90, "2 hours": 120 };
  for (const [k, v] of Object.entries(cases)) assert.equal(E.parseDuration(k), v, k);
  assert.equal(E.parseDuration("junk", 77), 77);
});

test("days off are skipped and exceptions override the week", () => {
  const r = rules({ exceptions: [{ from: MON, to: MON, off: true, days: [], start: "09:00", end: "17:00", budget: 60 }] });
  assert.equal(E.generateSchedule(r, [task("a", 60)], []).days[0].date, "2027-01-05");
  const fri = E.generateSchedule(rules({ startDate: "2027-01-08" }), [task("a", 60)], []);
  assert.equal(fri.days[0].date, "2027-01-10"); // default week is Sunday to Thursday
});

test("sessions never overlap busy blocks, including after midnight", () => {
  const r = rules({ week: everyDay("22:00", "04:00", 300), blocks: [{ name: "x", start: "00:30", dur: 60, days: [] }, { name: "y", start: "23:45", dur: 30, days: [] }] });
  const out = E.generateSchedule(r, [task("a", 900)], []);
  assert.equal(total(slots(out.days)), 900);
  for (const s of slots(out.days)) for (const b of E.blocksFor(s.date, r)) assert.ok(s.at >= b.end || s.at + s.dur <= b.start);
});

test("a late-night day does not collide with the next early morning", () => {
  const out = E.generateSchedule(rules({ week: everyDay("20:00", "19:00", 1200), breakMin: 0 }), [task("a", 5000)], []);
  const abs = slots(out.days).map((s) => [E.isoToDate(s.date) / 60000 + s.at, s.dur]).sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < abs.length; i++) assert.ok(abs[i][0] >= abs[i - 1][0] + abs[i - 1][1]);
});

test("nothing is silently dropped", () => {
  const ok = E.generateSchedule(rules(), [task("a", 60000)], []);
  assert.equal(total(slots(ok.days)), 60000);
  const none = E.generateSchedule(rules({ week: everyDay("09:00", "17:00", 0) }), [task("a", 60)], []);
  assert.deepEqual(none.unscheduled.map((u) => u.id), ["a"]);
});

test("session limits: respects max length and avoids tiny leftovers", () => {
  const out = slots(E.generateSchedule(rules({ maxChunk: 50, minChunk: 25 }), [task("a", 160)], []).days);
  assert.equal(total(out), 160);
  assert.ok(out.every((s) => s.dur >= 25 && s.dur <= 75));
});

test("balanced mode shares time across any number of categories", () => {
  const q = ["A", "B", "C", "D"].map((t) => task(t, 300, { track: t }));
  const out = slots(E.generateSchedule(rules({ mode: "balanced", maxChunk: 60 }), q, []).days).slice(0, 4);
  assert.deepEqual(out.map((s) => s.track), ["A", "B", "C", "D"]);
});

test("priority, then due date, then list order", () => {
  const q = [task("low", 30, { priority: "low" }), task("n1", 30), task("n2", 30, { due: "2027-02-01" }), task("hi", 30, { priority: "high" })];
  assert.deepEqual(slots(E.generateSchedule(rules(), q, []).days).map((s) => s.itemId), ["hi", "n2", "n1", "low"]);
});

test("replanning keeps finished time across renames, budget and pace changes", () => {
  const q = [task("a", 200), task("b", 40, { title: "Same" }), task("c", 40, { title: "Same" })];
  const first = E.generateSchedule(rules({ week: everyDay("09:00", "17:00", 95) }), q, []).days;
  first[0].slots[0].done = true;
  q[0].title = "Renamed";
  const again = slots(E.generateSchedule(rules({ week: everyDay("09:00", "17:00", 50) }), q, first).days);
  assert.equal(total(again.filter((s) => s.done)), 95);
  assert.equal(total(again.filter((s) => s.itemId === "a")), 200);
  assert.ok(again.filter((s) => s.itemId === "a").every((s) => s.title.startsWith("Renamed")));
  assert.equal(again.filter((s) => s.title === "Same" && s.done).length, 0);

  const all = E.generateSchedule(rules(), [task("a", 134)], []).days;
  all[0].slots.forEach((s) => (s.done = true));
  assert.equal(slots(E.generateSchedule(rules({ speed: 0.5 }), [task("a", 134)], all).days).length, 1);
});

test("replanning moves missed work to now, keeps pinned slots and comments", () => {
  const q = [task("a", 60), task("b", 60)];
  const first = E.generateSchedule(rules(), q, []).days;
  first[0].slots[0].comment = "remember";
  first[0].slots.push({ id: "ev", itemId: "", track: "Event", title: "Dentist", note: "", at: 600, dur: 60, credit: 0, done: false, pinned: true, comment: "", mt: 0 });
  assert.equal(E.missedSlots(first, "2027-01-05", 0).length, 2);
  const out = slots(E.generateSchedule(rules(), q, first, { today: MON, nowMin: 542 }).days);
  // 09:02 rounds up to 09:05; the 45m before the dentist is used, the rest of "a" follows it.
  assert.deepEqual(out.map((s) => [s.title, s.at]), [["a (1/2)", 545], ["Dentist", 600], ["a (2/2)", 670], ["b", 705]]);
  assert.equal(out.find((s) => s.itemId === "a").comment, "remember");
});

test("a postponed task waits for its date while others go ahead", () => {
  const q = [task("a", 60, { from: "2027-01-06", priority: "high" }), task("b", 60)];
  assert.deepEqual(slots(E.generateSchedule(rules(), q, []).days).map((s) => [s.itemId, s.date]), [["b", MON], ["a", "2027-01-06"]]);
  const later = E.generateSchedule(rules(), [task("a", 60, { from: "2027-06-01" })], []);
  assert.deepEqual([later.days[0].date, later.unscheduled.length], ["2027-06-01", 0]);
});

test("shortening a pinned session plans the difference elsewhere", () => {
  const q = [task("a", 60)];
  const days = E.generateSchedule(rules(), q, []).days;
  Object.assign(days[0].slots[0], { pinned: true, dur: 20, credit: 20 });
  assert.equal(total(slots(E.generateSchedule(rules(), q, days).days)), 60);
});

test("late tasks are reported", () => {
  const q = [task("a", 1000, { due: MON })];
  assert.equal(E.lateItems(E.generateSchedule(rules(), q, []).days, q)[0].id, "a");
});

test("merge: newest edit per slot wins, so unchecking sticks, and both sides converge", () => {
  const base = stateWith({ rev: 1, updatedAt: 10, queue: [task("a", 60), task("b", 60)] });
  base.schedule = E.generateSchedule(rules(), base.queue, []).days;
  base.schedule[0].slots[0].done = true; base.schedule[0].slots[0].mt = 5;
  const a = S.clone(base), b = S.clone(base);
  Object.assign(a.schedule[0].slots[0], { done: false, mt: 20 }); a.rev = 2; a.updatedAt = 20;
  Object.assign(b.schedule[0].slots[1], { done: true, mt: 21 }); b.rev = 2; b.updatedAt = 21;
  const m = S.merge(a, b, 30);
  assert.deepEqual(m.state.schedule[0].slots.map((s) => s.done), [false, true]);
  assert.ok(m.push && m.changed);
  const back = S.merge(b, m.state, 31);
  assert.deepEqual(back.state, m.state);
  assert.equal(back.push, false);
});

test("merge: offline edits are pushed", () => {
  const remote = stateWith({ rev: 3, updatedAt: 3 });
  assert.equal(S.merge(stateWith({ rev: 5, updatedAt: 5 }), remote, 9).push, true);
});

const memory = () => {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => void m.set(k, String(v)), removeItem: (k) => void m.delete(k), m };
};
const named = (planId, name) => stateWith({ planId, rules: { ...rules(), name } });

test("library: plans are stored side by side", () => {
  const lib = L.create(memory());
  lib.write(named("a", "Old"));
  lib.write(named("b", "New"));
  lib.setCurrent("b");
  lib.write(named("a", "Renamed"));
  assert.deepEqual(lib.list(), [{ id: "a", name: "Renamed" }, { id: "b", name: "New" }]);
  assert.deepEqual([lib.index().current, lib.read("a").rules.name, lib.read("b").rules.name], ["b", "Renamed", "New"]);
  lib.remove("a");
  assert.deepEqual([lib.list().length, lib.read("a"), lib.index().plans.a.deleted], [1, null, true]);
  lib.write(named("a", "Back"));
  assert.equal(lib.list().length, 2);
});

test("library: a full storage does not leave a broken entry", () => {
  const st = memory(), lib = L.create(st), set = st.setItem;
  st.setItem = (k, v) => { if (k.includes("plan_")) throw new Error("full"); set(k, v); };
  assert.throws(() => lib.write(named("a", "A")));
  assert.equal(lib.list().length, 0);
});

test("library: comparing with the cloud, the newest add or delete wins", () => {
  const on = (mt) => ({ mt }), off = (mt) => ({ mt, deleted: true });
  assert.deepEqual(L.diff(
    { same: on(1), mine: on(1), goneThere: on(1), goneHere: off(5), restored: on(9), gone: off(1) },
    { same: on(1), theirs: on(1), goneThere: off(5), goneHere: on(1), restored: off(5), gone: off(1), never: off(1) }),
  { fetch: ["theirs"], remove: ["goneThere"], announce: ["goneHere", "restored", "mine"] });
});

test("plan files get safe, unique names", () => {
  const f = window.PlannerAutosave.fileName;
  assert.equal(f("Rust, C++ & CCNA", []), "Rust, C++ & CCNA.json");
  assert.equal(f('a/b:c*"?.', []), "a b c.json");
  assert.equal(f("My plan", ["my plan.JSON".toLowerCase(), "My plan (2).json"]), "My plan (3).json");
  assert.deepEqual([f("  ", []), f("con", [])], ["Plan.json", "con plan.json"]);
});

test("normalize repairs bad data and rejects foreign files", () => {
  assert.throws(() => S.normalize({ hello: 1 }, MON));
  assert.throws(() => S.normalize({ version: 99, schedule: [] }, MON));
  const n = S.normalize({ version: 2, rules: { speed: "x", week: [null], startDate: "2027-99-99" }, queue: [{ id: 1, min1x: "1h" }, { id: 1 }, null], schedule: [{ date: "bad" }] }, MON);
  assert.equal(n.rules.speed, 1);
  assert.equal(n.rules.startDate, MON);
  assert.equal(n.queue.length, 2);
  assert.notEqual(n.queue[0].id, n.queue[1].id);
  assert.deepEqual(S.normalize(S.clone(n), MON), n);
});

test("v1 plans migrate with progress, rules and manual sprints", () => {
  const v1 = {
    rev: 7, updatedAt: 70, notes: "n",
    rules: { startDate: "2026-12-25", vacEnd: "2027-01-03", weeklyOffDays: [5, 6], vacStart: "10:30", friStart: "14:00", workStart: "22:00", prayerBuffer: 45, speed: 1.25, vacBudget: 210, workBudget: 95, scheduleMode: "parallel", prayers: [{ name: "Asr", time: "14:50" }] },
    queue: [{ id: "x", track: "Rust", title: "X", min1x: 134 }],
    schedule: [{ id: "d1", date: "2026-12-28", slots: [
      { id: "2026-12-28-0", start: "23:30", end: "00:30", dur: 60, title: "X (Pt 1)", track: "Rust", done: true },
      { id: "d1-1766700000000", start: "00:40", end: "01:10", dur: 30, title: "Custom Sprint", track: "Custom" }] }]
  };
  const n = S.normalize(v1, MON);
  const [a, b] = n.schedule[0].slots;
  assert.deepEqual([a.itemId, a.done, a.credit, b.at, b.pinned], ["x", true, 75, 1480, true]);
  assert.equal(E.dayPlan("2027-01-01", n.rules).start, 840);
  assert.equal(E.dayPlan("2026-12-28", n.rules).start, 630);
  assert.equal(E.dayPlan("2027-01-04", n.rules).start, 1320);
  assert.equal(n.rules.blocks[0].dur, 45);
  assert.deepEqual(S.normalize(v1, MON).schedule, n.schedule);
});

test("version 2 plans migrate and keep their settings", () => {
  const n = S.normalize({ version: 2, planId: "k", rev: 4, rules: { name: "Mine" }, queue: [{ id: "a", title: "A", min1x: 60 }], schedule: [] }, MON);
  assert.deepEqual([n.version, n.planId, n.rev, n.rules.name, n.rules.auto, n.queue[0].kind, n.queue[0].from], [4, "k", 4, "Mine", false, "task", ""]);
});

const ctx = (over) => ({ rules: S.defaultRules(MON), today: MON, ...over });
test("quick add", () => {
  const q = S.parseQuickAdd("Write report 1h 30m #work !high due:2027-01-15 from:tomorrow https://x.io/a", ctx());
  assert.deepEqual([q.title, q.min1x, q.track, q.priority, q.due, q.from, q.link], ["Write report", 90, "work", "high", "2027-01-15", "2027-01-05", "https://x.io/a"]);
  assert.equal(S.parseQuickAdd("Read chapter 5", ctx()).title, "Read chapter 5");
  assert.equal(S.parseQuickAdd("Call mum due:thu", ctx()).due, "2027-01-07");
  const b = S.parseQuickAdd("Clean Code 464 pages", ctx());
  assert.deepEqual([b.title, b.min1x, b.kind], ["Clean Code", 928, "book"]);
  assert.equal(S.parseQuickAdd("  #x ", ctx()), null);
  assert.equal(S.newTask({ title: "x", link: "javascript:alert(1)" }).link, "");
});

test("stories: steps inherit dates and priority, and progress adds up", () => {
  const st = stateWith({ rules: rules(), stories: [{ id: "y", title: "Big", track: "A", note: "", priority: "high", due: "2027-02-01", from: "2027-01-06" }] });
  st.queue = [task("solo", 60), task("s1", 60, { storyId: "y" }), task("s2", 600, { storyId: "y", due: "2027-01-07" })];
  const plan = S.planQueue(st);
  assert.equal(plan[0], st.queue[0]);
  assert.deepEqual(plan.slice(1).map((q) => [q.due, q.from, q.priority]), [["2027-02-01", "2027-01-06", "high"], ["2027-01-07", "2027-01-06", "high"]]);
  st.schedule = E.generateSchedule(st.rules, plan, []).days;
  st.schedule.forEach((d) => d.slots.forEach((s) => { if (s.itemId === "s1") s.done = true; }));
  const p = S.storyProgress(st, "y");
  assert.deepEqual([p.steps, p.stepsDone, p.mins, p.minsDone], [2, 1, 660, 60]);
  assert.ok(p.finish >= "2027-01-06");
  const n = S.normalize(S.clone(st), MON);
  assert.deepEqual([n.stories.length, n.queue[1].storyId], [1, "y"]);
  st.stories = [];
  assert.equal(S.normalize(S.clone(st), MON).queue[1].storyId, ""); // no dangling link
});

test("splitEvenly adds up exactly", () => {
  const parsed = S.splitEvenly(2401, 7).map((l) => S.parseQuickAdd(l, ctx()));
  assert.equal(parsed.length, 7);
  assert.equal(parsed.reduce((a, t) => a + t.min1x, 0), 2401);
  assert.equal(S.splitEvenly(20, 50).length, 4);
});

test("import: pasted list", () => {
  const out = I.textToTasks("Networking:\n- Lesson 1 (12:34)\n* [ ] Lesson 2 1:02:03\n# Books\nSICP 100 pages\nNo length", S.defaultRules(MON), MON);
  assert.deepEqual(out.map((t) => [t.track, t.title, t.min1x, t.kind, t.guessed]), [
    ["Networking", "Lesson 1", 13, "video", false], ["Networking", "Lesson 2", 62, "video", false],
    ["Books", "SICP", 200, "book", false], ["Books", "No length", 30, "task", true]]);
});

test("import: csv", () => {
  const out = I.textToTasks('Title,Category,Length,Due,Type\n"One, two",Work,1h 30m,2027-02-01,video\n,x,1h,,\nThree,,,,', S.defaultRules(MON), MON);
  assert.deepEqual(out.map((t) => [t.title, t.track, t.min1x, t.due, t.kind, t.guessed]), [
    ["One, two", "Work", 90, "2027-02-01", "video", false], ["Three", "Imported", 30, "", "task", true]]);
});

test("import: files by file or by folder", () => {
  const files = [["C/1 Intro/a_b.mp4", "video", 10.4], ["C/1 Intro/c.mp4", "video", 20], ["C/2/d.pdf", "book", 0]].map(([path, kind, mins]) => ({ path, kind, mins }));
  const r = S.defaultRules(MON);
  assert.deepEqual(I.filesToTasks(files, "file", r).map((t) => [t.track, t.title, t.min1x, t.guessed]), [
    ["C", "1 Intro / a b", 10, false], ["C", "1 Intro / c", 20, false], ["C", "2 / d", 30, true]]);
  assert.deepEqual(I.filesToTasks(files, "folder", r).map((t) => [t.title, t.min1x, t.note]), [["1 Intro", 30, "2 files"], ["2", 30, "1 file"]]);
  assert.equal(I.countPdfPages("<< /Type /Pages /Kids [1 0 R] /Count 12 >> << /Type /Page >>"), 12);
  assert.equal(I.kindOf("x/y.MKV"), "video");
});

test("ics escapes text, folds lines and rolls over midnight", () => {
  const st = stateWith({});
  st.schedule = [{ date: "2026-12-31", slots: [{ id: "a", track: "T", title: "One, two; " + "é".repeat(80), note: "l1\nl2", comment: "", at: 1430, dur: 30, done: false }] }];
  const ics = S.toICS(st, new Date(0));
  assert.match(ics, /DTSTART:20261231T235000\r\nDTEND:20270101T002000/);
  assert.match(ics, /SUMMARY:One\\, two\\;/);
  assert.match(ics, /l1\\nl2/);
  assert.ok(ics.split("\r\n").every((l) => Buffer.byteLength(l) <= 75));
});
