(function () {
  var E = window.PlannerEngine;
  var STORAGE_KEY = "study_planner_app_v1";
  var SYNC_CFG_KEY = "study_planner_firebase_v1";

  function prettyDate(iso) {
    var p = iso.split("-");
    var d = new Date(parseInt(p[0], 10), parseInt(p[1], 10) - 1, parseInt(p[2], 10));
    return d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
  }
  function todayISO() {
    var d = new Date();
    return d.getFullYear() + "-" + ("0" + (d.getMonth() + 1)).slice(-2) + "-" + ("0" + d.getDate()).slice(-2);
  }

  function loadState() {
    try {
      var raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        var p = JSON.parse(raw);
        if (p && Array.isArray(p.schedule) && p.rules && Array.isArray(p.queue)) return p;
      }
    } catch (e) {}
    var r = E.defaultRules();
    var q = E.buildDefaultQueue();
    return { rev: 0, updatedAt: 0, notes: "", rules: r, queue: q, schedule: E.generateSchedule(r, q, null) };
  }

  var state = loadState();
  var syncDocRef = null, syncUnsub = null, pushTimer = null, applyingRemote = false;

  function setSyncUI(pillText, pillClass, diagText) {
    var pill = document.getElementById("syncPill");
    if (pill) { pill.textContent = pillText; pill.className = "badge " + pillClass; }
    var diag = document.getElementById("syncDiag");
    if (diag && diagText) diag.textContent = diagText;
  }

  function saveState(skipCloud) {
    if (!applyingRemote && !skipCloud) {
      state.rev = (state.rev || 0) + 1;
      state.updatedAt = Date.now();
    }
    try { window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (e) {}
    if (!skipCloud && !applyingRemote && syncDocRef) {
      clearTimeout(pushTimer);
      setSyncUI("Syncing…", "badge-warn", "Pushing rev #" + state.rev + " to Firebase…");
      pushTimer = setTimeout(function () {
        syncDocRef.set(JSON.parse(JSON.stringify(state))).then(function () {
          setSyncUI("Synced ✓", "badge-ok", "Synced rev #" + state.rev + " at " + new Date().toLocaleTimeString());
        }).catch(function (err) {
          setSyncUI("Error", "badge-err", "Push failed: " + (err && err.message ? err.message : err));
        });
      }, 300);
    }
  }

  function trackClass(track) {
    var t = (track || "").toLowerCase();
    if (t.indexOf("rust") !== -1) return "track-rust";
    if (t.indexOf("dp") !== -1 || t.indexOf("pattern") !== -1) return "track-dp";
    if (t.indexOf("ccna") !== -1) return "track-ccna";
    return "track-other";
  }
  function trackBadge(track) {
    var t = (track || "").toLowerCase();
    if (t.indexOf("rust") !== -1) return "badge-rust";
    if (t.indexOf("dp") !== -1 || t.indexOf("pattern") !== -1) return "badge-dp";
    if (t.indexOf("ccna") !== -1) return "badge-ccna";
    return "badge-ok";
  }

  function renderStats() {
    var totalSlots = 0, doneSlots = 0, remMin = 0, doneDays = 0;
    state.schedule.forEach(function (d) {
      var dDone = d.slots.length > 0;
      d.slots.forEach(function (s) {
        totalSlots++;
        if (s.done) doneSlots++; else { remMin += (s.dur || 0); dDone = false; }
      });
      if (dDone) doneDays++;
    });
    var pct = totalSlots ? Math.round((doneSlots / totalSlots) * 100) : 0;
    document.getElementById("statSlots").textContent = doneSlots + "/" + totalSlots;
    document.getElementById("statDays").textContent = doneDays + "/" + state.schedule.length;
    document.getElementById("statHours").textContent = Math.floor(remMin / 60) + "h " + (remMin % 60) + "m";
    var last = state.schedule[state.schedule.length - 1];
    document.getElementById("statFinish").textContent = last ? prettyDate(last.date) : "—";
    document.getElementById("progressLabel").textContent = pct + "% (" + doneSlots + " of " + totalSlots + " sprints)";
    document.getElementById("progressBar").style.width = pct + "%";
  }

  function makeSlotElement(day, slot, si) {
    var row = document.createElement("div");
    row.className = "slot-row " + trackClass(slot.track) + (slot.done ? " done" : "");

    var cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = !!slot.done;
    cb.addEventListener("change", function () { slot.done = cb.checked; saveState(); renderAll(); });

    var tSpan = document.createElement("span");
    tSpan.className = "slot-time";
    tSpan.textContent = slot.start + "–" + slot.end + " (" + E.fmtDuration(slot.dur) + ")";

    var badge = document.createElement("span");
    badge.className = "badge " + trackBadge(slot.track);
    badge.textContent = slot.track;

    var title = document.createElement("div");
    title.className = "slot-title";
    title.textContent = slot.title;
    if (slot.note) {
      var sub = document.createElement("div");
      sub.className = "muted";
      sub.style.fontWeight = "400";
      sub.textContent = slot.note;
      title.appendChild(sub);
    }

    var right = document.createElement("div");
    right.style.cssText = "display:flex; gap:6px; align-items:center; flex-wrap:wrap; width:100%; margin-top:4px;";
    var stIn = document.createElement("input"); stIn.type = "time"; stIn.value = slot.start; stIn.style.padding = "4px 6px"; stIn.title = "Changing start time auto-reflows the rest of the day";
    var enIn = document.createElement("input"); enIn.type = "time"; enIn.value = slot.end; enIn.style.padding = "4px 6px"; enIn.title = "Changing end time adjusts duration and reflows later slots";
    var cmIn = document.createElement("input"); cmIn.type = "text"; cmIn.value = slot.comment || ""; cmIn.placeholder = "Comment / note..."; cmIn.style.flex = "1 1 140px";
    var delB = document.createElement("button"); delB.className = "btn btn-sm btn-danger no-print"; delB.textContent = "×";

    // Auto-reflow the rest of the day whenever start time changes!
    stIn.addEventListener("change", function () {
      slot.start = stIn.value;
      E.reflowDay(day, si, state.rules, 10);
      saveState();
      renderAll();
    });
    // Adjust duration AND reflow all following slots whenever end time changes!
    enIn.addEventListener("change", function () {
      var diff = E.toMin(enIn.value) - E.toMin(slot.start);
      if (diff > 0) {
        slot.dur = diff;
        slot.end = enIn.value;
        if (si + 1 < day.slots.length) {
          var nextStart = E.toMin(slot.end) + 10;
          day.slots[si + 1].start = E.fmtTime(nextStart);
          E.reflowDay(day, si + 1, state.rules, 10);
        }
        saveState();
        renderAll();
      }
    });
    cmIn.addEventListener("change", function () { slot.comment = cmIn.value; saveState(); });
    delB.addEventListener("click", function () { day.slots.splice(si, 1); saveState(); renderAll(); });

    right.appendChild(stIn);
    right.appendChild(document.createTextNode("–"));
    right.appendChild(enIn);
    right.appendChild(cmIn);
    right.appendChild(delB);

    row.appendChild(cb);
    row.appendChild(tSpan);
    row.appendChild(badge);
    row.appendChild(title);
    row.appendChild(right);
    return row;
  }

  function renderToday() {
    var box = document.getElementById("todayContent");
    box.innerHTML = "";
    var tIso = todayISO();
    var target = state.schedule.find(function (d) { return d.date === tIso; }) ||
                 state.schedule.find(function (d) { return d.slots.some(function (s) { return !s.done; }); }) ||
                 state.schedule[0];
    if (!target) {
      box.innerHTML = '<div class="card">No sprints scheduled yet. Go to <strong>Planner &amp; Prayers</strong> to build one!</div>';
      return;
    }
    var card = document.createElement("div");
    card.className = "card";
    var isRealToday = target.date === tIso;
    var modeTxt = target.isVac ? (target.isFri ? "Vacation · Friday" : "Vacation") : "After Work";
    var firstStart = target.slots.length ? target.slots[0].start : "—";
    var lastEnd = target.slots.length ? target.slots[target.slots.length - 1].end : "—";
    var header = document.createElement("div");
    header.style.cssText = "display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;";
    header.innerHTML = '<div><h2>' + (isRealToday ? "Today — " : "Next Up — ") + target.id.toUpperCase() + ' · ' + prettyDate(target.date) + '</h2>' +
      '<div class="muted">' + modeTxt + ' · ' + firstStart + '–' + lastEnd + ' · ' + target.slots.length + ' sprint(s) · <em>change any start time to auto-reflow</em></div></div>' +
      '<button class="btn btn-sm btn-green no-print" onclick="addDaySlot(\'' + target.id + '\')">+ Sprint</button>';
    card.appendChild(header);

    var pBar = document.createElement("div");
    pBar.style.marginTop = "8px";
    E.prayerBlocks(state.rules).forEach(function (b) {
      var sp = document.createElement("span");
      sp.className = "prayer-block-pill";
      sp.textContent = "🕌 " + b.name + " " + E.fmtTime(b.start) + "–" + E.fmtTime(b.end);
      pBar.appendChild(sp);
    });
    card.appendChild(pBar);

    var list = document.createElement("div");
    list.className = "slot-list";
    target.slots.forEach(function (s, si) { list.appendChild(makeSlotElement(target, s, si)); });
    card.appendChild(list);
    box.appendChild(card);
  }

  var openDayIds = {};
  function renderSchedule() {
    var box = document.getElementById("scheduleList");
    box.innerHTML = "";
    var q = (document.getElementById("searchInput").value || "").toLowerCase();
    var mode = document.getElementById("filterMode").value;
    var tIso = todayISO();

    state.schedule.forEach(function (day, di) {
      var allDone = day.slots.length > 0 && day.slots.every(function (s) { return s.done; });
      if (mode === "pending" && allDone) return;
      if (mode === "done" && !allDone) return;
      var haystack = (day.id + " " + day.date + " " + prettyDate(day.date) + " " + day.slots.map(function (s) { return s.title + " " + (s.comment || ""); }).join(" ")).toLowerCase();
      if (q && haystack.indexOf(q) === -1) return;

      var card = document.createElement("div");
      card.className = "day-card" + (day.date === tIso ? " is-today" : "") + (allDone ? " all-done" : "") + (openDayIds[day.id] || q ? " open" : "");

      var head = document.createElement("div");
      head.className = "day-head";
      var totalM = day.slots.reduce(function (a, s) { return a + (s.dur || 0); }, 0);
      var doneM = day.slots.filter(function (s) { return s.done; }).length;
      var span = day.slots.length ? (day.slots[0].start + "–" + day.slots[day.slots.length - 1].end) : "—";
      head.innerHTML = '<div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">' +
        '<strong>' + day.id.toUpperCase() + ' · ' + prettyDate(day.date) + '</strong>' +
        '<span class="badge ' + (day.isVac ? "badge-ok" : "badge-warn") + '">' + (day.isVac ? (day.isFri ? "Vac · Fri" : "Vacation") : "After Work") + '</span>' +
        '<span class="badge badge-info">' + span + ' · ' + doneM + '/' + day.slots.length + ' (' + Math.floor(totalM/60) + 'h ' + (totalM%60) + 'm)</span></div>' +
        '<div class="no-print" style="display:flex; gap:6px;">' +
        '<button class="btn btn-sm" onclick="event.stopPropagation(); shiftSchedule(' + di + ',-1)">-1d</button>' +
        '<button class="btn btn-sm" onclick="event.stopPropagation(); shiftSchedule(' + di + ',1)">+1d</button>' +
        '<button class="btn btn-sm btn-green" onclick="event.stopPropagation(); addDaySlot(\'' + day.id + '\')">+ Sprint</button></div>';
      head.addEventListener("click", function () {
        openDayIds[day.id] = !card.classList.contains("open");
        card.classList.toggle("open");
      });

      var body = document.createElement("div");
      body.className = "day-body";
      var list = document.createElement("div");
      list.className = "slot-list";
      day.slots.forEach(function (s, si) { list.appendChild(makeSlotElement(day, s, si)); });
      body.appendChild(list);

      card.appendChild(head);
      card.appendChild(body);
      box.appendChild(card);
    });
  }

  function renderRules() {
    var r = state.rules;
    document.getElementById("ruleStartDate").value = r.startDate;
    document.getElementById("ruleVacEnd").value = r.vacEnd;
    document.getElementById("ruleVacStart").value = r.vacStart;
    document.getElementById("ruleFriStart").value = r.friStart;
    document.getElementById("ruleWorkStart").value = r.workStart;
    document.getElementById("rulePrayerBuf").value = r.prayerBuffer;
    document.getElementById("ruleSpeed").value = r.speed;
    document.getElementById("ruleVacBudget").value = r.vacBudget;
    document.getElementById("ruleWorkBudget").value = r.workBudget;
    document.getElementById("ruleMode").value = r.scheduleMode || "parallel";
    document.getElementById("calAlertMin").value = r.alertMin != null ? r.alertMin : 10;

    var offBox = document.getElementById("weeklyOffPicker");
    if (offBox) {
      offBox.innerHTML = "";
      var dayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
      if (!Array.isArray(r.weeklyOffDays)) r.weeklyOffDays = [5, 6];
      dayNames.forEach(function (nm, idx) {
        var lbl = document.createElement("label");
        lbl.style.cssText = "display:inline-flex; align-items:center; gap:4px; font-size:0.78rem; background:var(--surface-2); border:1px solid var(--border); padding:3px 7px; border-radius:6px; cursor:pointer;";
        var cb = document.createElement("input");
        cb.type = "checkbox";
        cb.style.width = "14px";
        cb.style.height = "14px";
        cb.checked = r.weeklyOffDays.indexOf(idx) !== -1;
        cb.addEventListener("change", function () {
          var pos = r.weeklyOffDays.indexOf(idx);
          if (cb.checked && pos === -1) r.weeklyOffDays.push(idx);
          if (!cb.checked && pos !== -1) r.weeklyOffDays.splice(pos, 1);
          saveState();
        });
        lbl.appendChild(cb);
        lbl.appendChild(document.createTextNode(nm));
        offBox.appendChild(lbl);
      });
    }

    var pe = document.getElementById("prayerEditor");
    pe.innerHTML = "";
    var buf = Math.max(0, parseInt(r.prayerBuffer, 10) || 0);
    r.prayers.forEach(function (pr, idx) {
      var row = document.createElement("div");
      row.className = "prayer-row";
      row.innerHTML = '<strong>' + pr.name + '</strong>';
      var tIn = document.createElement("input"); tIn.type = "time"; tIn.value = pr.time;
      var out = document.createElement("span"); out.className = "prayer-block-pill";
      out.textContent = "Blocked: " + pr.time + "–" + E.fmtTime(E.toMin(pr.time) + buf);
      tIn.addEventListener("change", function () { r.prayers[idx].time = tIn.value; saveState(); renderRules(); });
      row.appendChild(tIn); row.appendChild(out);
      pe.appendChild(row);
    });

    var qe = document.getElementById("queueEditor");
    qe.innerHTML = "";
    state.queue.forEach(function (item, idx) {
      var row = document.createElement("div");
      row.className = "track-row";
      var tIn = document.createElement("input"); tIn.type = "text"; tIn.value = item.title;
      var trIn = document.createElement("input"); trIn.type = "text"; trIn.value = item.track;
      var mIn = document.createElement("input");
      mIn.type = "text";
      mIn.value = E.fmtDuration(item.min1x);
      mIn.placeholder = "e.g. 1h 30m, 1:30, 90m";
      mIn.title = "Accepts minutes (90), hours (1.5h, 1h 30m), or HH:MM (1:30)";
      var nIn = document.createElement("input"); nIn.type = "text"; nIn.value = item.note || ""; nIn.placeholder = "Note";
      var dB = document.createElement("button"); dB.className = "btn btn-sm btn-danger"; dB.textContent = "×";
      tIn.addEventListener("change", function () { item.title = tIn.value; saveState(); });
      trIn.addEventListener("change", function () { item.track = trIn.value; saveState(); });
      mIn.addEventListener("change", function () {
        item.min1x = E.parseDuration(mIn.value);
        mIn.value = E.fmtDuration(item.min1x);
        saveState();
      });
      nIn.addEventListener("change", function () { item.note = nIn.value; saveState(); });
      dB.addEventListener("click", function () { state.queue.splice(idx, 1); saveState(); renderRules(); });
      row.appendChild(tIn); row.appendChild(trIn); row.appendChild(mIn); row.appendChild(nIn); row.appendChild(dB);
      qe.appendChild(row);
    });
  }

  function renderAll() {
    document.getElementById("generalNotes").value = state.notes || "";
    renderStats();
    renderToday();
    renderSchedule();
    renderRules();
  }

  window.switchTab = function (name) {
    document.querySelectorAll(".panel").forEach(function (p) { p.classList.remove("active"); });
    document.getElementById("tab-" + name).classList.add("active");
    document.querySelectorAll("[data-tab]").forEach(function (b) { b.classList.toggle("active", b.dataset.tab === name); });
  };
  window.renderSchedule = renderSchedule;
  window.expandAllDays = function (open) {
    state.schedule.forEach(function (d) { openDayIds[d.id] = open; });
    renderSchedule();
  };
  window.shiftSchedule = function (idx, delta) {
    for (var i = idx; i < state.schedule.length; i++) {
      state.schedule[i].date = E.addDays(state.schedule[i].date, delta);
      state.schedule[i].isFri = E.isoWeekday(state.schedule[i].date) === 5;
      state.schedule[i].isVac = E.isOffDay(state.schedule[i].date, state.rules);
    }
    saveState(); renderAll();
  };
  window.addDaySlot = function (dayId) {
    var d = state.schedule.find(function (x) { return x.id === dayId; });
    if (!d) return;
    var last = d.slots[d.slots.length - 1];
    var st = last ? E.fmtTime(E.toMin(last.end) + 10) : (d.isVac ? state.rules.vacStart : state.rules.workStart);
    d.slots.push({ id: dayId + "-" + Date.now(), start: st, end: E.fmtTime(E.toMin(st) + 30), dur: 30, track: "Custom", title: "Custom Sprint", note: "", done: false, comment: "" });
    E.reflowDay(d, d.slots.length - 1, state.rules, 10);
    openDayIds[dayId] = true;
    saveState(); renderAll();
  };
  window.addQueueItem = function () {
    state.queue.push({ id: "q-" + Date.now(), track: "Custom", title: "New Topic / Video", min1x: 45, note: "" });
    saveState(); renderRules();
  };
  window.rebuildFromRules = function () {
    var r = state.rules;
    r.startDate = document.getElementById("ruleStartDate").value || r.startDate;
    r.vacEnd = document.getElementById("ruleVacEnd").value || r.vacEnd;
    r.vacStart = document.getElementById("ruleVacStart").value || r.vacStart;
    r.friStart = document.getElementById("ruleFriStart").value || r.friStart;
    r.workStart = document.getElementById("ruleWorkStart").value || r.workStart;
    r.prayerBuffer = parseInt(document.getElementById("rulePrayerBuf").value, 10) || 45;
    r.speed = parseFloat(document.getElementById("ruleSpeed").value) || 1.25;
    r.vacBudget = E.parseDuration(document.getElementById("ruleVacBudget").value || 210);
    r.workBudget = E.parseDuration(document.getElementById("ruleWorkBudget").value || 95);
    r.scheduleMode = document.getElementById("ruleMode").value || "parallel";
    state.schedule = E.generateSchedule(r, state.queue, state.schedule);
    saveState(); renderAll();
    window.switchTab("schedule");
  };
  window.newEmptyPlan = function () {
    if (!confirm("Start a brand-new empty generic plan? (Your current prayer & off-day rules are kept.)")) return;
    state.queue = [{ id: "q-1", track: "Track 1", title: "First Item", min1x: 45, note: "" }];
    state.schedule = E.generateSchedule(state.rules, state.queue, null);
    saveState(); renderAll();
  };
  window.resetDefaults = function () {
    if (!confirm("Reset rules, queue, and schedule back to the default Rust + DP + CCNA plan?")) return;
    state.rules = E.defaultRules();
    state.queue = E.buildDefaultQueue();
    state.schedule = E.generateSchedule(state.rules, state.queue, null);
    saveState(); renderAll();
  };
  window.saveAlertMin = function () {
    state.rules.alertMin = Math.max(0, parseInt(document.getElementById("calAlertMin").value, 10) || 0);
    saveState();
  };
  window.toggleTheme = function () {
    var light = !document.body.classList.contains("light");
    document.body.classList.toggle("light", light);
    document.getElementById("themeBtn").textContent = light ? "Dark" : "Light";
    try { window.localStorage.setItem("study_planner_theme", light ? "light" : "dark"); } catch (e) {}
  };
  window.downloadICS = function () {
    var alertMin = Math.max(0, parseInt(state.rules.alertMin, 10) || 10);
    var lines = ["BEGIN:VCALENDAR","VERSION:2.0","PRODID:-//Study Planner//EN","CALSCALE:GREGORIAN","X-WR-CALNAME:Study Planner"];
    state.schedule.forEach(function (d) {
      var dStr = d.date.replace(/-/g, "");
      d.slots.forEach(function (s, idx) {
        var eDate = E.toMin(s.end) < E.toMin(s.start) ? E.addDays(d.date, 1).replace(/-/g, "") : dStr;
        var st = s.start.replace(":", "") + "00", en = s.end.replace(":", "") + "00";
        lines.push("BEGIN:VEVENT","UID:" + d.id + "-" + idx + "@studyplanner","DTSTAMP:20261225T130000Z","DTSTART:" + dStr + "T" + st,"DTEND:" + eDate + "T" + en,"SUMMARY:" + d.id.toUpperCase() + " · " + s.title,"DESCRIPTION:" + (s.note || "Study sprint"),"BEGIN:VALARM","TRIGGER:-PT" + alertMin + "M","ACTION:DISPLAY","DESCRIPTION:" + s.title + " starts in " + alertMin + " min","END:VALARM","END:VEVENT");
      });
    });
    lines.push("END:VCALENDAR");
    var blob = new Blob([lines.join("\r\n")], { type: "text/calendar;charset=utf-8" });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a"); a.href = url; a.download = "study_reminders.ics";
    document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
  };
  window.exportJSON = function () {
    var blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a"); a.href = url; a.download = "study_planner_backup.json";
    document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
  };
  document.getElementById("importFile").addEventListener("change", function (e) {
    var f = e.target.files[0]; if (!f) return;
    var rd = new FileReader();
    rd.onload = function () {
      try {
        var data = JSON.parse(rd.result);
        if (!data || !Array.isArray(data.schedule)) throw new Error("Invalid backup");
        state = data; saveState(); renderAll(); alert("Imported!");
      } catch (err) { alert("Invalid backup JSON."); }
      e.target.value = "";
    };
    rd.readAsText(f);
  });
  document.getElementById("generalNotes").addEventListener("input", function () {
    state.notes = this.value; saveState();
  });

  // --- Firebase Live Sync (monotonic rev #) ---
  function loadScript(src, cb) {
    if (document.querySelector('script[src="' + src + '"]')) { cb(); return; }
    var sc = document.createElement("script"); sc.src = src; sc.onload = cb;
    sc.onerror = function () { setSyncUI("Error", "badge-err", "Could not load Firebase SDK."); };
    document.head.appendChild(sc);
  }
  function initSync(cfg, room) {
    if (!cfg || !cfg.apiKey || !cfg.projectId || !room) {
      setSyncUI("Bad Config", "badge-err", "Missing apiKey, projectId, or Room ID.");
      return;
    }
    setSyncUI("Connecting…", "badge-warn", "Connecting to " + cfg.projectId + " / room: " + room);
    loadScript("https://www.gstatic.com/firebasejs/10.12.5/firebase-app-compat.js", function () {
      loadScript("https://www.gstatic.com/firebasejs/10.12.5/firebase-firestore-compat.js", function () {
        try {
          if (!firebase.apps.length) firebase.initializeApp(cfg);
          var db = firebase.firestore();
          // Fix flaky WebChannel / slow ISP / iOS Safari hangs + prevent undefined-field errors
          try {
            db.settings({
              experimentalAutoDetectLongPolling: true,
              ignoreUndefinedProperties: true
            });
          } catch (settingsErr) {}
          if (syncUnsub) syncUnsub();
          syncDocRef = db.collection("timetables").doc(room);
          var responded = false;
          var connTimer = setTimeout(function () {
            if (!responded) {
              setSyncUI("Slow/Timeout", "badge-err", "No server response in 20s. Check: (1) Firestore Database is created, (2) Rules allow read/write, (3) disable ad-blocker/VPN for firestore.googleapis.com.");
            }
          }, 20000);
          syncUnsub = syncDocRef.onSnapshot({ includeMetadataChanges: true }, function (snap) {
            if (snap.metadata && snap.metadata.hasPendingWrites) return;
            if (snap.metadata && snap.metadata.fromCache) {
              setSyncUI("Connecting…", "badge-warn", "Reading local cache — waiting for Firestore server…");
              return;
            }
            responded = true;
            clearTimeout(connTimer);
            if (!snap.exists) {
              syncDocRef.set(JSON.parse(JSON.stringify(state)));
              setSyncUI("Synced ✓", "badge-ok", "Created room '" + room + "' on server · rev #" + (state.rev || 0));
              return;
            }
            var remote = snap.data();
            var rRev = remote && typeof remote.rev === "number" ? remote.rev : 0;
            var lRev = state.rev || 0;
            var shouldPull = rRev > lRev || (rRev === lRev && (remote.updatedAt || 0) > (state.updatedAt || 0));
            if (shouldPull) {
              applyingRemote = true;
              state = remote;
              saveState(true);
              renderAll();
              applyingRemote = false;
              setSyncUI("Synced ✓", "badge-ok", "Pulled server rev #" + rRev + " (was #" + lRev + ") at " + new Date().toLocaleTimeString());
            } else {
              setSyncUI("Synced ✓", "badge-ok", "Live · local #" + lRev + " / server #" + rRev + " · " + new Date().toLocaleTimeString());
            }
          }, function (err) {
            responded = true;
            clearTimeout(connTimer);
            setSyncUI("Error", "badge-err", "Firestore error: " + (err && err.message ? err.message : err));
          });
        } catch (err) {
          setSyncUI("Error", "badge-err", "Init error: " + (err && err.message ? err.message : err));
        }
      });
    });
  }
  window.connectSync = function () {
    var raw = (document.getElementById("firebaseCfgInput").value || "").trim();
    var room = (document.getElementById("syncRoomInput").value || "").trim();
    try {
      var cfg = JSON.parse(raw);
      try { window.localStorage.setItem(SYNC_CFG_KEY, JSON.stringify({ cfg: cfg, room: room })); } catch (e) {}
      initSync(cfg, room);
    } catch (e) {
      alert("Paste valid Firebase JSON (double quotes around keys) and a Room ID.");
    }
  };
  window.forcePush = function () {
    if (!syncDocRef) return alert("Connect to Firebase first.");
    setSyncUI("Pushing…", "badge-warn", "Reading server rev and pushing…");
    syncDocRef.get({ source: "server" }).then(function (snap) {
      var serverRev = (snap.exists && typeof snap.data().rev === "number") ? snap.data().rev : 0;
      state.rev = Math.max(state.rev || 0, serverRev) + 1;
      state.updatedAt = Date.now();
      saveState(true);
      return syncDocRef.set(JSON.parse(JSON.stringify(state)));
    }).then(function () {
      setSyncUI("Synced ✓", "badge-ok", "Pushed to server · rev #" + state.rev + " · " + new Date().toLocaleTimeString());
    }).catch(function (err) {
      setSyncUI("Error", "badge-err", "Push failed: " + (err && err.message ? err.message : err));
    });
  };
  window.forcePull = function () {
    if (!syncDocRef) return alert("Connect to Firebase first.");
    setSyncUI("Pulling…", "badge-warn", "Fetching latest from Firestore server…");
    syncDocRef.get({ source: "server" }).then(function (snap) {
      if (!snap.exists) return alert("Room is empty on server — Push from the device with your latest plan first.");
      applyingRemote = true;
      state = snap.data();
      saveState(true);
      renderAll();
      applyingRemote = false;
      setSyncUI("Synced ✓", "badge-ok", "Pulled from server · rev #" + (state.rev || 0) + " · " + new Date().toLocaleTimeString());
    }).catch(function (err) {
      setSyncUI("Error", "badge-err", "Pull failed: " + (err && err.message ? err.message : err));
    });
  };
  window.disconnectSync = function () {
    if (syncUnsub) { syncUnsub(); syncUnsub = null; }
    syncDocRef = null;
    try { window.localStorage.removeItem(SYNC_CFG_KEY); } catch (e) {}
    setSyncUI("Local", "badge-warn", "Disconnected — local storage only.");
  };

  try {
    if (window.localStorage.getItem("study_planner_theme") === "light") {
      document.body.classList.add("light");
      document.getElementById("themeBtn").textContent = "Dark";
    }
    var savedCfg = window.localStorage.getItem(SYNC_CFG_KEY);
    if (savedCfg) {
      var obj = JSON.parse(savedCfg);
      document.getElementById("firebaseCfgInput").value = JSON.stringify(obj.cfg, null, 2);
      document.getElementById("syncRoomInput").value = obj.room || "";
      initSync(obj.cfg, obj.room);
    }
  } catch (e) {}

  renderAll();
})();
