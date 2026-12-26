/* UI, persistence and optional Firestore sync. Planning logic lives in scheduler.js / store.js. */
(function () {
  var E = window.PlannerEngine, S = window.PlannerStore, I = window.PlannerImporter, C = window.PlannerCalendar;
  var L = window.PlannerLibrary, lib = L.create(localStorage);
  var files = window.PlannerAutosave.create(showFiles), filesState = { state: "off" };
  var OLD_KEYS = ["study_planner_app_v2", "study_planner_app_v1"]; // single-plan storage: read once, never written
  var SYNC_CFG_KEY = "study_planner_firebase_v1";
  var THEME_KEY = "study_planner_theme";
  var VIEW_KEY = "study_planner_view";
  var NOTIFY_KEY = "study_planner_notify";
  var DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  var PRIORITIES = [["high", "High"], ["normal", "Normal"], ["low", "Low"]];
  var COLORS = 8; // .c0 .. .c7 in styles.css

  // --- Helpers ---
  function $(id) { return document.getElementById(id); }

  /** el("div", { class: "x", onclick: fn }, child, "text") — user text only ever becomes text nodes. */
  function el(tag, props) {
    var node = document.createElement(tag);
    Object.keys(props || {}).forEach(function (k) {
      var v = props[k];
      if (v === undefined || v === null || v === false) return;
      if (k.slice(0, 2) === "on") node.addEventListener(k.slice(2), v);
      else if (k === "value" || k === "checked") node[k] = v;
      else node.setAttribute(k, v === true ? "" : v);
    });
    for (var i = 2; i < arguments.length; i++) {
      var kids = [].concat(arguments[i]);
      kids.forEach(function (c) { if (c || c === 0) node.append(c); });
    }
    return node;
  }
  function field(label, input) { return el("label", { class: "field" }, el("span", {}, label), input); }
  function options(select, pairs, value) {
    pairs.forEach(function (p) { select.append(el("option", { value: p[0] }, p[1])); });
    select.value = value;
    return select;
  }
  function todayISO() { return E.dateToIso(new Date()); }
  function nowMin() { var d = new Date(); return d.getHours() * 60 + d.getMinutes(); }
  function prettyDate(iso) {
    return E.isoToDate(iso).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  }
  function range(slot) { return E.fmtTime(slot.at) + "–" + E.fmtTime(slot.at + slot.dur); }

  // --- State ---
  function readPlan(id) {
    var raw = lib.read(id);
    return raw && S.normalize(raw, todayISO());
  }
  function loadState() {
    var plans = lib.list(), current = lib.index().current;
    var ids = [current].concat(plans.map(function (p) { return p.id; })).filter(Boolean);
    for (var i = 0; i < ids.length; i++) {
      // A plan that cannot be read stays stored untouched; the next one is opened instead.
      try { var s = readPlan(ids[i]); if (s) return s; } catch (e) { console.error("Could not read plan " + ids[i], e); }
    }
    for (var k = 0; k < OLD_KEYS.length && !ids.length; k++) {
      try {
        var raw = localStorage.getItem(OLD_KEYS[k]);
        if (raw) return S.normalize(JSON.parse(raw), todayISO());
      } catch (e) { console.error("Could not read the old plan in " + OLD_KEYS[k], e); }
    }
    return S.emptyState(todayISO());
  }

  var state = loadState();
  var openDays = {}, openTasks = {}, openStories = {};
  var calStart = "", view = "week";
  var unscheduled = [];
  var cloud = null, pushTimer = null;

  function persist() {
    files.save(state);
    try { lib.write(state); lib.setCurrent(state.planId); }
    catch (e) { toast("Could not save on this device: storage is full or blocked"); }
  }
  /** Call after every local change to `state`. */
  function save() {
    state.rev += 1;
    state.updatedAt = Date.now();
    persist();
    if (cloud && cloud.ready) {
      setSyncUI("Syncing…", "badge-warn");
      clearTimeout(pushTimer);
      pushTimer = setTimeout(push, 400);
    }
  }
  function changed() { save(); renderAll(); }
  /** For edits to rules or tasks: replans right away, or marks the schedule outdated if the user turned that off. */
  function inputsChanged(rerender) {
    if (state.rules.auto) replan(); else state.dirty = true;
    save();
    renderStats();
    renderBanners();
    renderToday();
    renderSchedule();
    if (rerender) renderPlanner();
  }
  /** Same as inputsChanged, for use inside undoable(), which saves and renders by itself. */
  function inputsEdited() { if (state.rules.auto) replan(); else state.dirty = true; }
  function touch(slot) { slot.mt = Date.now(); }

  /** Runs `fn`, then offers to put back the plan as it was before. */
  function undoable(message, fn) {
    var before = S.clone(state);
    fn();
    changed();
    toast(message, function () {
      if (before.planId !== state.planId) return;
      before.rev = state.rev;
      state = before;
      unscheduled = [];
      changed();
    });
  }

  function replan() {
    var out = E.generateSchedule(state.rules, S.planQueue(state), state.schedule, { today: todayISO(), nowMin: nowMin() });
    state.schedule = out.days;
    state.dirty = false;
    unscheduled = out.unscheduled;
  }

  var toastTimer;
  function toast(msg, undo) {
    var t = $("toast");
    t.textContent = "";
    t.append(msg);
    if (undo) t.append(el("button", { class: "btn btn-sm", onclick: function () { t.classList.remove("show"); undo(); } }, "Undo"));
    t.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove("show"); }, undo ? 8000 : 3500);
  }

  // --- Shared pieces ---
  function trackNames() {
    var names = [];
    function add(x) { if (x.track && names.indexOf(x.track) === -1) names.push(x.track); }
    state.queue.forEach(add);
    state.schedule.forEach(function (d) { d.slots.forEach(add); });
    state.stories.forEach(add);
    state.rules.categories.forEach(function (c) { add({ track: c.name }); });
    return names;
  }
  function color(track, names) {
    var own = state.rules.categories.find(function (c) { return c.name === track; });
    return "c" + (own ? own.color : Math.max(0, names.indexOf(track)) % COLORS);
  }
  function taskOf(slot) { return state.queue.find(function (q) { return q.id === slot.itemId; }); }
  function storyOf(task) { return task && state.stories.find(function (s) { return s.id === task.storyId; }); }
  function findSlot(id) {
    for (var i = 0; i < state.schedule.length; i++) {
      var s = state.schedule[i].slots.find(function (x) { return x.id === id; });
      if (s) return { day: state.schedule[i], slot: s };
    }
    return null;
  }

  function slotRow(day, slot, names) {
    var task = taskOf(slot), story = storyOf(task), kind = task && task.kind !== "task" && I.KINDS[task.kind];
    return el("div", { class: "slot-row " + color(slot.track, names) + (slot.done ? " done" : "") },
      el("input", { type: "checkbox", checked: slot.done, "aria-label": "Done: " + slot.title, onchange: function () {
        slot.done = !slot.done; touch(slot); changed();
      } }),
      el("div", { class: "slot-main" },
        el("div", { class: "slot-title" }, slot.title),
        el("div", { class: "slot-meta" },
          el("span", { class: "slot-time" }, range(slot) + " · " + E.fmtDuration(slot.dur)),
          el("span", { class: "tag" }, slot.track),
          story && el("span", {}, story.title),
          kind && el("span", {}, kind.label),
          slot.pinned && el("span", { class: "tag plain" }, "Pinned"),
          task && task.link && el("a", { href: task.link, target: "_blank", rel: "noopener noreferrer" }, "Open link"),
          slot.note && el("span", {}, slot.note)),
        slot.comment && el("div", { class: "slot-comment" }, slot.comment)),
      el("button", { class: "btn btn-sm no-print", "aria-label": "Edit " + slot.title, onclick: function () { openSlot(slot.id); } }, "Edit"));
  }

  /** Puts a session at a chosen time, pins it there, and lets the rest of the plan flow around it. */
  function moveSlot(id, date, at, dur) {
    undoable("Moved. The rest was rearranged", function () { place(id, date, at, dur); replan(); });
  }
  function place(id, date, at, dur) {
    var f = findSlot(id);
    if (!f) return;
    f.day.slots.splice(f.day.slots.indexOf(f.slot), 1);
    // A shorter or longer session covers less or more of its task; the difference is planned elsewhere.
    if (f.slot.itemId && !f.slot.done && dur !== f.slot.dur) f.slot.credit = dur * state.rules.speed;
    f.slot.at = at; f.slot.dur = dur; f.slot.pinned = true;
    addSlot(date, f.slot);
    dropEmptyDays();
  }

  // --- Session dialog (edit, or add when editing.id is empty) ---
  var editing = null;
  function openSlot(id) {
    var f = findSlot(id);
    if (!f) return;
    var today = todayISO(), task = taskOf(f.slot);
    editing = { id: id };
    $("slotHeading").textContent = f.slot.title;
    $("slotTaskField").hidden = true;
    $("slotTitleField").hidden = !!task;
    $("slotPinField").hidden = f.slot.done;
    $("slotFinish").hidden = f.slot.done;
    $("slotPostpone").hidden = !task || f.slot.done;
    $("slotRemove").hidden = false;
    fillSlotForm(f.slot.title, f.day.date, f.slot.at, f.slot.dur, f.slot.comment, f.slot.pinned);
    $("slotPostpone").textContent = f.day.date > today ? "Not on this day" : "Not today";
    $("slotDialog").showModal();
  }
  function newSlot(date, at) {
    editing = { id: "" };
    $("slotHeading").textContent = "Add to the schedule";
    $("slotTaskField").hidden = $("slotTitleField").hidden = false;
    $("slotPinField").hidden = $("slotFinish").hidden = $("slotPostpone").hidden = $("slotRemove").hidden = true;
    $("slotTask").replaceChildren();
    options($("slotTask"), [["", "Event (meeting, appointment…)"]].concat(state.queue.map(function (q) { return [q.id, q.track + ": " + q.title]; })), "");
    fillSlotForm("", date, at, 60, "", true);
    $("slotDialog").showModal();
    $("slotTitle").focus();
  }
  function fillSlotForm(title, date, at, dur, comment, pinned) {
    $("slotTitle").value = title;
    $("slotDate").value = date;
    $("slotStart").value = E.fmtTime(at);
    $("slotDur").value = E.fmtDuration(dur);
    $("slotComment").value = comment;
    $("slotPin").checked = pinned;
  }
  /** An early-morning time on a day whose hours run past midnight means the night that follows. */
  function startOn(date, hhmm) {
    var at = E.toMin(hhmm), plan = E.dayPlan(date, state.rules);
    return plan.end > 1440 && at + 1440 < plan.end && at < plan.start ? at + 1440 : at;
  }
  $("slotTask").addEventListener("change", function () { $("slotTitleField").hidden = !!this.value; });
  $("slotForm").addEventListener("submit", function (e) {
    var action = (e.submitter && e.submitter.value) || "save";
    if (action === "cancel") return;
    var date = $("slotDate").value, start = $("slotStart").value, comment = $("slotComment").value.trim(), title = $("slotTitle").value.trim();
    var f = editing.id && findSlot(editing.id);
    if (editing.id && !f) return toast("That session no longer exists");
    var dur = Math.min(1440, E.parseDuration($("slotDur").value, f ? f.slot.dur : 60));

    if (!f) {
      var task = state.queue.find(function (q) { return q.id === $("slotTask").value; });
      undoable("Added to " + prettyDate(date), function () {
        addSlot(date, {
          id: S.uid("e"), itemId: task ? task.id : "", track: task ? task.track : "Event", title: task ? task.title : title || "Event", note: task ? task.note : "",
          at: startOn(date, start), dur: dur, credit: task ? dur * state.rules.speed : 0, done: false, pinned: true, comment: comment, mt: comment ? Date.now() : 0
        });
        replan();
      });
    } else if (action === "remove") {
      undoable(f.slot.itemId ? "Session removed. Its work is planned again when the schedule updates" : "Event removed", function () {
        f.day.slots.splice(f.day.slots.indexOf(f.slot), 1);
        dropEmptyDays();
      });
    } else if (action === "finish") {
      undoable("Finished. Later work moves up", function () {
        var spent = nowMin() - f.slot.at;
        if (f.day.date === todayISO() && spent >= 5 && spent < f.slot.dur) f.slot.dur = spent;
        f.slot.done = true;
        touch(f.slot);
        replan();
      });
    } else if (action === "postpone") {
      undoable("Postponed", function () {
        var base = f.day.date > todayISO() ? f.day.date : todayISO();
        taskOf(f.slot).from = E.addDays(base, 1);
        f.day.slots.splice(f.day.slots.indexOf(f.slot), 1);
        replan();
      });
    } else {
      var at = E.fmtTime(f.slot.at) === start && date === f.day.date ? f.slot.at : startOn(date, start);
      var moved = date !== f.day.date || at !== f.slot.at || dur !== f.slot.dur;
      undoable(moved ? "Moved. The rest was rearranged" : "Saved", function () {
        if (comment !== f.slot.comment) { f.slot.comment = comment; touch(f.slot); }
        if (!f.slot.itemId && title) f.slot.title = title;
        if (moved) { place(f.slot.id, date, at, dur); replan(); } else f.slot.pinned = $("slotPin").checked;
      });
    }
  });

  // --- Last-minute changes ---
  function interrupt(mins) {
    var today = todayISO(), now = nowMin(), plan = E.dayPlan(today, state.rules);
    if (mins === "rest") mins = Math.max(5, (plan.on && plan.end > now ? plan.end : 1440) - now);
    undoable("Rescheduled around it", function () {
      addSlot(today, { id: S.uid("e"), itemId: "", track: "Busy", title: "Something came up", note: "", at: now, dur: mins, credit: 0, done: false, pinned: true, comment: "", mt: 0 });
      replan();
    });
  }
  function extraTime(mins) {
    var today = todayISO(), now = nowMin(), plan = E.dayPlan(today, state.rules);
    var used = state.schedule.reduce(function (a, d) {
      return d.date !== today ? a : d.slots.reduce(function (b, s) { return b + (s.itemId && (s.done || s.pinned) ? s.dur : 0); }, a);
    }, 0);
    var open = plan.on && plan.end > now;
    undoable("Added " + E.fmtDuration(mins) + " today", function () {
      state.rules.exceptions.unshift({
        id: S.uid("x"), name: "Extra time", from: today, to: today, off: false, days: [],
        start: E.fmtTime(open ? plan.start : now), end: E.fmtTime((open ? plan.end : now) + mins),
        budget: Math.min(1440, open ? plan.budget + mins : used + mins)
      });
      replan();
    });
  }

  function addSlot(date, slot) {
    var day = state.schedule.find(function (d) { return d.date === date; });
    if (!day) {
      day = { id: date, date: date, slots: [] };
      state.schedule.push(day);
      state.schedule.sort(function (a, b) { return a.date < b.date ? -1 : 1; });
    }
    day.slots.push(slot);
    E.sortSlots(day.slots);
  }
  function dropEmptyDays() { state.schedule = state.schedule.filter(function (d) { return d.slots.length; }); }

  function takeDayOff(date) {
    undoable(prettyDate(date) + " is now a day off", function () {
      state.rules.exceptions.unshift({ id: S.uid("x"), name: "Day off", from: date, to: date, off: true, days: [], start: "09:00", end: "17:00", budget: 0 });
      replan();
    });
  }

  // --- Rendering ---
  function renderStats() {
    var total = 0, done = 0, left = 0, week = 0, finish = "", today = todayISO(), weekEnd = E.addDays(today, 7);
    state.schedule.forEach(function (d) {
      d.slots.forEach(function (s) {
        if (!s.itemId) return; // events are not work to finish
        total++;
        if (s.done) { done++; return; }
        left += s.dur;
        if (d.date >= today && d.date < weekEnd) week += s.dur;
        finish = d.date;
      });
    });
    var pct = total ? Math.round(done / total * 100) : 0;
    $("statDone").textContent = done + "/" + total;
    $("statWeek").textContent = E.fmtDuration(week);
    $("statLeft").textContent = E.fmtDuration(left);
    $("statFinish").textContent = finish ? prettyDate(finish) : "—";
    $("progressLabel").textContent = pct + "%";
    $("progressBar").style.width = pct + "%";
    $("overview").hidden = !total;
  }

  function banner(kind, text, label, action) {
    return el("div", { class: "note-box " + kind }, el("span", {}, text),
      label && el("button", { class: "btn btn-sm btn-primary", onclick: action }, label));
  }
  function doReplan() { undoable("Schedule updated", replan); }
  function renderBanners() {
    var box = $("banners"), out = [];
    if (filesState.state === "paused") out.push(banner("warn", "Saving your plans to the folder “" + filesState.folder + "” is paused until you allow it again.", "Continue saving", resumeFiles));
    if (filesState.state === "error") out.push(banner("warn", "Your plans could not be saved to the folder “" + filesState.folder + "”: " + filesState.message, "Try again", resumeFiles));
    var missed = E.missedSlots(state.schedule, todayISO(), nowMin()).length;
    if (state.dirty) out.push(banner("", "Your tasks or availability changed. Update the schedule to match.", "Update schedule", doReplan));
    else if (missed) out.push(banner("warn", missed + (missed === 1 ? " session was" : " sessions were") + " missed. Move the work to your next free time?", "Reschedule", doReplan));
    E.lateItems(state.schedule, state.queue).forEach(function (l) {
      out.push(banner("warn", "“" + l.title + "” is due " + prettyDate(l.due) + " but finishes " + prettyDate(l.finish) + "."));
    });
    state.stories.forEach(function (s) {
      var finish = s.due && S.storyProgress(state, s.id).finish;
      if (finish > s.due) out.push(banner("warn", "Story “" + s.title + "” is due " + prettyDate(s.due) + " but finishes " + prettyDate(finish) + "."));
    });
    if (unscheduled.length) {
      out.push(banner("warn", "No free time found for: " + unscheduled.map(function (u) { return u.title + " (" + E.fmtDuration(u.mins) + ")"; }).join(", ") + ". Add availability in Planner."));
    }
    box.replaceChildren.apply(box, out);
  }

  function renderToday() {
    var box = $("todayContent"), today = todayISO(), names = trackNames();
    var day = state.schedule.find(function (d) { return d.date === today; });
    if (!state.queue.length && !state.schedule.length) {
      box.replaceChildren(el("div", { class: "card" },
        el("h2", {}, "Plan your time"),
        el("ol", { class: "steps" },
          el("li", {}, "Type a task above, with how long it takes. It gets the next free time."),
          el("li", {}, "Set your weekly hours and busy times in Planner."),
          el("li", {}, "Tick sessions off. If you miss some, reschedule them in one click."))));
      return;
    }
    var next = !day && state.schedule.find(function (d) { return d.date > today && d.slots.some(function (s) { return !s.done; }); });
    var show = day || next;
    if (!show) {
      box.replaceChildren(el("div", { class: "card" }, el("h2", {}, "Nothing scheduled"), el("p", { class: "muted" }, "Add a task to plan more time.")));
      return;
    }
    var now = nowMin();
    var current = day && day.slots.find(function (s) { return !s.done && s.at <= now && now < s.at + s.dur; });
    var upcoming = day && day.slots.find(function (s) { return !s.done && s.at > now; });
    var line = current ? "Now: " + current.title + ", until " + E.fmtTime(current.at + current.dur)
      : upcoming ? "Next: " + upcoming.title + " at " + E.fmtTime(upcoming.at) : "";
    box.replaceChildren(el("div", { class: "card" },
      el("h2", {}, (day ? "Today, " : "Nothing today. Next up: ") + prettyDate(show.date)),
      line && el("p", { class: "now-line" }, line),
      busyPills(show.date),
      el("div", { class: "slot-list" }, show.slots.map(function (s) { return slotRow(show, s, names); }))));
  }

  function busyPills(date) {
    var plan = E.dayPlan(date, state.rules);
    var list = E.blocksFor(date, state.rules).filter(function (b) { return b.sameDay && b.end > plan.start && b.start < plan.end; });
    return list.length > 0 && el("div", { class: "pills" }, list.map(function (b) {
      return el("span", { class: "pill" }, b.name + " " + E.fmtTime(b.start) + "–" + E.fmtTime(b.end));
    }));
  }

  function renderCalendar() {
    var today = todayISO(), phone = window.matchMedia("(max-width: 640px)").matches, count = phone ? 3 : 7;
    if (!calStart) calStart = phone ? today : E.addDays(today, -((E.isoWeekday(today) - state.rules.weekStart + 7) % 7));
    var dates = [], names = trackNames();
    for (var i = 0; i < count; i++) dates.push(E.addDays(calStart, i));
    $("calTitle").textContent = prettyDate(dates[0]) + " – " + prettyDate(dates[count - 1]);
    C.render($("calendar"), {
      dates: dates, rules: state.rules, today: today, nowMin: nowMin(),
      slotsOn: function (date) { var d = state.schedule.find(function (x) { return x.date === date; }); return d ? d.slots : []; },
      colorOf: function (s) { return color(s.track, names); },
      dayLabel: function (date) { return E.isoToDate(date).toLocaleDateString(undefined, { weekday: "short", day: "numeric" }); },
      onMove: moveSlot, onOpen: openSlot, onCreate: newSlot
    });
  }
  function calMove(dir) {
    return function () {
      calStart = dir ? E.addDays(calStart || todayISO(), dir * (window.matchMedia("(max-width: 640px)").matches ? 3 : 7)) : "";
      renderCalendar();
    };
  }
  function setView(v) {
    view = v;
    try { localStorage.setItem(VIEW_KEY, v); } catch (e) {}
    renderSchedule();
  }

  function renderSchedule() {
    if (C.isDragging()) return;
    $("weekView").hidden = view !== "week";
    $("listView").hidden = view === "week";
    $("viewWeek").classList.toggle("on", view === "week");
    $("viewList").classList.toggle("on", view !== "week");
    if (view === "week") return renderCalendar();
    var q = $("searchInput").value.trim().toLowerCase(), mode = $("filterMode").value, today = todayISO(), names = trackNames();
    var cards = [];
    state.schedule.forEach(function (day) {
      var slots = day.slots.filter(function (s) {
        if (mode === "pending" && s.done || mode === "done" && !s.done) return false;
        return !q || [s.title, s.track, s.note, s.comment, day.date, prettyDate(day.date)].join(" ").toLowerCase().indexOf(q) !== -1;
      });
      if (!slots.length) return;
      var mins = day.slots.reduce(function (a, s) { return a + s.dur; }, 0);
      var done = day.slots.filter(function (s) { return s.done; }).length;
      var label = E.dayPlan(day.date, state.rules).label;
      var card = el("details", { class: "day-card" + (day.date === today ? " is-today" : "") + (done === day.slots.length ? " all-done" : ""),
        open: !!(openDays[day.date] || q), ontoggle: function () { openDays[day.date] = card.open; } },
        el("summary", { class: "day-head" },
          el("strong", {}, prettyDate(day.date) + (day.date === today ? " (today)" : "")),
          el("span", { class: "muted" }, done + "/" + day.slots.length + " done · " + E.fmtDuration(mins) + (label ? " · " + label : ""))),
        el("div", { class: "day-body" },
          busyPills(day.date),
          el("div", { class: "slot-list" }, slots.map(function (s) { return slotRow(day, s, names); })),
          day.date >= today && el("button", { class: "btn btn-sm no-print", onclick: function () { takeDayOff(day.date); } }, "Take this day off")));
      cards.push(card);
    });
    if (!cards.length) cards.push(el("p", { class: "muted" }, state.schedule.length ? "No sessions match." : "No sessions yet. Add a task on the Today tab."));
    $("scheduleList").replaceChildren.apply($("scheduleList"), cards);
  }

  // Inputs bound to one property of a rules/task object. A rejected value reverts to the old one.
  function bound(obj, key, type, label, opts) {
    opts = opts || {};
    var show = function () { return opts.duration ? (obj[key] ? E.fmtDuration(obj[key]) : "0") : obj[key]; };
    var input = el("input", { type: type, value: show(), "aria-label": label, placeholder: opts.placeholder, class: opts.class,
      min: opts.min, max: opts.max, step: opts.step, onchange: function () {
        var v = input.value;
        if (opts.duration) v = v.trim() === "0" ? 0 : E.parseDuration(v, obj[key]);
        else if (type === "number") {
          v = parseFloat(v);
          v = isFinite(v) ? Math.min(+opts.max, Math.max(+opts.min, v)) : obj[key];
        } else if ((type === "time" || (type === "date" && !opts.optional) || opts.required) && !v.trim()) v = obj[key];
        obj[key] = v;
        input.value = show();
        if (opts.after) opts.after();
        inputsChanged(opts.rerender);
      } });
    return input;
  }
  function boundSelect(obj, key, pairs, label) {
    var s = options(el("select", { "aria-label": label, onchange: function () { obj[key] = s.value; inputsChanged(); } }), pairs, obj[key]);
    return s;
  }
  function weekStartSelect() {
    var s = options(el("select", { "aria-label": "Week starts on", onchange: function () {
      state.rules.weekStart = +s.value; calStart = ""; changed(); renderPlanner();
    } }), DAY_NAMES.map(function (n, i) { return [String(i), n]; }), String(state.rules.weekStart));
    return s;
  }
  function dayPicker(obj) {
    return el("div", { class: "days", role: "group", "aria-label": "Weekdays (none selected means every day)" }, DAY_NAMES.map(function (nm, i) {
      var on = obj.days.indexOf(i) !== -1;
      return el("button", { class: "day-chip" + (on ? " on" : ""), "aria-pressed": String(on), onclick: function () {
        obj.days = on ? obj.days.filter(function (d) { return d !== i; }) : obj.days.concat(i).sort();
        inputsChanged(true);
      } }, nm);
    }));
  }
  function removeButton(list, obj, what) {
    return el("button", { class: "btn btn-sm btn-danger", "aria-label": "Remove " + what, onclick: function () {
      undoable(what + " removed", function () { list.splice(list.indexOf(obj), 1); inputsEdited(); });
    } }, "×");
  }
  function fill(id, nodes) { var box = $(id); box.replaceChildren.apply(box, nodes); }

  function renderPlanner() {
    var r = state.rules;
    fill("planFields", [
      field("Plan name", bound(r, "name", "text", "Plan name", { required: true, after: renderTitle })),
      field("Start date", bound(r, "startDate", "date", "Start date")),
      field("Break between sessions", bound(r, "breakMin", "text", "Break between sessions", { duration: true })),
      field("Shortest session", bound(r, "minChunk", "text", "Shortest session", { duration: true, after: function () { r.minChunk = Math.max(5, r.minChunk); } })),
      field("Longest session (0 = no limit)", bound(r, "maxChunk", "text", "Longest session", { duration: true })),
      field("Pace (1.25 = 25% faster than estimated)", bound(r, "speed", "number", "Pace", { min: 0.1, max: 5, step: 0.05 })),
      field("Length when none is given", bound(r, "defaultMin", "text", "Length when none is given", { duration: true, after: function () { r.defaultMin = Math.max(5, r.defaultMin); } })),
      field("Minutes per book page", bound(r, "minPerPage", "number", "Minutes per book page", { min: 0.1, max: 60, step: 0.1 })),
      field("Week starts on", weekStartSelect()),
      el("label", { class: "check" }, el("input", { type: "checkbox", checked: r.auto, onchange: function () { r.auto = !r.auto; inputsChanged(); } }), "Update the schedule as soon as something changes"),
      field("Order", boundSelect(r, "mode", [["sequential", "One task after another"], ["balanced", "Share time between categories"]], "Order"))
    ]);

    fill("weekEditor", DAY_NAMES.map(function (_, n) {
      var i = (n + r.weekStart) % 7;
      var w = r.week[i];
      return el("div", { class: "edit-row week-row" + (w.on ? "" : " off") },
        el("label", { class: "check" }, el("input", { type: "checkbox", checked: w.on, onchange: function () { w.on = !w.on; inputsChanged(true); } }), DAY_NAMES[i]),
        w.on ? [bound(w, "start", "time", DAY_NAMES[i] + " from"), el("span", {}, "to"), bound(w, "end", "time", DAY_NAMES[i] + " to"),
          el("span", {}, "plan up to"), bound(w, "budget", "text", DAY_NAMES[i] + " planned time", { duration: true, class: "w-dur" })]
          : el("span", { class: "muted" }, "Off"));
    }));

    fill("exceptionEditor", r.exceptions.map(function (x) {
      return el("div", { class: "edit-row" },
        bound(x, "name", "text", "Name", { placeholder: "Name" }),
        bound(x, "from", "date", "From", { after: function () { if (x.to < x.from) x.to = x.from; }, rerender: true }), el("span", {}, "to"),
        bound(x, "to", "date", "To", { after: function () { if (x.to < x.from) x.from = x.to; }, rerender: true }),
        el("label", { class: "check" }, el("input", { type: "checkbox", checked: x.off, onchange: function () { x.off = !x.off; inputsChanged(true); } }), "Day off"),
        !x.off && [bound(x, "start", "time", "From time"), el("span", {}, "to"), bound(x, "end", "time", "To time"),
          el("span", {}, "plan up to"), bound(x, "budget", "text", "Planned time", { duration: true, class: "w-dur" })],
        dayPicker(x), removeButton(r.exceptions, x, "Exception"));
    }));

    fill("blockEditor", r.blocks.map(function (b) {
      return el("div", { class: "edit-row" },
        bound(b, "name", "text", "Name", { placeholder: "Name" }), bound(b, "start", "time", "Start"), el("span", {}, "for"),
        bound(b, "dur", "text", "Length", { duration: true, class: "w-dur" }), dayPicker(b), removeButton(r.blocks, b, "Busy time"));
    }));

    var done = {};
    state.schedule.forEach(function (d) { d.slots.forEach(function (s) { if (s.done && s.itemId) done[s.itemId] = (done[s.itemId] || 0) + s.credit; }); });
    renderStories(done);
    renderTasks(done);
    renderCategories();
    $("calAlertMin").value = r.alertMin;
  }

  function renderTasks(done) {
    var filter = $("taskFilter").value.trim().toLowerCase();
    var loose = state.queue.filter(function (q) { return !q.storyId; });
    $("taskFilter").hidden = loose.length < 8 && !filter;
    var rows = loose.filter(function (q) { return !filter || [q.title, q.track, q.note].join(" ").toLowerCase().indexOf(filter) !== -1; })
      .map(function (q) { return taskRow(q, loose, done); });
    if (!rows.length) rows.push(el("p", { class: "muted" }, filter ? "No tasks match." : "No single tasks yet."));
    fill("queueEditor", rows);
  }

  /** One editable task. `siblings` is the list it is shown in: all single tasks, or the steps of one story. */
  function taskRow(item, siblings, done) {
    var i = siblings.indexOf(item), last = siblings.length - 1;
    function moveTo(j) {
      return function () {
        state.queue.splice(state.queue.indexOf(item), 1);
        state.queue.splice(state.queue.indexOf(siblings[j]) + (j > i ? 1 : 0), 0, item);
        inputsChanged(true);
      };
    }
    var cat = null;
    if (!item.storyId) {
      cat = bound(item, "track", "text", "Category", { required: true, after: renderCategories });
      cat.setAttribute("list", "trackList");
    }
    var more = el("details", { class: "task-more", open: !!openTasks[item.id], ontoggle: function () { openTasks[item.id] = more.open; } },
      el("summary", {}, ["More", item.priority !== "normal" && item.priority + " priority", item.due && "due " + prettyDate(item.due), item.from && "from " + prettyDate(item.from)].filter(Boolean).join(" · ")),
      el("div", { class: "grid" },
        field("Priority", boundSelect(item, "priority", PRIORITIES, "Priority")),
        field("Due", bound(item, "due", "date", "Due date", { optional: true })),
        field("Not before", bound(item, "from", "date", "Not before", { optional: true })),
        field("Type", boundSelect(item, "kind", Object.keys(I.KINDS).map(function (k) { return [k, I.KINDS[k].label]; }), "Type")),
        field("Link", bound(item, "link", "url", "Link", { placeholder: "https://", after: function () { if (item.link && !/^https?:\/\//i.test(item.link)) item.link = "https://" + item.link; } })),
        field("Note", bound(item, "note", "text", "Note"))),
      el("div", { class: "row" },
        !item.storyId && el("button", { class: "btn btn-sm", onclick: function () { openStory(null, item); } }, "Split into steps"),
        el("button", { class: "btn btn-sm", disabled: i === 0, onclick: moveTo(0) }, "Move to top"),
        el("button", { class: "btn btn-sm", disabled: i === last, onclick: moveTo(last) }, "Move to bottom"),
        item.storyId && el("button", { class: "btn btn-sm", onclick: function () {
          item.storyId = "";
          inputsChanged(true);
        } }, "Take out of story")));
    return el("div", { class: "edit-row task-row" },
      el("div", { class: "order" },
        el("button", { class: "btn btn-sm", disabled: i === 0, "aria-label": "Move up", onclick: moveTo(i - 1) }, "↑"),
        el("button", { class: "btn btn-sm", disabled: i === last, "aria-label": "Move down", onclick: moveTo(i + 1) }, "↓")),
      bound(item, "title", "text", "Task", { required: true, class: "grow" }), cat,
      bound(item, "min1x", "text", "Estimate", { duration: true, class: "w-dur", after: function () { item.min1x = Math.max(5, item.min1x); } }),
      el("span", { class: "muted w-pct" }, Math.min(100, Math.round((done[item.id] || 0) / item.min1x * 100)) + "%"),
      removeButton(state.queue, item, item.storyId ? "Step" : "Task"), more);
  }

  // --- Stories ---
  function renderStories(done) {
    var names = trackNames();
    fill("storyList", state.stories.map(function (s) { return el("option", { value: s.title }); }));
    fill("storyEditor", state.stories.length ? state.stories.map(function (story) {
      var p = S.storyProgress(state, story.id), pct = p.mins ? Math.round(p.minsDone / p.mins * 100) : 0;
      var steps = state.queue.filter(function (q) { return q.storyId === story.id; });
      var bar = el("div", {});
      bar.style.width = pct + "%";
      var add = el("input", { type: "text", class: "grow", "aria-label": "Add a step to " + story.title, placeholder: "Add a step, e.g. Test everything 3h" });
      var box = el("details", { class: "story " + color(story.track, names), open: !!openStories[story.id], ontoggle: function () { openStories[story.id] = box.open; } },
        el("summary", {},
          el("div", { class: "story-head" }, el("strong", {}, story.title),
            el("span", { class: "muted" }, [p.stepsDone + "/" + p.steps + " steps", E.fmtDuration(p.mins - p.minsDone) + " left", story.due && "due " + prettyDate(story.due), p.finish && "finishes " + prettyDate(p.finish)].filter(Boolean).join(" · "))),
          el("div", { class: "bar" }, bar)),
        el("div", { class: "story-body" },
          story.note && el("p", { class: "story-note" }, story.note),
          steps.map(function (q) { return taskRow(q, steps, done); }),
          el("form", { class: "row", onsubmit: function (e) {
            e.preventDefault();
            var made = parseSteps(add.value, story);
            if (!made.length) return toast("Give the step a name");
            undoable("Step added", function () { state.queue = state.queue.concat(made); inputsEdited(); });
            renderPlanner();
            var again = $("storyEditor").querySelector("[data-story='" + CSS.escape(story.id) + "'] form input");
            if (again) again.focus();
          } }, add, el("button", { class: "btn btn-sm" }, "Add step")),
          el("div", { class: "row" },
            el("button", { class: "btn btn-sm", onclick: function () { openStory(story); } }, "Edit story"),
            el("button", { class: "btn btn-sm btn-danger", onclick: function () {
              undoable("Story and its steps deleted", function () {
                state.stories.splice(state.stories.indexOf(story), 1);
                state.queue = state.queue.filter(function (q) { return q.storyId !== story.id; });
                inputsEdited();
              });
            } }, "Delete story"))));
      box.dataset.story = story.id;
      return box;
    }) : [el("p", { class: "muted" }, "No stories yet.")]);
  }

  /** One step per line, as in quick add. A "Heading:" line becomes a prefix of the steps below it. */
  function parseSteps(text, story) {
    var none = "\u0000";
    return I.textToTasks(text, state.rules, todayISO(), none).map(function (t) {
      if (t.track !== none) t.title = t.track + " / " + t.title;
      delete t.guessed;
      t.track = story.track;
      t.storyId = story.id;
      return t;
    });
  }

  var storyEdit = null; // { story, task }: story being edited, or the task being split
  function openStory(story, task) {
    storyEdit = { story: story, task: task };
    var from = story || task || {};
    $("storyHeading").textContent = story ? "Edit story" : task ? "Split into steps" : "New story";
    $("stepsLabel").textContent = (story ? "Add more steps" : "Steps") + ", one per line with their length";
    $("storyTitle").value = from.title || "";
    $("storyTrack").value = from.track || "";
    $("storyPriority").value = from.priority || "normal";
    $("storyFrom").value = from.from || "";
    $("storyDue").value = from.due || "";
    $("storyNote").value = from.note || "";
    $("storySteps").value = "";
    $("splitTotal").value = task ? E.fmtDuration(taskLeft(task)) : "";
    stepsTotal();
    $("storyDialog").showModal();
  }
  function taskDone(task) {
    return state.schedule.reduce(function (a, d) {
      return d.slots.reduce(function (b, s) { return b + (s.done && s.itemId === task.id ? s.credit : 0); }, a);
    }, 0);
  }
  function taskLeft(task) { return Math.max(5, task.min1x - taskDone(task)); }
  function stepsTotal() {
    var made = parseSteps($("storySteps").value, { id: "", track: "" });
    $("stepsTotal").textContent = made.length ? made.length + (made.length === 1 ? " step, " : " steps, ") + E.fmtDuration(made.reduce(function (a, t) { return a + t.min1x; }, 0)) + " in total" : "";
  }
  function splitStory() {
    var total = E.parseDuration($("splitTotal").value, 0);
    if (!total) return toast("Enter the total length, for example 40h");
    $("storySteps").value = S.splitEvenly(total, +$("splitParts").value).join("\n");
    stepsTotal();
  }
  options($("storyPriority"), PRIORITIES, "normal");
  $("storySteps").addEventListener("input", stepsTotal);
  $("storyForm").addEventListener("submit", function (e) {
    if (e.submitter && e.submitter.value === "cancel") return;
    var values = {
      title: $("storyTitle").value.trim() || "Untitled", track: $("storyTrack").value.trim() || "General", note: $("storyNote").value.trim(),
      priority: $("storyPriority").value, from: $("storyFrom").value, due: $("storyDue").value
    };
    var id = storyEdit.story ? storyEdit.story.id : S.uid("y"), taskId = storyEdit.task && storyEdit.task.id;
    var steps = parseSteps($("storySteps").value, { id: id, track: values.track });
    if (taskId && !steps.length) { e.preventDefault(); return toast("Add at least one step"); }
    undoable("Story saved", function () {
      var story = state.stories.find(function (s) { return s.id === id; });
      if (!story) state.stories.push(story = { id: id });
      Object.assign(story, values);
      state.queue.forEach(function (q) { if (q.storyId === id) q.track = values.track; });
      var at = state.queue.length, task = taskId && state.queue.find(function (q) { return q.id === taskId; });
      if (task) {
        at = state.queue.indexOf(task);
        var spent = taskDone(task);
        if (spent > 0) { // keep finished work as the first step
          Object.assign(task, { title: task.title + " (done so far)", min1x: Math.max(5, Math.round(spent)), storyId: id, track: values.track });
          at++;
        } else state.queue.splice(at, 1);
      }
      state.queue.splice.apply(state.queue, [at, 0].concat(steps));
      openStories[id] = true;
      replan();
    });
  });

  $("categoryForm").addEventListener("submit", function (e) {
    e.preventDefault();
    var name = $("categoryName").value.trim(), names = trackNames();
    if (!name) return;
    if (names.indexOf(name) !== -1) return toast("That category already exists");
    undoable("Category added", function () { state.rules.categories.push({ name: name, color: names.length % COLORS }); });
    $("categoryName").value = "";
    renderPlanner();
  });

  function renderCategories() {
    var names = trackNames();
    fill("trackList", names.map(function (t) { return el("option", { value: t }); }));
    fill("categoryEditor", names.length ? names.map(function (name) {
      var mine = state.queue.filter(function (q) { return q.track === name; });
      var input = el("input", { type: "text", value: name, "aria-label": "Category name", onchange: function () {
        var to = input.value.trim();
        if (!to || to === name) { input.value = name; return; }
        undoable("Category renamed", function () {
          state.queue.concat(state.stories).forEach(function (q) { if (q.track === name) q.track = to; });
          state.schedule.forEach(function (d) { d.slots.forEach(function (s) { if (s.track === name) s.track = to; }); });
          state.rules.categories = state.rules.categories.filter(function (c) { return c.name !== to; });
          state.rules.categories.forEach(function (c) { if (c.name === name) c.name = to; });
        });
        renderPlanner();
      } });
      var current = color(name, names), swatches = [];
      for (var i = 0; i < COLORS; i++) swatches.push(swatch(name, i, current === "c" + i));
      return el("div", { class: "edit-row" }, input, el("div", { class: "row", style: "margin:0" }, swatches),
        el("span", {}, mine.length + (mine.length === 1 ? " task, " : " tasks, ") + E.fmtDuration(mine.reduce(function (a, q) { return a + q.min1x; }, 0))),
        el("button", { class: "btn btn-sm btn-danger", title: "Deletes the category with its tasks and stories. Finished sessions stay.", onclick: function () {
          undoable("Deleted " + name + (mine.length ? " and its tasks" : ""), function () {
            state.queue = state.queue.filter(function (q) { return q.track !== name; });
            state.stories = state.stories.filter(function (s) { return s.track !== name; });
            state.rules.categories = state.rules.categories.filter(function (c) { return c.name !== name; });
            inputsEdited();
          });
        } }, "Delete"));
    }) : [el("p", { class: "muted" }, "No categories yet.")]);
  }
  function swatch(name, i, on) {
    return el("button", { class: "swatch c" + i + (on ? " on" : ""), "aria-label": "Colour " + (i + 1) + " for " + name, "aria-pressed": String(on), onclick: function () {
      state.rules.categories = state.rules.categories.filter(function (c) { return c.name !== name; }).concat({ name: name, color: i });
      changed();
    } });
  }

  // --- Importing many tasks, with a preview ---
  var pending = null; // { files } or { tasks }
  function status(msg) { $("importStatus").textContent = msg; }
  function importFiles(entries) {
    var csv = entries.length === 1 && /\.(csv|tsv)$/i.test(entries[0].path);
    if (csv) return entries[0].file.text().then(previewText);
    status("Reading files…");
    return I.measure(entries, state.rules, function (n, all) { status("Read " + n + " of " + all); }).then(function (files) {
      status("");
      if (!files.length) return toast("No videos, audio, books or documents found there");
      preview({ files: files });
    }).catch(function (err) { status(""); toast("Could not read the files: " + err.message); });
  }
  function previewText(text) {
    var tasks = I.textToTasks(text, state.rules, todayISO());
    if (!tasks.length) return toast("Nothing to add. Put one task on each line");
    preview({ tasks: tasks });
  }
  function preview(source) {
    pending = source;
    $("groupField").hidden = !source.files;
    $("importTrack").value = $("importStory").value = "";
    renderPreview();
    $("importDialog").showModal();
  }
  function renderPreview() {
    var have = {};
    state.queue.forEach(function (q) { have[q.track + "\n" + q.title] = true; });
    if (pending.files) pending.tasks = I.filesToTasks(pending.files, $("importGroup").value, state.rules);
    var guessed = 0, dupes = 0;
    pending.tasks.forEach(function (t) {
      if (t.guessed) guessed++;
      t.skip = !!have[t.track + "\n" + t.title];
      if (t.skip) dupes++;
    });
    $("importNote").textContent = [
      guessed && guessed + " with an unknown length (highlighted) use " + E.fmtDuration(state.rules.defaultMin) + ". Correct them here or later.",
      dupes && dupes + " already in your plan, so not selected."].filter(Boolean).join(" ");
    fill("importRows", pending.tasks.map(function (t) {
      var title = el("input", { type: "text", value: t.title, "aria-label": "Task", onchange: function () { t.title = title.value.trim() || t.title; title.value = t.title; } });
      var track = el("input", { type: "text", class: "imp-track", value: t.track, "aria-label": "Category", onchange: function () { t.track = track.value.trim() || t.track; track.value = t.track; } });
      var len = el("input", { type: "text", class: t.guessed && "guessed", value: E.fmtDuration(t.min1x), "aria-label": "Length", onchange: function () {
        t.min1x = E.parseDuration(len.value, t.min1x); len.value = E.fmtDuration(t.min1x); len.classList.remove("guessed"); previewTotal();
      } });
      return el("div", { class: "import-row" },
        el("input", { type: "checkbox", checked: !t.skip, "aria-label": "Include " + t.title, onchange: function () { t.skip = !t.skip; previewTotal(); } }), title, track, len);
    }));
    previewTotal();
  }
  function chosen() { return pending.tasks.filter(function (t) { return !t.skip; }); }
  function previewTotal() {
    var list = chosen();
    $("importHeading").textContent = "Check before adding (" + E.fmtDuration(list.reduce(function (a, t) { return a + t.min1x; }, 0)) + ")";
    $("importAdd").textContent = "Add " + list.length + (list.length === 1 ? " task" : " tasks");
    $("importAdd").disabled = !list.length;
  }
  $("importGroup").addEventListener("change", renderPreview);
  $("importForm").addEventListener("submit", function (e) {
    if (e.submitter && e.submitter.value === "cancel") return;
    var list = chosen(), track = $("importTrack").value.trim(), storyName = $("importStory").value.trim();
    undoable("Added " + list.length + (list.length === 1 ? " task" : " tasks"), function () {
      var story = storyName && state.stories.find(function (s) { return s.title === storyName; });
      if (storyName && !story) {
        story = { id: S.uid("y"), title: storyName, track: track || list[0].track, note: "", priority: "normal", from: "", due: "" };
        state.stories.push(story);
      }
      list.forEach(function (t) { state.queue.push(S.newTask({ storyId: story ? story.id : "", track: story ? story.track : track || t.track, title: t.title, kind: t.kind, min1x: t.min1x, note: t.note, link: t.link, priority: t.priority, due: t.due, from: t.from })); });
      replan();
    });
    $("importText").value = "";
  });
  ["folderInput", "filesInput"].forEach(function (id) {
    $(id).addEventListener("change", function () {
      var entries = Array.from(this.files).map(function (f) { return { file: f, path: f.webkitRelativePath || f.name }; });
      this.value = "";
      if (entries.length) importFiles(entries);
    });
  });
  document.addEventListener("dragover", function (e) {
    if (Array.from(e.dataTransfer.types).indexOf("Files") === -1) return;
    e.preventDefault(); // otherwise a missed drop would navigate away from the app
    $("importCard").classList.add("drop");
  });
  document.addEventListener("dragleave", function (e) { if (!e.relatedTarget) $("importCard").classList.remove("drop"); });
  document.addEventListener("drop", function (e) {
    if (Array.from(e.dataTransfer.types).indexOf("Files") === -1) return;
    e.preventDefault();
    $("importCard").classList.remove("drop");
    I.fromDrop(e.dataTransfer).then(importFiles);
  });

  function renderTitle() {
    document.title = state.rules.name + " · Time Planner";
    $("planButton").textContent = state.rules.name;
  }

  // --- Plan files (see autosave.js) ---
  function allPlans() {
    return lib.list().map(function (p) {
      try { return p.id === state.planId ? state : readPlan(p.id); } catch (e) { return null; }
    }).filter(Boolean);
  }
  function showFiles(s) {
    var before = filesState.state;
    filesState = s;
    $("filesChoose").textContent = s.state === "off" ? "Choose folder" : "Change folder";
    $("filesResume").hidden = s.state !== "paused" && s.state !== "error";
    $("filesStop").hidden = s.state === "off";
    $("filesStatus").textContent = s.state === "on" ? "Saving to “" + s.folder + "”" + (s.savedAt ? ", last updated " + s.savedAt.toLocaleTimeString() : "")
      : s.state === "off" ? "Not saving to files." : "";
    if (before !== s.state) renderBanners();
  }
  function filesFailed(err) { if (err && err.name !== "AbortError") toast("Could not use that folder: " + err.message); }
  function resumeFiles() { files.resume(allPlans).catch(filesFailed); }

  // --- Plans ---
  function showPlan(next) {
    flush();
    $("toast").classList.remove("show"); // an Undo belongs to the plan it was made in
    state = next;
    unscheduled = [];
    openDays = {}; openTasks = {}; openStories = {}; calStart = "";
    persist();
    renderAll();
    renderPlanner();
    $("generalNotes").value = state.notes;
    if (cloud && cloud.ready) listenPlan();
  }
  function openPlan(id) {
    try {
      var next = readPlan(id);
      if (!next) throw new Error("its data is missing");
      showPlan(next);
      return true;
    } catch (err) { toast("Could not open that plan: " + err.message); return false; }
  }
  /** Adds a plan and opens it. */
  function addPlan(next, message) {
    next.planId = S.uid("p");
    next.rev = 1;
    next.updatedAt = Date.now();
    flush();
    try { lib.write(next); } catch (e) { return toast("Could not save the plan: storage on this device is full"); }
    showPlan(next);
    announce([next.planId]);
    toast(message);
  }
  function deletePlan(id) {
    var name = lib.index().plans[id].name, raw = lib.read(id), wasOpen = id === state.planId;
    if (wasOpen) {
      var other = lib.list().find(function (p) { return p.id !== id; });
      if (!other || !openPlan(other.id)) showPlan(S.emptyState(todayISO()));
    }
    lib.remove(id);
    announce([id]);
    renderPlans();
    toast("Deleted “" + name + "”", function () {
      lib.write(raw);
      announce([id]);
      if (wasOpen) openPlan(id);
      renderPlans();
    });
  }
  function renderPlans() {
    fill("planList", lib.list().map(function (p) {
      var open = p.id === state.planId, info = "This plan could not be read";
      try {
        var s = open ? state : readPlan(p.id), total = 0, done = 0, finish = "";
        s.schedule.forEach(function (d) { d.slots.forEach(function (x) { if (x.itemId) { total++; if (x.done) done++; else finish = d.date; } }); });
        info = !total ? "Nothing scheduled yet" : done === total ? "Finished, " + total + " sessions" : done + "/" + total + " sessions done, finishes " + prettyDate(finish);
      } catch (e) {}
      return el("div", { class: "plan-row" },
        el("div", {}, el("strong", {}, p.name), el("div", { class: "muted" }, info)),
        open ? el("span", { class: "badge badge-ok" }, "Current") : el("button", { class: "btn btn-sm btn-primary", "aria-label": "Open " + p.name, onclick: function () { if (openPlan(p.id)) $("plansDialog").close(); } }, "Open"),
        el("button", { class: "btn btn-sm", "aria-label": "Duplicate " + p.name, onclick: function () {
          var copy = open ? S.clone(state) : readPlan(p.id);
          copy.rules.name += " (copy)";
          addPlan(copy, "Plan duplicated");
          renderPlans();
        } }, "Duplicate"),
        el("button", { class: "btn btn-sm btn-danger", "aria-label": "Delete " + p.name, onclick: function () { deletePlan(p.id); } }, "Delete"));
    }));
  }
  $("planForm").addEventListener("submit", function (e) {
    e.preventDefault();
    var next = S.emptyState(todayISO());
    if ($("planCopy").checked) next.rules = Object.assign(S.clone(state.rules), { startDate: todayISO(), categories: [], auto: true, mode: "sequential" });
    next.rules.name = $("planName").value.trim() || "New plan";
    addPlan(next, "Created “" + next.rules.name + "”");
    $("planName").value = "";
    $("plansDialog").close();
  });

  function renderAll() {
    var focus = document.activeElement;
    renderTitle();
    renderStats();
    renderBanners();
    renderToday();
    renderSchedule();
    // An update from another device must not wipe what is being typed.
    if (!(focus && focus.matches("input, textarea") && $("tab-planner").contains(focus))) renderPlanner();
    if (focus !== $("generalNotes")) $("generalNotes").value = state.notes;
  }

  // --- Actions ---
  function switchTab(name) {
    document.querySelectorAll(".panel").forEach(function (p) { p.classList.toggle("active", p.id === "tab-" + name); });
    document.querySelectorAll("[data-tab]").forEach(function (b) {
      b.classList.toggle("active", b.dataset.tab === name);
      if (b.dataset.tab === name) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current");
    });
  }

  function download(name, type, text) {
    var url = URL.createObjectURL(new Blob([text], { type: type }));
    var a = el("a", { href: url, download: name });
    document.body.append(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  function addPlannerRow(list, obj) {
    list.push(obj);
    inputsChanged(true);
  }

  var actions = {
    theme: function () {
      var light = document.body.classList.toggle("light");
      $("themeBtn").textContent = light ? "Dark" : "Light";
      try { localStorage.setItem(THEME_KEY, light ? "light" : "dark"); } catch (e) {}
    },
    replan: function () { doReplan(); switchTab("schedule"); },
    viewWeek: function () { setView("week"); },
    viewList: function () { setView("list"); },
    calPrev: calMove(-1), calToday: calMove(0), calNext: calMove(1),
    newEvent: function () { newSlot(todayISO(), Math.ceil((nowMin() + 1) / 30) * 30 % 1440); },
    newStory: function () { openStory(null); },
    splitStory: splitStory,
    pickFolder: function () { $("folderInput").click(); },
    pickFiles: function () { $("filesInput").click(); },
    previewText: function () { previewText($("importText").value); },
    expand: function () { state.schedule.forEach(function (d) { openDays[d.date] = true; }); renderSchedule(); },
    collapse: function () { openDays = {}; renderSchedule(); },
    addTask: function () { var t = S.newTask({ title: "New task", min1x: state.rules.defaultMin }); openTasks[t.id] = true; $("taskFilter").value = ""; addPlannerRow(state.queue, t); },
    addBlock: function () { addPlannerRow(state.rules.blocks, { id: S.uid("b"), name: "Busy", start: "12:00", dur: 60, days: [] }); },
    addException: function () {
      var t = todayISO();
      addPlannerRow(state.rules.exceptions, { id: S.uid("x"), name: "Holiday", from: t, to: t, off: true, days: [], start: "09:00", end: "17:00", budget: 240 });
    },
    newPlan: function () {
      undoable("Started a new plan", function () {
        state.queue = []; state.stories = []; state.schedule = []; state.rules.categories = []; state.dirty = false; unscheduled = [];
        state.rules.startDate = todayISO();
      });
    },
    ics: function () { download("time-planner.ics", "text/calendar;charset=utf-8", S.toICS(state, new Date())); },
    exportJson: function () { download(state.rules.name.replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "") + "-plan.json", "application/json", JSON.stringify(state, null, 2)); },
    importJson: function () { $("importFile").click(); },
    filesChoose: function () { files.choose(allPlans).catch(filesFailed); },
    filesResume: resumeFiles,
    filesStop: function () { files.stop().catch(filesFailed); },
    plans: function () { renderPlans(); $("plansDialog").showModal(); },
    closePlans: function () { $("plansDialog").close(); },
    print: function () { setView("list"); actions.expand(); switchTab("schedule"); window.print(); },
    connect: connectSync, pushNow: forcePush, pullNow: forcePull, disconnect: disconnectSync
  };
  document.addEventListener("click", function (e) {
    var b = e.target.closest("[data-action], [data-tab]");
    if (!b) return;
    if (b.dataset.tab) switchTab(b.dataset.tab); else actions[b.dataset.action]();
  });

  $("quickAdd").addEventListener("submit", function (e) {
    e.preventDefault();
    var item = S.parseQuickAdd($("quickInput").value, { rules: state.rules, today: todayISO() });
    if (!item) return toast("Give the task a name");
    undoable("Added “" + item.title + "” (" + E.fmtDuration(item.min1x) + ")", function () { state.queue.push(item); replan(); });
    $("quickInput").value = "";
  });
  options($("interruptSelect"), [["", "Something came up…"], ["15", "Busy for 15 minutes"], ["30", "Busy for 30 minutes"], ["60", "Busy for 1 hour"], ["120", "Busy for 2 hours"], ["rest", "Busy for the rest of today"]], "");
  $("interruptSelect").addEventListener("change", function () {
    var v = this.value;
    this.value = "";
    if (v) interrupt(v === "rest" ? v : +v);
  });
  options($("extraSelect"), [["", "I have extra time…"], ["30", "30 more minutes today"], ["60", "1 more hour today"], ["120", "2 more hours today"]], "");
  $("extraSelect").addEventListener("change", function () {
    var v = +this.value;
    this.value = "";
    if (v) extraTime(v);
  });
  $("taskFilter").addEventListener("input", renderPlanner);
  $("searchInput").addEventListener("input", renderSchedule);
  $("filterMode").addEventListener("change", renderSchedule);
  $("generalNotes").addEventListener("input", function () { state.notes = this.value; state.notesMt = Date.now(); save(); });
  $("calAlertMin").addEventListener("change", function () {
    state.rules.alertMin = Math.min(10080, Math.max(0, parseInt(this.value, 10) || 0));
    this.value = state.rules.alertMin;
    save();
  });

  options($("templateSelect"), [["", "Use a template…"]].concat(Object.keys(S.TEMPLATES).map(function (k) { return [k, S.TEMPLATES[k].label]; })), "");
  $("templateSelect").addEventListener("change", function () {
    var t = S.TEMPLATES[this.value];
    this.value = "";
    if (t) undoable("Weekly hours replaced", function () { state.rules.week = S.clone(t.week); inputsEdited(); });
  });
  options($("presetSelect"), [["", "Add a preset…"], ["lunch", "Lunch"], ["sleep", "Sleep"], ["prayers", "Five daily prayers"]], "");
  $("presetSelect").addEventListener("change", function () {
    var key = this.value;
    this.value = "";
    if (key) undoable("Busy times added", function () { state.rules.blocks = state.rules.blocks.concat(S.presetBlocks(key)); inputsEdited(); });
  });

  $("importFile").addEventListener("change", function (e) {
    var file = e.target.files[0];
    e.target.value = "";
    if (!file) return;
    file.text().then(function (text) {
      importing = S.normalize(JSON.parse(text), todayISO());
      $("importPlanHeading").textContent = "Import “" + importing.rules.name + "”";
      $("importPlanNote").textContent = importing.queue.length + " tasks. Adding it keeps your other plans as they are. Replacing swaps the content of “" + state.rules.name + "”.";
      $("plansDialog").close();
      $("importPlanDialog").showModal();
    }).catch(function (err) { toast("Could not import: " + err.message); });
  });
  var importing = null;
  $("importPlanForm").addEventListener("submit", function (e) {
    var action = e.submitter ? e.submitter.value : "add", next = importing;
    if (action === "add") addPlan(next, "Added “" + next.rules.name + "”. Your other plans are unchanged");
    if (action === "replace") undoable("Plan replaced", function () {
      next.planId = state.planId; next.rev = state.rev;
      state = next; unscheduled = [];
    });
  });

  // --- Optional Firestore sync ---
  // In the collection "timetables": ROOM~index lists the plans, ROOM~p~ID holds one plan each.
  // The document named just ROOM is from single-plan versions: read once, never written.
  var SDK = "https://www.gstatic.com/firebasejs/10.12.5/firebase-";
  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      if (document.querySelector('script[src="' + src + '"]')) return resolve();
      var sc = el("script", { src: src, onload: resolve, onerror: function () {
        sc.remove(); // so that the next attempt retries
        reject(new Error("could not load the Firebase SDK. Check your connection or ad blocker."));
      } });
      document.head.append(sc);
    });
  }
  function setSyncUI(pill, kind, diag) {
    $("syncPill").textContent = pill;
    $("syncPill").className = "badge " + kind;
    if (diag) $("syncDiag").textContent = diag;
  }
  function syncError(prefix) {
    return function (err) { setSyncUI("Sync error", "badge-err", prefix + ": " + (err && err.message || err)); };
  }
  function synced() { setSyncUI("Synced", "badge-ok", "Synced revision " + state.rev + " at " + new Date().toLocaleTimeString()); }

  function planRef(id) { return cloud.col.doc(cloud.room + "~p~" + encodeURIComponent(id)); }
  function indexRef() { return cloud.col.doc(cloud.room + "~index"); }

  function push() {
    clearTimeout(pushTimer);
    pushTimer = null;
    if (!cloud) return Promise.resolve();
    return planRef(state.planId).set(S.clone(state)).then(synced).catch(syncError("Push failed"));
  }
  /** Merges a plan from the cloud into this device's copy, whether it is open or not. */
  function receive(data) {
    var remote;
    try { remote = S.normalize(data, todayISO()); } catch (err) {
      stopSync(); // never push over data this version cannot read
      return syncError("Sync stopped")(err);
    }
    var open = remote.planId === state.planId, local = open ? state : readPlan(remote.planId);
    var result = local ? S.merge(local, remote, Date.now()) : { state: remote, changed: true, push: false };
    if (result.changed && open) {
      state = result.state;
      unscheduled = [];
      persist();
      renderAll();
    } else if (result.changed) { lib.write(result.state); files.save(result.state); }
    if (!result.push) { if (open) synced(); } else if (open) push();
    else planRef(remote.planId).set(result.state).catch(syncError("Push failed"));
  }
  function pull(id) {
    return planRef(id || state.planId).get({ source: "server" }).then(function (snap) { if (snap.exists) receive(snap.data()); return snap.exists; });
  }
  /** Brings one plan up to date in both directions. */
  function syncPlan(id) {
    return pull(id).then(function (found) {
      var local = !found && cloud && (id === state.planId ? state : readPlan(id));
      if (local) return planRef(id).set(S.clone(local));
    });
  }
  /** Tells the other devices about plans that were added, restored or deleted here. */
  function announce(ids) {
    if (!cloud || !cloud.ready || !ids.length) return Promise.resolve();
    var all = lib.index().plans, entry = {};
    ids.forEach(function (id) { entry[id] = { mt: all[id].mt, deleted: !!all[id].deleted }; });
    return Promise.all(ids.filter(function (id) { return !all[id].deleted; }).map(syncPlan)).then(function () {
      if (cloud) return indexRef().set({ plans: entry }, { merge: true });
    }).catch(syncError("Push failed"));
  }
  /** Applies the cloud's list of plans to this device. everything: also merge plans both sides have. */
  function reconcile(remote, everything) {
    var mine = cloud, d = L.diff(lib.index().plans, remote);
    // A new device starts with an empty plan; it gives way to the ones from the cloud.
    var blank = d.fetch.length && !remote[state.planId] && S.isBlank(state) ? state.planId : "";
    var news = d.announce.filter(function (id) { return id !== blank; });
    d.remove.forEach(function (id) {
      var local = null;
      try { local = id === state.planId ? state : readPlan(id); } catch (e) {}
      if (local && local.updatedAt > remote[id].mt) { lib.write(local, Date.now()); news.push(id); return; } // edited after it was deleted elsewhere
      lib.remove(id, remote[id].mt);
      if (id !== state.planId) return;
      var other = lib.list()[0];
      if (!other || !openPlan(other.id)) showPlan(S.emptyState(todayISO()));
      toast("The open plan was deleted on another device");
    });
    var both = everything ? lib.list().map(function (p) { return p.id; }).filter(function (id) { return id !== blank && news.indexOf(id) === -1 && d.fetch.indexOf(id) === -1; }) : [];
    return Promise.all(d.fetch.concat(both).map(syncPlan)).then(function () {
      if (cloud !== mine) return;
      d.fetch.forEach(function (id) { try { var s = readPlan(id); if (s) lib.write(s, remote[id].mt); } catch (e) {} });
      if (blank && blank === state.planId && S.isBlank(state)) {
        var first = d.fetch.find(function (id) { return lib.list().some(function (p) { return p.id === id; }); });
        if (first && openPlan(first)) lib.forget(blank);
      }
      if ($("plansDialog").open) renderPlans();
      return announce(news);
    });
  }
  /** Follows live changes to the open plan. */
  function listenPlan() {
    if (cloud.unplan) cloud.unplan();
    cloud.unplan = planRef(state.planId).onSnapshot({ includeMetadataChanges: true }, function (snap) {
      // Cached and not-yet-written snapshots are ignored: localStorage is already the offline copy.
      if (snap.metadata.fromCache || snap.metadata.hasPendingWrites) return;
      if (!snap.exists) push();
      else if (!pushTimer) receive(snap.data());
      else pull().catch(syncError("Pull failed"));
    }, syncError("Firestore error"));
  }

  function initSync(cfg, room) {
    stopSync();
    var mine = cloud = { room: room, cfg: cfg, ready: false };
    setSyncUI("Connecting…", "badge-warn", "Connecting to " + cfg.projectId + ", room " + room);
    loadScript(SDK + "app-compat.js").then(function () { return loadScript(SDK + "firestore-compat.js"); }).then(function () {
      var fb = window.firebase, app = fb.apps[0];
      // A config for another project needs a fresh app; reusing the old one would sync to the wrong place.
      if (app && app.options.projectId !== cfg.projectId) return app.delete().then(function () { fb.initializeApp(cfg); });
      if (!app) fb.initializeApp(cfg);
    }).then(function () {
      var db = window.firebase.firestore();
      // Must run before any other Firestore call; throws harmlessly when reconnecting.
      try { db.settings({ experimentalAutoDetectLongPolling: true, ignoreUndefinedProperties: true, merge: true }); } catch (e) {}
      if (cloud !== mine) return;
      mine.col = db.collection("timetables");
      mine.timer = setTimeout(function () {
        setSyncUI("No response", "badge-err", "No server response in 20s. Check that the Firestore database exists, its rules allow access, and no ad blocker or VPN blocks firestore.googleapis.com.");
      }, 20000);
      return Promise.all([mine.col.doc(room).get({ source: "server" }), indexRef().get({ source: "server" })]).then(function (got) {
        clearTimeout(mine.timer);
        if (cloud !== mine) return;
        mine.ready = true;
        if (!got[1].exists && got[0].exists) receive(got[0].data());
        if (cloud !== mine) return;
        return reconcile(got[1].exists && got[1].data().plans || {}, true);
      }).then(function () {
        if (cloud !== mine) return;
        mine.unindex = indexRef().onSnapshot({ includeMetadataChanges: true }, function (snap) {
          if (snap.metadata.fromCache || snap.metadata.hasPendingWrites || !snap.exists) return;
          reconcile(snap.data().plans || {}).catch(syncError("Sync failed"));
        }, syncError("Firestore error"));
        listenPlan();
      });
    }).catch(function (err) {
      if (cloud !== mine) return;
      clearTimeout(mine.timer);
      mine.ready = false; // wake() tries again
      if (navigator.onLine) syncError("Could not connect")(err); else showOffline();
    });
  }
  function showOffline() { setSyncUI("Offline", "badge-warn", "Offline. Changes are saved here and sync when you reconnect."); }
  function stopSync() {
    clearTimeout(pushTimer);
    pushTimer = null;
    if (!cloud) return;
    clearTimeout(cloud.timer);
    if (cloud.unplan) cloud.unplan();
    if (cloud.unindex) cloud.unindex();
    cloud = null;
  }
  function connectSync() {
    var cfg, room = $("syncRoomInput").value.trim();
    try { cfg = JSON.parse($("firebaseCfgInput").value); } catch (e) { return toast("The Firebase config must be valid JSON, with double quotes around keys"); }
    if (!cfg || !cfg.apiKey || !cfg.projectId) return toast("The Firebase config needs apiKey and projectId");
    if (!room || room.indexOf("/") !== -1) return toast("Enter a room ID without slashes");
    try { localStorage.setItem(SYNC_CFG_KEY, JSON.stringify({ cfg: cfg, room: room })); } catch (e) {}
    initSync(cfg, room);
  }
  function forcePush() {
    if (!cloud || !cloud.ready) return toast("Connect first");
    planRef(state.planId).get({ source: "server" }).then(function (snap) {
      state.rev = Math.max(state.rev, snap.exists && snap.data().rev || 0) + 1;
      state.updatedAt = Date.now();
      persist();
      return push();
    }).catch(syncError("Push failed"));
  }
  function forcePull() {
    if (!cloud || !cloud.ready) return toast("Connect first");
    pull().then(function (found) { toast(found ? "Up to date with the cloud" : "This plan is not in the cloud yet"); }).catch(syncError("Pull failed"));
  }
  function disconnectSync() {
    stopSync();
    try { localStorage.removeItem(SYNC_CFG_KEY); } catch (e) {}
    setSyncUI("On this device", "badge-info", "Not connected. Your plans are saved on this device only.");
  }

  // iOS Safari suspends background tabs: push before going away, check the server on return.
  function flush() { if (pushTimer) push(); }
  var lastWake = 0;
  function wake() {
    renderBanners();
    if (!cloud || !navigator.onLine || Date.now() - lastWake < 1500) return;
    lastWake = Date.now();
    if (!cloud.ready) return initSync(cloud.cfg, cloud.room);
    pull().catch(function (err) { console.warn("Wake check failed", err); });
  }
  window.addEventListener("pagehide", function () { flush(); files.flush(); });
  document.addEventListener("visibilitychange", function () { if (document.hidden) { flush(); files.flush(); } else wake(); });
  window.addEventListener("focus", wake);
  window.addEventListener("online", wake);
  window.addEventListener("offline", function () { if (cloud) showOffline(); });
  // Two tabs on one device: take over what the other tab saved.
  window.addEventListener("storage", function (e) {
    if (e.key !== lib.key(state.planId) || !e.newValue) return;
    try { state = S.normalize(JSON.parse(e.newValue), todayISO()); renderAll(); } catch (err) {}
  });

  // --- Start-of-session notifications: this device only, while the app is open ---
  function notifyOn() { try { return localStorage.getItem(NOTIFY_KEY) === "1" && Notification.permission === "granted"; } catch (e) { return false; } }
  function setNotify(on) { try { localStorage.setItem(NOTIFY_KEY, on ? "1" : "0"); } catch (e) {} $("notifyToggle").checked = notifyOn(); }
  $("notifyToggle").addEventListener("change", function () {
    if (!this.checked) return setNotify(false);
    if (!("Notification" in window)) { setNotify(false); return toast("Not supported here. On iPhone, add the app to the Home Screen first"); }
    Notification.requestPermission().then(function (p) {
      setNotify(p === "granted");
      if (p !== "granted") toast("Notifications are blocked in your browser settings");
    });
  });
  var lastTick = nowMin();
  function notifyStarts() {
    var now = nowMin(), day = state.schedule.find(function (d) { return d.date === todayISO(); });
    if (notifyOn() && day) {
      day.slots.forEach(function (s) {
        if (s.done || s.at <= lastTick || s.at > now) return;
        var body = { body: range(s) + " · " + s.track, icon: "icon.svg", tag: s.id };
        navigator.serviceWorker.ready.then(function (reg) { return reg.showNotification(s.title, body); }).catch(function () {});
      });
    }
    lastTick = now;
  }

  // Keep "now", missed sessions and the date current while the app stays open.
  setInterval(function () {
    notifyStarts();
    renderBanners();
    renderToday();
    if (view === "week") renderSchedule();
  }, 30000);
  window.matchMedia("(max-width: 640px)").addEventListener("change", function () { calStart = ""; renderSchedule(); });

  // --- Start ---
  try {
    if (localStorage.getItem(THEME_KEY) === "light") actions.theme();
    if (localStorage.getItem(VIEW_KEY) === "list") view = "list";
    $("notifyToggle").checked = notifyOn();
    var saved = JSON.parse(localStorage.getItem(SYNC_CFG_KEY));
    if (saved) {
      $("firebaseCfgInput").value = JSON.stringify(saved.cfg, null, 2);
      $("syncRoomInput").value = saved.room || "";
      if (saved.cfg && saved.room) initSync(saved.cfg, saved.room);
    }
  } catch (e) {}
  persist();
  renderAll();
  if (files.supported) files.restore(allPlans).catch(filesFailed);
  else {
    $("filesChoose").hidden = true;
    $("filesStatus").textContent = "This browser cannot save to a folder; that needs Edge or Chrome on a computer. Your progress here still reaches those files through sync.";
  }
  if ("serviceWorker" in navigator && location.protocol !== "file:") {
    navigator.serviceWorker.register("sw.js").catch(function (e) { console.warn("Offline mode unavailable", e); });
  }
})();
