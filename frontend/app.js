/* UI, persistence and optional Firestore sync. All planning logic lives in scheduler.js / store.js. */
(function () {
  var E = window.PlannerEngine, S = window.PlannerStore;
  var STORAGE_KEY = "study_planner_app_v2";
  var V1_STORAGE_KEY = "study_planner_app_v1"; // read once to migrate, never written
  var SYNC_CFG_KEY = "study_planner_firebase_v1";
  var THEME_KEY = "study_planner_theme";
  var DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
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
  function loadState() {
    var today = todayISO();
    var keys = [STORAGE_KEY, V1_STORAGE_KEY];
    for (var i = 0; i < keys.length; i++) {
      var raw = null;
      try {
        raw = localStorage.getItem(keys[i]);
        if (raw) return S.normalize(JSON.parse(raw), today);
      } catch (e) {
        console.error("Could not read saved plan from " + keys[i], e);
        // Keep unreadable data instead of letting the next save overwrite it.
        try { if (raw) localStorage.setItem(keys[i] + "_unreadable", raw); } catch (e2) {}
      }
    }
    return S.emptyState(today);
  }

  var state = loadState();
  var openDays = {};
  var unscheduled = [];
  var syncDocRef = null, syncUnsub = null, pushTimer = null;

  function persist() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); }
    catch (e) { toast("Could not save on this device: storage is full or blocked"); }
  }
  /** Call after every local change to `state`. */
  function save() {
    state.rev += 1;
    state.updatedAt = Date.now();
    persist();
    if (syncDocRef) {
      setSyncUI("Syncing…", "badge-warn");
      clearTimeout(pushTimer);
      pushTimer = setTimeout(push, 400);
    }
  }
  function changed() { save(); renderAll(); }
  /** For edits to rules or tasks: the visible schedule is outdated until the next replan. */
  function inputsChanged(rerender) {
    state.dirty = true;
    save();
    renderBanners();
    if (rerender) renderPlanner();
  }
  function touch(slot) { slot.mt = Date.now(); }

  /** Runs `fn`, then offers to put back the plan as it was before. */
  function undoable(message, fn) {
    var before = S.clone(state);
    fn();
    changed();
    toast(message, function () {
      before.rev = state.rev;
      state = before;
      unscheduled = [];
      changed();
    });
  }

  function replan() {
    var out = E.generateSchedule(state.rules, state.queue, state.schedule, { today: todayISO(), nowMin: nowMin() });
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
    return names;
  }
  function color(track, names) { return "c" + (Math.max(0, names.indexOf(track)) % COLORS); }

  function slotRow(day, slot, names) {
    function moveTo(at, dur) {
      slot.at = at; slot.dur = dur; slot.pinned = true;
      E.reflowDay(state.schedule, day, slot, state.rules);
      changed();
    }
    var start = el("input", { type: "time", value: E.fmtTime(slot.at), "aria-label": "Start time", onchange: function () {
      if (!start.value) return renderAll();
      // Keep an after-midnight session on the same planner day.
      var at = E.toMin(start.value), plan = E.dayPlan(day.date, state.rules);
      if (plan.end > 1440 && at + 1440 < plan.end && at < plan.start) at += 1440;
      moveTo(at, slot.dur);
    } });
    var length = el("input", { type: "text", class: "w-dur", value: E.fmtDuration(slot.dur), "aria-label": "Length", onchange: function () {
      moveTo(slot.at, Math.min(1440, E.parseDuration(length.value, slot.dur)));
    } });
    var date = el("input", { type: "date", value: day.date, "aria-label": "Move to date", onchange: function () {
      if (!date.value || date.value === day.date) return renderAll();
      day.slots.splice(day.slots.indexOf(slot), 1);
      slot.pinned = true;
      addSlot(date.value, slot);
      dropEmptyDays();
      changed();
      toast("Moved to " + prettyDate(date.value));
    } });
    var comment = el("input", { type: "text", class: "grow", value: slot.comment, placeholder: "Comment", "aria-label": "Comment", onchange: function () {
      slot.comment = comment.value; touch(slot); save();
    } });

    return el("div", { class: "slot-row " + color(slot.track, names) + (slot.done ? " done" : "") },
      el("input", { type: "checkbox", checked: slot.done, "aria-label": "Done: " + slot.title, onchange: function () {
        slot.done = !slot.done; touch(slot); changed();
      } }),
      el("div", { class: "slot-main" },
        el("div", { class: "slot-title" }, slot.title),
        el("div", { class: "slot-meta" },
          el("span", { class: "slot-time" }, range(slot) + " · " + E.fmtDuration(slot.dur)),
          el("span", { class: "tag" }, slot.track),
          slot.pinned && el("span", { class: "tag plain" }, "Pinned"),
          slot.note && el("span", {}, slot.note)),
        slot.comment && el("div", { class: "slot-comment" }, slot.comment)),
      el("details", { class: "slot-edit no-print" },
        el("summary", { "aria-label": "Edit " + slot.title }, "Edit"),
        el("div", { class: "row" }, start, length, date, comment,
          el("button", { class: "btn btn-sm", title: "Pinned sessions keep their time when you replan", onclick: function () {
            slot.pinned = !slot.pinned; changed();
          } }, slot.pinned ? "Unpin" : "Pin"),
          el("button", { class: "btn btn-sm btn-danger", title: "Removes this session only. Delete the task in Planner to drop it entirely.", onclick: function () {
            undoable("Session removed", function () { day.slots.splice(day.slots.indexOf(slot), 1); dropEmptyDays(); });
          } }, "Remove"))));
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
        total++;
        if (s.done) { done++; return; }
        left += s.dur;
        if (d.date >= today && d.date < weekEnd) week += s.dur;
        if (s.itemId) finish = d.date;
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
    var missed = E.missedSlots(state.schedule, todayISO(), nowMin()).length;
    if (state.dirty) out.push(banner("", "Your tasks or availability changed. Update the schedule to match.", "Update schedule", doReplan));
    else if (missed) out.push(banner("warn", missed + (missed === 1 ? " session was" : " sessions were") + " missed. Move the work to your next free time?", "Reschedule", doReplan));
    E.lateItems(state.schedule, state.queue).forEach(function (l) {
      out.push(banner("warn", "“" + l.title + "” is due " + prettyDate(l.due) + " but finishes " + prettyDate(l.finish) + "."));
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

  function renderSchedule() {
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
      undoable(what + " removed", function () { list.splice(list.indexOf(obj), 1); state.dirty = true; });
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
      field("Order", boundSelect(r, "mode", [["sequential", "One task after another"], ["balanced", "Share time between categories"]], "Order"))
    ]);

    fill("weekEditor", [1, 2, 3, 4, 5, 6, 0].map(function (i) {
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
    fill("trackList", trackNames().map(function (t) { return el("option", { value: t }); }));
    fill("queueEditor", state.queue.map(function (item, i) {
      function move(by) {
        return function () { state.queue.splice(i, 1); state.queue.splice(i + by, 0, item); inputsChanged(true); };
      }
      var cat = bound(item, "track", "text", "Category", { required: true });
      cat.setAttribute("list", "trackList");
      return el("div", { class: "edit-row task-row" },
        el("div", { class: "order" },
          el("button", { class: "btn btn-sm", disabled: i === 0, "aria-label": "Move up", onclick: move(-1) }, "↑"),
          el("button", { class: "btn btn-sm", disabled: i === state.queue.length - 1, "aria-label": "Move down", onclick: move(1) }, "↓")),
        bound(item, "title", "text", "Task", { required: true, class: "grow" }), cat,
        bound(item, "min1x", "text", "Estimate", { duration: true, class: "w-dur", after: function () { item.min1x = Math.max(5, item.min1x); } }),
        boundSelect(item, "priority", [["high", "High"], ["normal", "Normal"], ["low", "Low"]], "Priority"),
        bound(item, "due", "date", "Due date", { optional: true }),
        bound(item, "note", "text", "Note", { placeholder: "Note" }),
        el("span", { class: "muted w-pct" }, Math.min(100, Math.round((done[item.id] || 0) / item.min1x * 100)) + "%"),
        removeButton(state.queue, item, "Task"));
    }));
    if (!state.queue.length) fill("queueEditor", [el("p", { class: "muted" }, "No tasks yet.")]);
    $("calAlertMin").value = r.alertMin;
  }

  function renderTitle() { document.title = state.rules.name + " · Time Planner"; }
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
    expand: function () { state.schedule.forEach(function (d) { openDays[d.date] = true; }); renderSchedule(); },
    collapse: function () { openDays = {}; renderSchedule(); },
    addTask: function () { addPlannerRow(state.queue, { id: S.uid("t"), track: "General", title: "New task", min1x: 30, note: "", priority: "normal", due: "" }); },
    addBlock: function () { addPlannerRow(state.rules.blocks, { id: S.uid("b"), name: "Busy", start: "12:00", dur: 60, days: [] }); },
    addException: function () {
      var t = todayISO();
      addPlannerRow(state.rules.exceptions, { id: S.uid("x"), name: "Holiday", from: t, to: t, off: true, days: [], start: "09:00", end: "17:00", budget: 240 });
    },
    newPlan: function () {
      undoable("Started a new plan", function () {
        state.queue = []; state.schedule = []; state.dirty = false; unscheduled = [];
        state.rules.startDate = todayISO();
      });
    },
    ics: function () { download("time-planner.ics", "text/calendar;charset=utf-8", S.toICS(state, new Date())); },
    exportJson: function () { download("time-planner-backup.json", "application/json", JSON.stringify(state, null, 2)); },
    importJson: function () { $("importFile").click(); },
    print: function () { actions.expand(); switchTab("schedule"); window.print(); },
    connect: connectSync, pushNow: forcePush, pullNow: forcePull, disconnect: disconnectSync
  };
  document.addEventListener("click", function (e) {
    var b = e.target.closest("[data-action], [data-tab]");
    if (!b) return;
    if (b.dataset.tab) switchTab(b.dataset.tab); else actions[b.dataset.action]();
  });

  $("quickAdd").addEventListener("submit", function (e) {
    e.preventDefault();
    var item = S.parseQuickAdd($("quickInput").value);
    if (!item) return toast("Give the task a name");
    undoable("Added “" + item.title + "” (" + E.fmtDuration(item.min1x) + ")", function () { state.queue.push(item); replan(); });
    $("quickInput").value = "";
  });
  $("eventForm").addEventListener("submit", function (e) {
    e.preventDefault();
    var title = $("eventTitle").value.trim();
    undoable("Added “" + title + "”", function () {
      addSlot($("eventDate").value, {
        id: S.uid("e"), itemId: "", track: "Event", title: title, note: "", at: E.toMin($("eventTime").value),
        dur: Math.min(1440, E.parseDuration($("eventDur").value, 60)), credit: 0, done: false, pinned: true, comment: "", mt: 0
      });
      replan();
    });
    $("eventTitle").value = "";
  });
  $("eventDate").value = todayISO();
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
    if (t) undoable("Weekly hours replaced", function () { state.rules.week = S.clone(t.week); state.dirty = true; });
  });
  options($("presetSelect"), [["", "Add a preset…"], ["lunch", "Lunch"], ["sleep", "Sleep"], ["prayers", "Five daily prayers"]], "");
  $("presetSelect").addEventListener("change", function () {
    var key = this.value;
    this.value = "";
    if (key) undoable("Busy times added", function () { state.rules.blocks = state.rules.blocks.concat(S.presetBlocks(key)); state.dirty = true; });
  });

  $("importFile").addEventListener("change", function (e) {
    var file = e.target.files[0];
    e.target.value = "";
    if (!file) return;
    file.text().then(function (text) {
      var next = S.normalize(JSON.parse(text), todayISO());
      undoable("Plan imported", function () {
        next.planId = state.planId; next.rev = state.rev;
        state = next; unscheduled = [];
      });
    }).catch(function (err) { toast("Could not import: " + err.message); });
  });

  // --- Optional Firestore sync: one document per room holding the whole state ---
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

  function push() {
    clearTimeout(pushTimer);
    pushTimer = null;
    if (!syncDocRef) return Promise.resolve();
    return syncDocRef.set(S.clone(state)).then(synced).catch(syncError("Push failed"));
  }
  function receive(data) {
    var remote;
    try { remote = S.normalize(data, todayISO()); } catch (err) { return syncError("Cloud data not usable")(err); }
    var result = S.merge(state, remote, Date.now());
    if (result.changed) {
      if (remote.planId !== state.planId && (state.queue.length || state.schedule.length)) {
        // Joining a room with a different plan: keep this device's plan recoverable.
        var mine = state;
        toast("Switched to the plan in this room", function () { mine.rev = state.rev; mine.planId = state.planId; state = mine; changed(); });
      }
      state = result.state;
      unscheduled = [];
      persist();
      renderAll();
    }
    if (result.push) push(); else synced();
  }
  function pull() {
    return syncDocRef.get({ source: "server" }).then(function (snap) { if (snap.exists) receive(snap.data()); return snap.exists; });
  }

  function initSync(cfg, room) {
    stopSync();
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
      syncDocRef = db.collection("timetables").doc(room);
      var timer = setTimeout(function () {
        setSyncUI("No response", "badge-err", "No server response in 20s. Check that the Firestore database exists, its rules allow access, and no ad blocker or VPN blocks firestore.googleapis.com.");
      }, 20000);
      var unsub = syncDocRef.onSnapshot({ includeMetadataChanges: true }, function (snap) {
        // Cached and not-yet-written snapshots are ignored: localStorage is already the offline copy.
        if (snap.metadata.fromCache || snap.metadata.hasPendingWrites) return;
        clearTimeout(timer);
        if (!snap.exists) push();
        else if (!pushTimer) receive(snap.data());
        else pull().catch(syncError("Pull failed"));
      }, function (err) { clearTimeout(timer); syncError("Firestore error")(err); });
      syncUnsub = function () { clearTimeout(timer); unsub(); };
    }).catch(syncError("Could not connect"));
  }
  function stopSync() {
    if (syncUnsub) syncUnsub();
    clearTimeout(pushTimer);
    syncUnsub = syncDocRef = pushTimer = null;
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
    if (!syncDocRef) return toast("Connect first");
    syncDocRef.get({ source: "server" }).then(function (snap) {
      state.rev = Math.max(state.rev, snap.exists && snap.data().rev || 0) + 1;
      state.updatedAt = Date.now();
      persist();
      return push();
    }).catch(syncError("Push failed"));
  }
  function forcePull() {
    if (!syncDocRef) return toast("Connect first");
    pull().then(function (found) { toast(found ? "Up to date with the cloud" : "This room is empty"); }).catch(syncError("Pull failed"));
  }
  function disconnectSync() {
    stopSync();
    try { localStorage.removeItem(SYNC_CFG_KEY); } catch (e) {}
    setSyncUI("On this device", "badge-info", "Not connected. Your plan is saved on this device only.");
  }

  // iOS Safari suspends background tabs: push before going away, check the server on return.
  function flush() { if (pushTimer) push(); }
  var lastWake = 0;
  function wake() {
    renderBanners();
    if (!syncDocRef || !navigator.onLine || Date.now() - lastWake < 1500) return;
    lastWake = Date.now();
    pull().catch(function (err) { console.warn("Wake check failed", err); });
  }
  window.addEventListener("pagehide", flush);
  document.addEventListener("visibilitychange", function () { if (document.hidden) flush(); else wake(); });
  window.addEventListener("focus", wake);
  window.addEventListener("online", wake);
  window.addEventListener("offline", function () { if (syncDocRef) setSyncUI("Offline", "badge-warn", "Offline. Changes are saved here and sync when you reconnect."); });
  // Two tabs on one device: take over what the other tab saved.
  window.addEventListener("storage", function (e) {
    if (e.key !== STORAGE_KEY || !e.newValue) return;
    try { state = S.normalize(JSON.parse(e.newValue), todayISO()); renderAll(); } catch (err) {}
  });

  // Keep "now", missed sessions and the date current while the app stays open.
  setInterval(function () {
    renderBanners();
    if (!$("todayContent").querySelector("details[open]")) renderToday();
  }, 60000);

  // --- Start ---
  try {
    if (localStorage.getItem(THEME_KEY) === "light") actions.theme();
    var saved = JSON.parse(localStorage.getItem(SYNC_CFG_KEY));
    if (saved) {
      $("firebaseCfgInput").value = JSON.stringify(saved.cfg, null, 2);
      $("syncRoomInput").value = saved.room || "";
      if (saved.cfg && saved.room) initSync(saved.cfg, saved.room);
    }
  } catch (e) {}
  persist();
  renderAll();
  if ("serviceWorker" in navigator && location.protocol !== "file:") {
    navigator.serviceWorker.register("sw.js").catch(function (e) { console.warn("Offline mode unavailable", e); });
  }
})();
