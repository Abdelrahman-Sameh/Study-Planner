/* Reusable scheduling, prayer-buffer & auto-reflow engine */
window.PlannerEngine = (function () {
  var CCNA_TOPICS = [
    "Network Devices","Interfaces & Cables","OSI & TCP/IP","Intro to CLI",
    "Ethernet LAN Switching Pt 1","Ethernet LAN Switching Pt 2","IPv4 Addressing Pt 1","IPv4 Addressing Pt 2",
    "Switch Interfaces","IPv4 Header","Static Routing","Life of a Packet",
    "Subnetting Pt 1","Subnetting Pt 2","Subnetting Pt 3 (VLSM)","VLANs Pt 1",
    "VLANs Pt 2","VLANs Pt 3","DTP & VTP","STP Pt 1",
    "STP Pt 2","RSTP","EtherChannel","Dynamic Routing",
    "RIP & EIGRP","OSPF Pt 1","OSPF Pt 2","OSPF Pt 3",
    "FHRP","TCP & UDP","IPv6 Pt 1","IPv6 Pt 2",
    "IPv6 Pt 3","Standard ACLs","Extended ACLs","CDP & LLDP",
    "NTP","DNS","DHCP","SNMP",
    "Syslog","SSH","FTP & TFTP","NAT Pt 1",
    "NAT Pt 2 (PAT)","QoS Pt 1","QoS Pt 2","Security Fundamentals",
    "Port Security","DHCP Snooping","DAI","LAN Architectures",
    "WAN Architectures","Virtualization / Cloud","Wireless Principles","Wireless Architectures",
    "Wireless Security","Wireless Config","Automation Intro","JSON, XML, YAML",
    "REST APIs","SDN","Ansible, Puppet & Chef"
  ];

  function toMin(hhmm) {
    var p = (hhmm || "00:00").split(":");
    return (parseInt(p[0], 10) || 0) * 60 + (parseInt(p[1], 10) || 0);
  }

  /**
   * Parses flexible duration syntax:
   *   "45", "45m" -> 45
   *   "2h", "1.5h" -> 120, 90
   *   "1h 30m", "2h14m" -> 90, 134
   *   "1:30", "2:14:19" -> 90, 134
   */
  function parseDuration(input) {
    if (typeof input === "number" && isFinite(input)) return Math.max(5, Math.round(input));
    var s = String(input || "").trim().toLowerCase();
    if (!s) return 30;
    // HH:MM:SS or HH:MM
    if (s.indexOf(":") !== -1) {
      var parts = s.split(":").map(function (x) { return parseFloat(x) || 0; });
      if (parts.length === 3) return Math.max(5, Math.round(parts[0] * 60 + parts[1] + parts[2] / 60));
      if (parts.length === 2) return Math.max(5, Math.round(parts[0] * 60 + parts[1]));
    }
    // "1h 30m", "1.5h", "45m"
    var hMatch = s.match(/(\d+(?:\.\d+)?)\s*h/);
    var mMatch = s.match(/(\d+(?:\.\d+)?)\s*m/);
    if (hMatch || mMatch) {
      var total = (hMatch ? parseFloat(hMatch[1]) * 60 : 0) + (mMatch ? parseFloat(mMatch[1]) : 0);
      return Math.max(5, Math.round(total));
    }
    var n = parseFloat(s);
    return isFinite(n) ? Math.max(5, Math.round(n)) : 30;
  }

  function fmtDuration(mins) {
    var m = Math.max(0, Math.round(mins || 0));
    var h = Math.floor(m / 60), r = m % 60;
    if (h && r) return h + "h " + r + "m";
    if (h) return h + "h";
    return r + "m";
  }

  function fmtTime(totalMin) {
    var m = ((totalMin % 1440) + 1440) % 1440;
    var h = Math.floor(m / 60), mi = m % 60;
    return (h < 10 ? "0" : "") + h + ":" + (mi < 10 ? "0" : "") + mi;
  }

  function addDays(iso, delta) {
    var p = iso.split("-");
    var d = new Date(parseInt(p[0], 10), parseInt(p[1], 10) - 1, parseInt(p[2], 10) + delta);
    return d.getFullYear() + "-" + ("0" + (d.getMonth() + 1)).slice(-2) + "-" + ("0" + d.getDate()).slice(-2);
  }

  function isoWeekday(iso) {
    var p = iso.split("-");
    return new Date(parseInt(p[0], 10), parseInt(p[1], 10) - 1, parseInt(p[2], 10)).getDay();
  }

  function prayerBlocks(rules) {
    var buf = Math.max(0, parseInt(rules.prayerBuffer, 10) || 0);
    return (rules.prayers || []).map(function (pr) {
      var s = toMin(pr.time);
      return { name: pr.name, start: s, end: s + buf };
    }).sort(function (a, b) { return a.start - b.start; });
  }

  function skipPrayer(cursor, dur, blocks) {
    var moved = true;
    var guard = 0;
    while (moved && guard < 12) {
      moved = false;
      guard++;
      for (var i = 0; i < blocks.length; i++) {
        var b = blocks[i];
        // If slot starts inside prayer window OR overlaps prayer window, push past buffer
        if (cursor < b.end && (cursor + dur) > b.start) {
          cursor = b.end;
          moved = true;
        }
      }
    }
    return cursor;
  }

  /**
   * Auto-reflows a day's timeline starting from `changedIdx`:
   * preserves each slot's duration, adds a 10m break between slots,
   * and automatically jumps over any prayer + buffer window.
   */
  function reflowDay(day, changedIdx, rules, breakMin) {
    var gap = typeof breakMin === "number" ? breakMin : 10;
    var blocks = prayerBlocks(rules);
    if (!day || !day.slots || changedIdx < 0 || changedIdx >= day.slots.length) return;
    var first = day.slots[changedIdx];
    var dur = Math.max(5, parseInt(first.dur, 10) || 30);
    var cursor = skipPrayer(toMin(first.start), dur, blocks);
    first.start = fmtTime(cursor);
    first.end = fmtTime(cursor + dur);
    first.dur = dur;
    cursor = cursor + dur + gap;

    for (var i = changedIdx + 1; i < day.slots.length; i++) {
      var s = day.slots[i];
      var sDur = Math.max(5, parseInt(s.dur, 10) || 30);
      var sStart = skipPrayer(cursor, sDur, blocks);
      s.start = fmtTime(sStart);
      s.end = fmtTime(sStart + sDur);
      s.dur = sDur;
      cursor = sStart + sDur + gap;
    }
  }

  function findNextFreeWindow(cursor, blocks, endOfDay) {
    for (var i = 0; i < blocks.length; i++) {
      var b = blocks[i];
      if (cursor >= b.start && cursor < b.end) cursor = b.end;
    }
    if (cursor >= endOfDay) return null;
    var limit = endOfDay;
    for (var j = 0; j < blocks.length; j++) {
      if (blocks[j].start > cursor && blocks[j].start < limit) {
        limit = blocks[j].start;
        break;
      }
    }
    return { start: cursor, end: limit };
  }

  function buildDefaultQueue() {
    var items = [
      // Domain 1: Software Engineering (Rust first, then Design Patterns — no messy overlap)
      { id: "r1", track: "Rust", title: "Rust R1 — Crash Course", min1x: 134, note: "Install rustup" },
      { id: "r2", track: "Rust", title: "Rust R2 — Basics", min1x: 118, note: "02Basics/01_introduction.pptx" },
      { id: "r3", track: "Rust", title: "Rust R3 — Ownership & Structs", min1x: 105, note: "02 Common Programming Concepts.pdf" },
      { id: "r4", track: "Rust", title: "Rust R4 — Packages & Collections", min1x: 99, note: "03 Packages,Collections.pdf" },
      { id: "dp1", track: "DP", title: "DP1 — SOLID, UML, PlantUML", min1x: 168, note: "01SOLID_UML_PlantUML/01_introduction.pptx" },
      { id: "dp2", track: "DP", title: "DP2 — Creational Patterns", min1x: 169, note: "creational.mp4" },
      { id: "dp3", track: "DP", title: "DP3 — Structural Patterns", min1x: 105, note: "02_Structural.pdf" },
      { id: "dp4", track: "DP", title: "DP4 — Behavioural Patterns Pt 1", min1x: 126, note: "Part 1" },
      { id: "dp5", track: "DP", title: "DP5 — Behavioural Patterns Pt 2", min1x: 143, note: "03_Behavioral.pptx" },
      // Domain 2: Embedded / RTOS (Official BlackBerry QNX Realtime Programming, IPC → Deployment: ~19h)
      { id: "qnx5", track: "QNX", title: "QNX 5 — Interprocess Communication (IPC)", min1x: 420, note: "Official module (7h): MsgSend/Receive/Reply, Pulses, Shared Mem" },
      { id: "qnx6", track: "QNX", title: "QNX 6 — POSIX IPC & Comparing IPC Methods", min1x: 150, note: "Official modules (2h + 30m)" },
      { id: "qnx7", track: "QNX", title: "QNX 7 — Timers, Clocks & Timeouts", min1x: 120, note: "Official module (~2h): periodic timers & timer_timeout" },
      { id: "qnx8", track: "QNX", title: "QNX 8 — Hardware Programming & Interrupts", min1x: 150, note: "Official module (~2.5h): MMIO, InterruptAttach/Wait, DMA" },
      { id: "qnx9", track: "QNX", title: "QNX 9 — Introduction to Resource Managers", min1x: 180, note: "Official module (3h): POSIX namespace & custom drivers" },
      { id: "qnx10", track: "QNX", title: "QNX 10 — Building & Deploying QNX OS Images", min1x: 120, note: "Official module (~2h): boot/IFS images & target deployment" }
    ];
    // Domain 3: Networking (CCNA runs cleanly in parallel with Software/QNX)
    for (var i = 1; i <= 63; i++) {
      items.push({
        id: "ccna" + i,
        track: "CCNA",
        title: "CCNA " + i + " (Vid #" + (2 * i - 1) + "–#" + (2 * i) + ") — " + CCNA_TOPICS[i - 1],
        min1x: 55,
        note: "Lecture + Packet Tracer Lab"
      });
    }
    items.push({ id: "ccna-mega", track: "CCNA", title: "CCNA Mega Lab (Capstone)", min1x: 150, note: "Full topology walkthrough" });
    return items;
  }

  function defaultRules() {
    return {
      startDate: "2026-12-25",
      vacEnd: "2027-01-03",
      weeklyOffDays: [5, 6], // 5 = Friday, 6 = Saturday
      vacStart: "10:30",
      friStart: "14:00",
      workStart: "22:00",
      prayerBuffer: 45,
      speed: 1.25,
      vacBudget: 210,
      workBudget: 95,
      scheduleMode: "parallel", // "parallel" mixes tracks (e.g. Rust/DP + CCNA); "sequential" runs in order
      alertMin: 10,
      prayers: [
        { name: "Fajr", time: "05:18" },
        { name: "Dhuhr", time: "12:00" },
        { name: "Asr", time: "14:50" },
        { name: "Maghrib", time: "17:10" },
        { name: "Isha", time: "18:32" }
      ]
    };
  }

  function isOffDay(iso, rules) {
    if (rules.vacEnd && iso <= rules.vacEnd) return true;
    var offDays = Array.isArray(rules.weeklyOffDays) ? rules.weeklyOffDays : [5, 6];
    return offDays.indexOf(isoWeekday(iso)) !== -1;
  }

  function trackDomain(track) {
    var t = (track || "").toLowerCase();
    // Keep Rust -> DP -> QNX sequential inside the "systems" lane, paired cleanly with "network" (CCNA)!
    if (t.indexOf("ccna") !== -1 || t.indexOf("net") !== -1) return "network";
    if (t.indexOf("rust") !== -1 || t.indexOf("dp") !== -1 || t.indexOf("pattern") !== -1 || t.indexOf("qnx") !== -1) return "systems";
    return t || "general";
  }

  function generateSchedule(rules, queue, oldSchedule) {
    var doneByTitle = {}, commentByTitle = {};
    if (Array.isArray(oldSchedule)) {
      oldSchedule.forEach(function (d) {
        (d.slots || []).forEach(function (s) {
          if (s.done) doneByTitle[s.title] = true;
          if (s.comment) commentByTitle[s.title] = s.comment;
        });
      });
    }
    var speed = Math.max(0.5, parseFloat(rules.speed) || 1.25);
    var blocks = prayerBlocks(rules);
    var mode = rules.scheduleMode || "parallel";
    var MIN_CHUNK = 25; // Avoid messy 4-minute orphan slivers

    var lanes = {};
    var laneOrder = [];
    queue.forEach(function (q) {
      var dom = mode === "parallel" ? trackDomain(q.track) : "all";
      if (!lanes[dom]) { lanes[dom] = []; laneOrder.push(dom); }
      lanes[dom].push({
        id: q.id, track: q.track || "General", domain: dom, title: q.title, note: q.note || "",
        mins: Math.max(10, Math.round(parseDuration(q.min1x) / speed)),
        part: 1, split: false
      });
    });

    function totalRemaining() {
      var n = 0;
      laneOrder.forEach(function (l) { n += lanes[l].length; });
      return n;
    }
    function nextLaneItem(dom) {
      if (lanes[dom] && lanes[dom].length > 0) return lanes[dom][0];
      for (var i = 0; i < laneOrder.length; i++) {
        if (lanes[laneOrder[i]].length > 0) return lanes[laneOrder[i]][0];
      }
      return null;
    }

    var days = [];
    var curDate = rules.startDate || "2026-12-25";
    var guard = 0;
    while (totalRemaining() > 0 && guard < 220) {
      guard++;
      var isVac = isOffDay(curDate, rules);
      var isFri = isoWeekday(curDate) === 5;
      var startMin = isVac ? toMin(isFri ? rules.friStart : rules.vacStart) : toMin(rules.workStart);
      var budget = Math.max(25, parseInt(isVac ? rules.vacBudget : rules.workBudget, 10) || 95);
      var endOfDay = Math.min(startMin + 420, 1440 + 180);
      var cursor = startMin, used = 0, slots = [], slotIdx = 0;

      // On parallel off-days: first half focuses on Systems/Coding (Rust->DP->QNX), second half on Networking (CCNA)
      // On workdays: clean single-lane focus (alternate lane day-by-day so nothing feels tangled)
      var primaryLane = laneOrder[0];
      var secondaryLane = laneOrder.length > 1 ? laneOrder[1] : laneOrder[0];
      var dayLane = (days.length % 2 === 0) ? primaryLane : secondaryLane;

      while (totalRemaining() > 0 && used < budget) {
        var win = findNextFreeWindow(cursor, blocks, endOfDay);
        if (!win) break;
        var winLen = win.end - win.start;
        if (winLen < MIN_CHUNK) { cursor = win.end; continue; }

        var chosenLane = dayLane;
        if (mode === "parallel" && isVac) {
          chosenLane = (used < budget * 0.58) ? primaryLane : secondaryLane;
        }
        var item = nextLaneItem(chosenLane);
        if (!item) break;
        var allowed = Math.min(winLen, budget - used);
        if (allowed < MIN_CHUNK) {
          if (used > 0) break;
          allowed = Math.min(winLen, item.mins);
        }

        // Don't leave a tiny <25m sliver behind — finish the item now if close
        var take = Math.min(item.mins, allowed);
        if (item.mins - take > 0 && item.mins - take < MIN_CHUNK) {
          if (item.mins <= winLen && item.mins <= (budget - used + 20)) {
            take = item.mins;
          }
        }
        if (take < MIN_CHUNK && item.mins >= MIN_CHUNK) {
          cursor = win.end;
          continue;
        }

        var isFull = take >= item.mins && !item.split;
        var label = isFull ? item.title : item.title + " (Pt " + item.part + ")";
        slots.push({
          id: curDate + "-" + (slotIdx++),
          start: fmtTime(win.start),
          end: fmtTime(win.start + take),
          dur: take,
          track: item.track,
          title: label,
          note: item.note,
          done: !!doneByTitle[label] || (isFull && !!doneByTitle[item.title]),
          comment: commentByTitle[label] || ""
        });
        cursor = win.start + take + 10;
        used += take;
        if (take >= item.mins) {
          lanes[item.domain].shift();
        } else {
          item.mins -= take;
          item.part += 1;
          item.split = true;
        }
      }
      if (slots.length > 0) {
        days.push({ id: "d" + (days.length + 1), date: curDate, isVac: isVac, isFri: isFri, slots: slots });
      }
      curDate = addDays(curDate, 1);
    }
    return days;
  }

  return {
    toMin: toMin,
    fmtTime: fmtTime,
    parseDuration: parseDuration,
    fmtDuration: fmtDuration,
    addDays: addDays,
    isoWeekday: isoWeekday,
    isOffDay: isOffDay,
    prayerBlocks: prayerBlocks,
    reflowDay: reflowDay,
    buildDefaultQueue: buildDefaultQueue,
    defaultRules: defaultRules,
    generateSchedule: generateSchedule
  };
})();
