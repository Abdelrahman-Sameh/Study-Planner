/* Week calendar: drag to move, drag the lower edge to resize, tap to open, tap empty space to add.
 * Knows nothing about storage; every change is reported through callbacks. */
window.PlannerCalendar = (function () {
  var E = window.PlannerEngine;
  var PX = 0.9;        // pixels per minute
  var SNAP = 5;        // minutes
  var HOLD_MS = 300;   // touch: hold before a drag starts, so that swiping still scrolls
  var drag = null;

  function div(cls, text) {
    var d = document.createElement("div");
    d.className = cls;
    if (text) d.textContent = text;
    return d;
  }

  /** Visible minutes: every working window and session of the shown days, rounded to hours. */
  function visibleRange(o) {
    var lo = Infinity, hi = -Infinity;
    o.dates.forEach(function (date) {
      var p = E.dayPlan(date, o.rules);
      if (p.on) { lo = Math.min(lo, p.start); hi = Math.max(hi, p.end); }
      o.slotsOn(date).forEach(function (s) { lo = Math.min(lo, s.at); hi = Math.max(hi, s.at + s.dur); });
    });
    if (lo === Infinity) { lo = 540; hi = 1020; }
    return { lo: Math.floor(lo / 60) * 60, hi: Math.ceil(hi / 60) * 60 };
  }

  /**
   * o: { dates, rules, today, nowMin, slotsOn(date), colorOf(slot), dayLabel(date),
   *      onMove(id, date, at, dur), onOpen(id), onCreate(date, at) }
   */
  function render(box, o) {
    var r = visibleRange(o), height = (r.hi - r.lo) * PX;
    var root = div("cal");
    var hours = div("cal-hours");
    hours.append(div("cal-head"));
    var scale = div("cal-scale");
    scale.style.height = height + "px";
    for (var h = r.lo; h <= r.hi; h += 60) {
      var tick = div("cal-tick", E.fmtTime(h));
      tick.style.top = (h - r.lo) * PX + "px";
      scale.append(tick);
    }
    hours.append(scale);
    root.append(hours);

    var columns = o.dates.map(function (date) {
      var wrap = div("cal-day" + (date === o.today ? " is-today" : ""));
      wrap.append(div("cal-head", o.dayLabel(date)));
      var col = div("cal-col");
      col.style.height = height + "px";
      col.style.backgroundSize = "100% " + 60 * PX + "px";
      wrap.append(col);
      root.append(wrap);

      function strip(cls, from, to, text) {
        from = Math.max(from, r.lo); to = Math.min(to, r.hi);
        if (to <= from) return;
        var s = div(cls, text);
        s.style.top = (from - r.lo) * PX + "px";
        s.style.height = (to - from) * PX + "px";
        col.append(s);
      }
      var plan = E.dayPlan(date, o.rules);
      if (!plan.on) strip("cal-off", r.lo, r.hi);
      else { strip("cal-off", r.lo, plan.start); strip("cal-off", plan.end, r.hi); }
      E.blocksFor(date, o.rules).forEach(function (b) { strip("cal-busy", b.start, b.end, b.name); });
      if (date === o.today && o.nowMin >= r.lo && o.nowMin <= r.hi) {
        var now = div("cal-now");
        now.style.top = (o.nowMin - r.lo) * PX + "px";
        col.append(now);
      }

      var prevEnd = -1;
      o.slotsOn(date).forEach(function (s) {
        var node = div("cal-slot " + o.colorOf(s) + (s.done ? " done" : "") + (s.pinned ? " pinned" : ""));
        node.dataset.id = s.id;
        node.tabIndex = 0;
        node.setAttribute("role", "button");
        node.setAttribute("aria-label", s.title + ", " + E.fmtTime(s.at) + ", " + E.fmtDuration(s.dur) + ". Open to edit");
        node.title = s.title + "\n" + E.fmtTime(s.at) + "–" + E.fmtTime(s.at + s.dur);
        node.style.top = (s.at - r.lo) * PX + "px";
        node.style.height = Math.max(16, s.dur * PX - 1) + "px";
        if (s.at < prevEnd) node.style.left = "40%"; // overlapping pinned sessions stay visible
        prevEnd = Math.max(prevEnd, s.at + s.dur);
        node.append(div("cal-title", s.title), div("cal-time", E.fmtTime(s.at)), div("cal-grip"));
        node.addEventListener("keydown", function (e) {
          if (e.key === "Enter" || e.key === " ") { e.preventDefault(); o.onOpen(s.id); }
        });
        node.addEventListener("pointerdown", function (e) { press(e, node, s, date, o, r, columns); });
        col.append(node);
      });

      col.addEventListener("click", function (e) {
        if (e.target.closest(".cal-slot")) return;
        var at = r.lo + (e.clientY - col.getBoundingClientRect().top) / PX;
        o.onCreate(date, Math.floor(at / 15) * 15);
      });
      return { date: date, col: col };
    });

    // Must exist before the touch starts, otherwise the browser ignores preventDefault.
    root.addEventListener("touchmove", function (e) { if (drag && drag.active) e.preventDefault(); }, { passive: false });
    root.addEventListener("contextmenu", function (e) { if (drag) e.preventDefault(); });
    box.replaceChildren(root);
  }

  function press(e, node, slot, date, o, r, columns) {
    if (e.button !== 0 || drag) return;
    var resize = e.target.classList.contains("cal-grip");
    var from = columns.findIndex(function (c) { return c.date === date; });
    var grab = e.clientY - columns[from].col.getBoundingClientRect().top;
    var x0 = e.clientX, y0 = e.clientY;
    var at = slot.at, dur = slot.dur, to = from;
    var timeLabel = node.querySelector(".cal-time");
    var hold = null;
    drag = { active: false };

    function begin() {
      drag.active = true;
      try { node.setPointerCapture(e.pointerId); } catch (err) {}
      node.classList.add("dragging");
    }
    function move(ev) {
      if (ev.pointerId !== e.pointerId) return;
      if (!drag.active) {
        if (Math.abs(ev.clientX - x0) + Math.abs(ev.clientY - y0) < 6) return;
        if (e.pointerType !== "mouse" && !resize) return finish(); // a swipe, not a hold
        begin();
      }
      var y = ev.clientY - columns[from].col.getBoundingClientRect().top;
      var delta = Math.round((y - grab) / PX / SNAP) * SNAP;
      if (resize) {
        dur = Math.max(SNAP, slot.dur + delta);
        node.style.height = dur * PX - 1 + "px";
      } else {
        at = Math.min(r.hi - SNAP, Math.max(r.lo, Math.round((slot.at + delta) / SNAP) * SNAP));
        columns.forEach(function (c, i) {
          var b = c.col.getBoundingClientRect();
          if (ev.clientX >= b.left && ev.clientX < b.right) to = i;
        });
        var dx = columns[to].col.getBoundingClientRect().left - columns[from].col.getBoundingClientRect().left;
        node.style.transform = "translate(" + dx + "px," + (at - slot.at) * PX + "px)";
      }
      timeLabel.textContent = E.fmtTime(at) + "–" + E.fmtTime(at + dur);
    }
    function finish() {
      clearTimeout(hold);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      node.classList.remove("dragging");
      drag = null;
    }
    function up(ev) {
      if (ev.pointerId !== e.pointerId) return;
      var active = drag.active;
      finish();
      if (!active) return o.onOpen(slot.id);
      if (to !== from || at !== slot.at || dur !== slot.dur) o.onMove(slot.id, columns[to].date, at, dur);
    }
    function cancel() {
      finish();
      node.style.transform = "";
      node.style.height = Math.max(16, slot.dur * PX - 1) + "px";
      timeLabel.textContent = E.fmtTime(slot.at);
    }
    if (resize) begin();
    else if (e.pointerType !== "mouse") hold = setTimeout(begin, HOLD_MS);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
  }

  return { render: render, isDragging: function () { return !!drag; } };
})();
