/* State model: defaults, templates, validation, v1 migration, sync merge, quick-add parsing, .ics.
 * Pure functions, no DOM and no storage. */
window.PlannerStore = (function () {
  var E = window.PlannerEngine;
  var ALL = [0, 1, 2, 3, 4, 5, 6];
  var seq = 0;

  function uid(prefix) {
    return prefix + Date.now().toString(36) + (seq++).toString(36) + Math.random().toString(36).slice(2, 6);
  }
  function clone(x) { return JSON.parse(JSON.stringify(x)); }

  function week(workDays, start, end, budget) {
    return ALL.map(function (d) {
      return { on: workDays.indexOf(d) !== -1, start: start, end: end, budget: budget };
    });
  }

  function defaultRules(today) {
    return {
      name: "My plan", startDate: today, speed: 1, breakMin: 10, minChunk: 25, maxChunk: 90,
      mode: "sequential", alertMin: 10,
      week: week([1, 2, 3, 4, 5], "09:00", "17:00", 360),
      exceptions: [],
      blocks: [{ id: "lunch", name: "Lunch", start: "12:30", dur: 60, days: [] }]
    };
  }

  function emptyState(today) {
    return {
      version: 2, planId: uid("p"), rev: 0, updatedAt: 0, notes: "", notesMt: 0, dirty: false,
      rules: defaultRules(today), queue: [], schedule: []
    };
  }

  /* Starting points for the weekly pattern. They change availability only, never tasks. */
  var TEMPLATES = {
    work: { label: "Work week (Mon–Fri, 9–5)", week: week([1, 2, 3, 4, 5], "09:00", "17:00", 360) },
    evenings: {
      label: "Evenings + weekends",
      week: ALL.map(function (d) {
        return d === 0 || d === 6 ? { on: true, start: "10:00", end: "17:00", budget: 210 }
          : { on: true, start: "19:00", end: "22:00", budget: 90 };
      })
    },
    daily: { label: "Every day, 1 hour", week: week(ALL, "18:00", "21:00", 60) }
  };

  /* Ready-made busy blocks. Prayer times are Cairo winter values, meant to be edited. */
  var BLOCK_PRESETS = {
    lunch: [["Lunch", "12:30", 60]],
    sleep: [["Sleep", "23:00", 480]],
    prayers: [["Fajr", "05:18", 45], ["Dhuhr", "12:00", 45], ["Asr", "14:50", 45], ["Maghrib", "17:10", 45], ["Isha", "18:32", 45]]
  };
  function presetBlocks(key) {
    return BLOCK_PRESETS[key].map(function (b) {
      return { id: uid("b"), name: b[0], start: b[1], dur: b[2], days: [] };
    });
  }

  // --- Validation: everything read from storage, a file or the cloud goes through normalize() ---
  function str(v, d) { return typeof v === "string" ? v : typeof v === "number" ? String(v) : (d || ""); }
  function num(v, d, lo, hi) {
    var n = typeof v === "string" ? parseFloat(v) : v;
    return typeof n === "number" && isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
  }
  function time(v, d) { return /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : d; }
  function isIso(v) {
    return typeof v === "string" && /^\d{4}-\d\d-\d\d$/.test(v) && E.dateToIso(E.isoToDate(v)) === v;
  }
  function list(v) { return Array.isArray(v) ? v.filter(function (x) { return x && typeof x === "object"; }) : []; }
  function weekdays(v) {
    return Array.isArray(v) ? ALL.filter(function (d) { return v.indexOf(d) !== -1; }) : [];
  }

  /** Returns a valid v2 state, migrating v1 data. Throws if `raw` is not a planner state at all. */
  function normalize(raw, today) {
    if (!raw || typeof raw !== "object" || !Array.isArray(raw.schedule)) throw new Error("Not a planner file");
    if (raw.version > 2) throw new Error("This plan was saved by a newer version of the app");
    if (raw.version !== 2) raw = migrateV1(raw, today);
    var r = raw.rules || {}, d = defaultRules(today);

    var rules = {
      name: str(r.name, d.name), startDate: isIso(r.startDate) ? r.startDate : d.startDate,
      speed: num(r.speed, 1, 0.1, 5), breakMin: num(r.breakMin, 10, 0, 240),
      minChunk: num(r.minChunk, 25, 5, 480), maxChunk: num(r.maxChunk, 90, 0, 1440),
      mode: r.mode === "balanced" ? "balanced" : "sequential", alertMin: num(r.alertMin, 10, 0, 10080),
      week: d.week.map(function (dw, i) {
        var w = (Array.isArray(r.week) && r.week[i]) || dw;
        return { on: !!w.on, start: time(w.start, dw.start), end: time(w.end, dw.end), budget: num(w.budget, dw.budget, 0, 1440) };
      }),
      exceptions: list(r.exceptions).filter(function (x) { return isIso(x.from) && isIso(x.to); }).map(function (x) {
        return {
          id: str(x.id) || uid("x"), name: str(x.name), from: x.from, to: x.to, off: !!x.off, days: weekdays(x.days),
          start: time(x.start, "09:00"), end: time(x.end, "17:00"), budget: num(x.budget, 240, 0, 1440)
        };
      }),
      blocks: list(r.blocks).map(function (b) {
        return { id: str(b.id) || uid("b"), name: str(b.name, "Busy"), start: time(b.start, "12:00"), dur: num(b.dur, 0, 0, 1440), days: weekdays(b.days) };
      })
    };

    var seen = {};
    var queue = list(raw.queue).map(function (q) {
      var id = str(q.id);
      if (!id || seen["$" + id]) id = uid("t");
      seen["$" + id] = true;
      return {
        id: id, track: str(q.track).trim() || "General", title: str(q.title, "Untitled"),
        min1x: E.parseDuration(q.min1x), note: str(q.note),
        priority: q.priority === "high" || q.priority === "low" ? q.priority : "normal",
        due: isIso(q.due) ? q.due : ""
      };
    });

    var days = {};
    list(raw.schedule).forEach(function (day) {
      if (!isIso(day.date)) return;
      var target = days[day.date] = days[day.date] || { id: day.date, date: day.date, slots: [] };
      list(day.slots).forEach(function (s) {
        var id = str(s.id);
        if (!id || seen["s$" + id]) id = uid("s");
        seen["s$" + id] = true;
        var dur = Math.round(num(s.dur, 30, 1, 1440));
        target.slots.push({
          id: id, itemId: str(s.itemId), track: str(s.track) || "General", title: str(s.title, "Untitled"), note: str(s.note),
          at: Math.round(num(s.at, 540, 0, 2879)), dur: dur, credit: num(s.credit, 0, 0, 1e6),
          done: !!s.done, pinned: !!s.pinned, comment: str(s.comment), mt: num(s.mt, 0, 0, 1e15)
        });
      });
      E.sortSlots(target.slots);
    });

    return {
      version: 2, planId: str(raw.planId) || uid("p"), rev: num(raw.rev, 0, 0, 1e12), updatedAt: num(raw.updatedAt, 0, 0, 1e15),
      notes: str(raw.notes), notesMt: num(raw.notesMt, 0, 0, 1e15), dirty: !!raw.dirty, rules: rules, queue: queue,
      schedule: Object.keys(days).sort().map(function (k) { return days[k]; })
    };
  }

  /** v1 had fixed vacation/Friday/after-work rules, a prayer list, and matched progress by title. */
  function migrateV1(old, today) {
    var r = old.rules || {}, speed = num(r.speed, 1.25, 0.5, 5);
    var off = Array.isArray(r.weeklyOffDays) ? r.weeklyOffDays : [5, 6];
    function win(start, budget) {
      return { on: true, start: start, end: E.fmtTime(E.toMin(start) + 420), budget: budget };
    }
    var vac = win(time(r.vacStart, "10:30"), num(r.vacBudget, 210, 25, 1440));
    var fri = win(time(r.friStart, "14:00"), vac.budget);
    var work = win(time(r.workStart, "22:00"), num(r.workBudget, 95, 25, 1440));
    var start = isIso(r.startDate) ? r.startDate : today;

    var exceptions = [];
    if (isIso(r.vacEnd) && r.vacEnd >= start) {
      [[fri, [5], "Vacation (Friday)"], [vac, [], "Vacation"]].forEach(function (v) {
        exceptions.push({ id: uid("x"), name: v[2], from: start, to: r.vacEnd, off: false, days: v[1], start: v[0].start, end: v[0].end, budget: v[0].budget });
      });
    }

    var queue = list(old.queue).map(function (q) {
      var c = clone(q);
      c.id = str(q.id) || uid("t");
      return c;
    });
    var byTitle = {};
    queue.forEach(function (q) { if (!byTitle["$" + q.title]) byTitle["$" + q.title] = q; });

    var schedule = list(old.schedule).map(function (d) {
      var prev = -1;
      return {
        date: d.date,
        slots: list(d.slots).map(function (s, i) {
          var title = str(s.title);
          var item = byTitle["$" + title] || byTitle["$" + title.replace(/ \(Pt \d+\)$/, "")];
          var at = E.toMin(s.start);
          if (at < prev) at += 1440;
          prev = at;
          var dur = num(s.dur, 30, 1, 1440);
          return {
            // Derived from position, so two devices migrating the same plan get the same ids.
            id: "v1-" + d.date + "-" + i, itemId: item ? item.id : "", track: s.track, title: title, note: s.note,
            at: at, dur: dur, credit: item ? dur * speed : 0, done: !!s.done,
            pinned: !item && /-\d{12,}$/.test(str(s.id)), // manually added sprints
            comment: s.comment, mt: s.done || s.comment ? 1 : 0
          };
        })
      };
    });

    return {
      version: 2, planId: "v1", rev: old.rev, updatedAt: old.updatedAt, notes: old.notes, notesMt: old.notes ? 1 : 0,
      rules: {
        name: "My plan", startDate: start, speed: speed, breakMin: 10, minChunk: 25, maxChunk: 0,
        mode: r.scheduleMode === "sequential" ? "sequential" : "balanced", alertMin: r.alertMin,
        week: ALL.map(function (d) { return clone(off.indexOf(d) === -1 ? work : d === 5 ? fri : vac); }),
        exceptions: exceptions,
        blocks: list(r.prayers).map(function (p) {
          return { id: uid("b"), name: p.name, start: p.time, dur: num(r.prayerBuffer, 45, 0, 600), days: [] };
        })
      },
      queue: queue, schedule: schedule
    };
  }

  // --- Sync ---
  function isNewer(a, b) { return a.rev !== b.rev ? a.rev > b.rev : a.updatedAt > b.updatedAt; }

  /**
   * Combines two normalized states. The newer one (rev, then updatedAt) supplies the plan;
   * for each slot's done/comment, and for the notes, the most recent edit wins on its own.
   * Different planIds are unrelated plans, so the cloud copy is taken as it is.
   * Returns { state, changed: local must update, push: cloud must update }.
   */
  function merge(local, remote, now) {
    if (local.planId !== remote.planId) return { state: clone(remote), changed: true, push: false };
    if (local.rev === remote.rev && local.updatedAt === remote.updatedAt) return { state: local, changed: false, push: false };
    var localWins = isNewer(local, remote);
    var out = clone(localWins ? local : remote), other = localWins ? remote : local;
    var edits = {}, added = false;
    other.schedule.forEach(function (d) { d.slots.forEach(function (s) { edits[s.id] = s; }); });
    out.schedule.forEach(function (d) {
      d.slots.forEach(function (s) {
        var o = edits[s.id];
        if (o && o.mt > s.mt) { s.done = o.done; s.comment = o.comment; s.mt = o.mt; added = true; }
      });
    });
    if (other.notesMt > out.notesMt) { out.notes = other.notes; out.notesMt = other.notesMt; added = true; }
    if (added) { out.rev = Math.max(local.rev, remote.rev) + 1; out.updatedAt = now; }
    return { state: out, changed: !localWins || added, push: localWins || added };
  }

  // --- Quick add: "Write report 1h 30m #work !high due:2027-01-15" ---
  function parseQuickAdd(text) {
    var item = { id: uid("t"), track: "General", title: "", min1x: 30, note: "", priority: "normal", due: "" };
    var s = " " + text + " ";
    s = s.replace(/\s#([^\s#]+)(?=\s)/, function (_, t) { item.track = t; return " "; });
    s = s.replace(/\s!(high|low)(?=\s)/i, function (_, p) { item.priority = p.toLowerCase(); return " "; });
    s = s.replace(/\sdue:(\S+)(?=\s)/i, function (all, d) { if (!isIso(d)) return all; item.due = d; return " "; });
    s = s.replace(/\s(\d+(?:\.\d+)?h(?:\s*\d+m)?|\d+m(?:in)?)(?=\s)/i, function (_, d) { item.min1x = E.parseDuration(d); return " "; });
    item.title = s.replace(/\s+/g, " ").trim();
    return item.title ? item : null;
  }

  // --- Calendar export (RFC 5545, floating local times) ---
  function icsText(s) {
    return String(s).replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
  }
  function fold(line) {
    var out = "", bytes = 0;
    Array.from(line).forEach(function (ch) {
      var c = ch.codePointAt(0), n = c < 128 ? 1 : c < 2048 ? 2 : c < 65536 ? 3 : 4;
      if (bytes + n > 73) { out += "\r\n "; bytes = 1; }
      out += ch; bytes += n;
    });
    return out;
  }
  function toICS(state, now) {
    function stamp(date, at) {
      return E.addDays(date, Math.floor(at / 1440)).replace(/-/g, "") + "T" + E.fmtTime(at).replace(":", "") + "00";
    }
    var utc = now.toISOString().replace(/[-:]/g, "").replace(/\.\d+/, "");
    var alert = Math.round(state.rules.alertMin);
    var lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Time Planner//EN", "CALSCALE:GREGORIAN", "X-WR-CALNAME:" + icsText(state.rules.name)];
    state.schedule.forEach(function (d) {
      d.slots.forEach(function (s) {
        if (s.done) return;
        lines.push("BEGIN:VEVENT", "UID:" + icsText(s.id) + "@timeplanner", "DTSTAMP:" + utc,
          "DTSTART:" + stamp(d.date, s.at), "DTEND:" + stamp(d.date, s.at + s.dur),
          "SUMMARY:" + icsText(s.title), "CATEGORIES:" + icsText(s.track));
        var desc = [s.note, s.comment].filter(Boolean).join("\n");
        if (desc) lines.push("DESCRIPTION:" + icsText(desc));
        lines.push("BEGIN:VALARM", "TRIGGER:-PT" + alert + "M", "ACTION:DISPLAY", "DESCRIPTION:" + icsText(s.title), "END:VALARM", "END:VEVENT");
      });
    });
    lines.push("END:VCALENDAR");
    return lines.map(fold).join("\r\n") + "\r\n";
  }

  return {
    TEMPLATES: TEMPLATES, uid: uid, clone: clone, defaultRules: defaultRules, emptyState: emptyState,
    presetBlocks: presetBlocks, normalize: normalize, merge: merge, parseQuickAdd: parseQuickAdd, toICS: toICS
  };
})();
