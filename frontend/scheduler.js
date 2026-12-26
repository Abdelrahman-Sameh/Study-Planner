/* Scheduling engine: pure functions, no DOM, no storage.
 *
 * Times inside a day are minutes from that day's midnight ("at") and may exceed 1440
 * when a working window runs past midnight. Weekdays are 0 = Sunday .. 6 = Saturday.
 */
window.PlannerEngine = (function () {
  var DAY = 1440;
  var MAX_DAYS = 1095; // stop looking for free time after three years
  var DONE_EPSILON = 3; // leftover 1x minutes that are only rounding noise

  function toMin(hhmm) {
    var p = String(hhmm || "00:00").split(":");
    return (parseInt(p[0], 10) || 0) * 60 + (parseInt(p[1], 10) || 0);
  }

  function fmtTime(totalMin) {
    var m = ((Math.round(totalMin) % DAY) + DAY) % DAY;
    var h = Math.floor(m / 60), mi = m % 60;
    return (h < 10 ? "0" : "") + h + ":" + (mi < 10 ? "0" : "") + mi;
  }

  /** Accepts 45, "45", "45m", "2h", "1.5h", "1h 30m", "1h30", "1:30", "2:14:19". Returns minutes (min 5). */
  function parseDuration(input, fallback) {
    var dflt = fallback === undefined ? 30 : fallback;
    if (typeof input === "number") return isFinite(input) ? Math.max(5, Math.round(input)) : dflt;
    var s = String(input || "").trim().toLowerCase();
    var total, m;
    if ((m = s.match(/^(\d+):(\d{1,2})(?::(\d{1,2}))?$/))) {
      total = +m[1] * 60 + +m[2] + (+m[3] || 0) / 60;
    } else if ((m = s.match(/^(\d+(?:\.\d+)?)\s*h[a-z]*\s*(?:(\d+)\s*(?:m[a-z]*)?)?$/))) {
      total = parseFloat(m[1]) * 60 + (+m[2] || 0);
    } else if ((m = s.match(/^(\d+(?:\.\d+)?)\s*(?:m[a-z]*)?$/))) {
      total = parseFloat(m[1]);
    } else {
      return dflt;
    }
    return Math.max(5, Math.round(total));
  }

  function fmtDuration(mins) {
    var m = Math.max(0, Math.round(mins || 0));
    var h = Math.floor(m / 60), r = m % 60;
    if (h && r) return h + "h " + r + "m";
    return h ? h + "h" : r + "m";
  }

  function isoToDate(iso) {
    var p = iso.split("-");
    return new Date(+p[0], +p[1] - 1, +p[2]);
  }
  function dateToIso(d) {
    return d.getFullYear() + "-" + ("0" + (d.getMonth() + 1)).slice(-2) + "-" + ("0" + d.getDate()).slice(-2);
  }
  function addDays(iso, delta) {
    var d = isoToDate(iso);
    d.setDate(d.getDate() + delta);
    return dateToIso(d);
  }
  function isoWeekday(iso) { return isoToDate(iso).getDay(); }

  function appliesOn(days, weekday) {
    return !Array.isArray(days) || days.length === 0 || days.indexOf(weekday) !== -1;
  }

  /** Working window for a date: the first matching exception wins, otherwise the weekly pattern. */
  function dayPlan(iso, rules) {
    var wd = isoWeekday(iso);
    var src = null, label = "";
    (rules.exceptions || []).some(function (x) {
      if (iso < x.from || iso > x.to || !appliesOn(x.days, wd)) return false;
      src = { on: !x.off, start: x.start, end: x.end, budget: x.budget };
      label = x.name || "";
      return true;
    });
    if (!src) src = rules.week[wd];
    var start = toMin(src.start), end = toMin(src.end);
    if (end <= start) end += DAY;
    return { on: !!src.on, start: start, end: end, budget: src.budget, label: label };
  }

  /** Recurring busy blocks that touch a date, including ones spilling over either midnight. */
  function blocksFor(iso, rules) {
    var out = [];
    [-1, 0, 1].forEach(function (off) {
      var wd = isoWeekday(addDays(iso, off));
      (rules.blocks || []).forEach(function (b) {
        if (!(b.dur > 0) || !appliesOn(b.days, wd)) return;
        var s = toMin(b.start) + off * DAY;
        if (s + b.dur > 0) out.push({ name: b.name, start: s, end: s + b.dur, sameDay: off === 0 });
      });
    });
    return out.sort(function (a, b) { return a.start - b.start; });
  }

  function slotsAround(iso, slotsByDate, gap, skip) {
    var out = [];
    [-1, 0, 1].forEach(function (off) {
      (slotsByDate[addDays(iso, off)] || []).forEach(function (s) {
        if (skip && skip(s)) return;
        out.push({ start: s.at + off * DAY - gap, end: s.at + s.dur + off * DAY + gap });
      });
    });
    return out;
  }

  /** First free stretch at or after cursor, or null when the window is used up. */
  function nextFree(cursor, end, busy) {
    var moved = true;
    while (moved) {
      moved = false;
      busy.forEach(function (b) {
        if (cursor >= b.start && cursor < b.end) { cursor = b.end; moved = true; }
      });
    }
    if (cursor >= end) return null;
    var limit = end;
    busy.forEach(function (b) { if (b.start > cursor && b.start < limit) limit = b.start; });
    return { start: cursor, end: limit };
  }

  function rank(item) { return item.priority === "high" ? 0 : item.priority === "low" ? 2 : 1; }

  function byDate(schedule) {
    var map = {};
    (schedule || []).forEach(function (d) { map[d.date] = (map[d.date] || []).concat(d.slots || []); });
    return map;
  }

  /**
   * Builds (or rebuilds) the schedule.
   * Finished and pinned slots of `oldSchedule` stay exactly where they are and count towards
   * their task; everything else is laid out again from `opts.today` / `opts.nowMin` onwards.
   * Returns { days, unscheduled: [{ id, title, mins }] }.
   */
  function generateSchedule(rules, queue, oldSchedule, opts) {
    opts = opts || {};
    var speed = Math.max(0.1, rules.speed || 1);
    var gap = Math.max(0, rules.breakMin || 0);
    var maxChunk = rules.maxChunk > 0 ? rules.maxChunk : Infinity;
    var balanced = rules.mode === "balanced";
    var known = {}, slots = {}, credit = {}, usedIds = {}, comments = {};

    queue.forEach(function (q) { known[q.id] = q; });
    (oldSchedule || []).forEach(function (d) {
      (d.slots || []).forEach(function (s) {
        if (s.done || s.pinned) {
          (slots[d.date] = slots[d.date] || []).push(JSON.parse(JSON.stringify(s)));
          usedIds[s.id] = true;
          if (s.itemId) credit[s.itemId] = (credit[s.itemId] || 0) + (s.credit || 0);
        } else if (s.itemId && s.comment) {
          (comments[s.itemId] = comments[s.itemId] || []).push(s.comment);
        }
      });
    });

    var lanes = [], laneByName = {};
    queue.map(function (q, i) { return { q: q, i: i }; }).sort(function (a, b) {
      return rank(a.q) - rank(b.q) ||
        (a.q.due || "9999").localeCompare(b.q.due || "9999") || a.i - b.i;
    }).forEach(function (e) {
      var left = e.q.min1x - (credit[e.q.id] || 0);
      if (left <= DONE_EPSILON) return;
      var name = balanced ? "$" + e.q.track : "$";
      if (!laneByName[name]) lanes.push(laneByName[name] = { used: 0, items: [] });
      laneByName[name].items.push({
        q: e.q, rank: rank(e.q), left1x: left, mins: Math.max(5, Math.round(left / speed)), n: 0
      });
    });

    /** Highest priority first; between equals, the category that has had the least time so far. */
    function pickLane() {
      var best = null;
      lanes.forEach(function (l) {
        if (!l.items.length) return;
        if (!best || l.items[0].rank < best.items[0].rank ||
            (l.items[0].rank === best.items[0].rank && l.used < best.used)) best = l;
      });
      return best;
    }

    var date = rules.startDate;
    if (opts.today && opts.today > date) date = opts.today;

    for (var guard = 0; guard < MAX_DAYS && pickLane(); guard++, date = addDays(date, 1)) {
      var plan = dayPlan(date, rules);
      if (!plan.on || !(plan.budget > 0)) continue;
      var busy = blocksFor(date, rules).concat(slotsAround(date, slots, gap));
      var used = (slots[date] || []).reduce(function (a, s) { return a + (s.itemId ? s.dur : 0); }, 0);
      var minChunk = Math.min(rules.minChunk || 5, plan.budget, maxChunk);
      var cursor = plan.start;
      if (date === opts.today && opts.nowMin > cursor) cursor = Math.ceil(opts.nowMin / 5) * 5;

      var lane;
      while ((lane = pickLane())) {
        var item = lane.items[0];
        var need = Math.min(minChunk, item.mins);
        var budgetLeft = plan.budget - used;
        if (budgetLeft < need) break;
        var win = nextFree(cursor, plan.end, busy);
        if (!win) break;
        var room = win.end - win.start;
        var take = Math.min(item.mins, room, budgetLeft, maxChunk);
        var rest = item.mins - take;
        if (rest > 0 && rest < minChunk) {
          // Never leave a tiny leftover: stretch slightly to finish, or hand some time to the next session.
          if (item.mins <= room && item.mins <= budgetLeft + minChunk) take = item.mins;
          else if (item.mins - minChunk >= minChunk) take = item.mins - minChunk;
        }
        if (take < need) { cursor = win.end; continue; }

        var id;
        do { id = item.q.id + "~" + (++item.n); } while (usedIds[id]);
        usedIds[id] = true;
        var finishes = take >= item.mins;
        var got = finishes ? item.left1x : Math.round(take * speed * 100) / 100;
        (slots[date] = slots[date] || []).push({
          id: id, itemId: item.q.id, track: item.q.track, title: item.q.title, note: item.q.note || "",
          at: win.start, dur: take, credit: got, done: false, pinned: false,
          comment: (comments[item.q.id] || []).shift() || "", mt: 0
        });
        cursor = win.start + take + gap;
        used += take;
        lane.used += take;
        if (finishes) lane.items.shift();
        else { item.mins -= take; item.left1x -= got; }
      }
    }

    var days = Object.keys(slots).sort().map(function (d) {
      return { id: d, date: d, slots: sortSlots(slots[d]) };
    });
    labelParts(days, known, comments);

    var unscheduled = [];
    lanes.forEach(function (l) {
      l.items.forEach(function (it) { unscheduled.push({ id: it.q.id, title: it.q.title, mins: it.mins }); });
    });
    return { days: days, unscheduled: unscheduled };
  }

  function sortSlots(list) { return list.sort(function (a, b) { return a.at - b.at; }); }

  /** Refreshes slot text from the task list, numbers split tasks, and keeps leftover comments. */
  function labelParts(days, known, comments) {
    var groups = {};
    days.forEach(function (d) {
      d.slots.forEach(function (s) {
        if (s.itemId && known[s.itemId]) (groups[s.itemId] = groups[s.itemId] || []).push(s);
      });
    });
    Object.keys(groups).forEach(function (id) {
      var q = known[id], g = groups[id];
      g.forEach(function (s, i) {
        s.title = q.title + (g.length > 1 ? " (" + (i + 1) + "/" + g.length + ")" : "");
        s.track = q.track;
        s.note = q.note || "";
      });
      var extra = comments[id] || [];
      if (extra.length) {
        var last = g[g.length - 1];
        last.comment = [last.comment].concat(extra).filter(Boolean).join(" · ");
      }
    });
  }

  /**
   * After a manual edit of `changed`, lays out the unfinished, unpinned slots that follow it,
   * keeping durations and avoiding busy blocks, pinned slots and finished slots.
   */
  function reflowDay(schedule, day, changed, rules) {
    var gap = Math.max(0, rules.breakMin || 0);
    sortSlots(day.slots);
    var later = day.slots.slice(day.slots.indexOf(changed) + 1).filter(function (s) { return !s.done && !s.pinned; });
    var busy = blocksFor(day.date, rules).concat(
      slotsAround(day.date, byDate(schedule), gap, function (s) { return later.indexOf(s) !== -1; }));
    var cursor = changed.at + changed.dur + gap;
    later.forEach(function (s) {
      var win = nextFree(cursor, Infinity, busy);
      while (win.end - win.start < s.dur) win = nextFree(win.end, Infinity, busy);
      s.at = win.start;
      cursor = s.at + s.dur + gap;
    });
    sortSlots(day.slots);
  }

  /** Unfinished, unpinned slots whose end has passed. */
  function missedSlots(schedule, today, nowMin) {
    var out = [];
    (schedule || []).forEach(function (d) {
      var off = d.date === today ? 0 : d.date === addDays(today, -1) ? DAY : null;
      d.slots.forEach(function (s) {
        if (s.done || s.pinned || d.date > today) return;
        if (off === null || s.at + s.dur <= nowMin + off) out.push(s);
      });
    });
    return out;
  }

  /** Tasks whose last unfinished session falls after their due date. */
  function lateItems(schedule, queue) {
    var finish = {};
    (schedule || []).forEach(function (d) {
      d.slots.forEach(function (s) { if (!s.done && s.itemId) finish[s.itemId] = d.date; });
    });
    return queue.filter(function (q) { return q.due && finish[q.id] && finish[q.id] > q.due; })
      .map(function (q) { return { id: q.id, title: q.title, due: q.due, finish: finish[q.id] }; });
  }

  return {
    toMin: toMin, fmtTime: fmtTime, parseDuration: parseDuration, fmtDuration: fmtDuration,
    isoToDate: isoToDate, dateToIso: dateToIso, addDays: addDays, isoWeekday: isoWeekday,
    dayPlan: dayPlan, blocksFor: blocksFor, sortSlots: sortSlots,
    generateSchedule: generateSchedule, reflowDay: reflowDay,
    missedSlots: missedSlots, lateItems: lateItems
  };
})();
