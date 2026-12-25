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
      { id: "r1", track: "Rust", title: "Rust R1 — Crash Course", min1x: 134, note: "Install rustup" },
      { id: "r2", track: "Rust", title: "Rust R2 — Basics", min1x: 118, note: "02Basics/01_introduction.pptx" },
      { id: "r3", track: "Rust", title: "Rust R3 — Ownership & Structs", min1x: 105, note: "02 Common Programming Concepts.pdf" },
      { id: "r4", track: "Rust", title: "Rust R4 — Packages & Collections", min1x: 99, note: "03 Packages,Collections.pdf" },
      { id: "dp1", track: "DP", title: "DP1 — SOLID, UML, PlantUML", min1x: 168, note: "01SOLID_UML_PlantUML/01_introduction.pptx" },
      { id: "dp2", track: "DP", title: "DP2 — Creational Patterns", min1x: 169, note: "creational.mp4" },
      { id: "dp3", track: "DP", title: "DP3 — Structural Patterns", min1x: 105, note: "02_Structural.pdf" },
      { id: "dp4", track: "DP", title: "DP4 — Behavioural Patterns Pt 1", min1x: 126, note: "Part 1" },
      { id: "dp5", track: "DP", title: "DP5 — Behavioural Patterns Pt 2", min1x: 143, note: "03_Behavioral.pptx" }
    ];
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
    var allItems = queue.map(function (q) {
      return {
        id: q.id, track: q.track || "General", title: q.title, note: q.note || "",
        mins: Math.max(10, Math.round((parseFloat(q.min1x) || 30) / speed)),
        part: 1, split: false
      };
    });

    // Helper: pick next item based on mode (parallel mixes coding tracks + networking track!)
    var trackOrder = [];
    allItems.forEach(function (it) {
      if (trackOrder.indexOf(it.track) === -1) trackOrder.push(it.track);
    });

    function hasRemaining() { return allItems.length > 0; }
    function pickItem(preferOtherThan) {
      if (!allItems.length) return null;
      if (mode !== "parallel" || !preferOtherThan) return allItems[0];
      // Prefer a different track from the one we just scheduled (e.g. mix Rust/DP + CCNA)
      for (var i = 0; i < allItems.length; i++) {
        if (allItems[i].track !== preferOtherThan) return allItems[i];
      }
      return allItems[0];
    }
    function removeItem(item) {
      var idx = allItems.indexOf(item);
      if (idx !== -1) allItems.splice(idx, 1);
    }

    var days = [];
    var curDate = rules.startDate || "2026-12-25";
    var guard = 0;
    while (hasRemaining() && guard < 220) {
      guard++;
      var isVac = isOffDay(curDate, rules);
      var isFri = isoWeekday(curDate) === 5;
      var startMin = isVac ? toMin(isFri ? rules.friStart : rules.vacStart) : toMin(rules.workStart);
      var budget = Math.max(20, parseInt(isVac ? rules.vacBudget : rules.workBudget, 10) || 95);
      var endOfDay = Math.min(startMin + 420, 1440 + 180);
      var cursor = startMin, used = 0, slots = [], slotIdx = 0;
      var lastTrack = null;

      while (hasRemaining() && used < budget) {
        var win = findNextFreeWindow(cursor, blocks, endOfDay);
        if (!win) break;
        var winLen = win.end - win.start;
        if (winLen < 15) { cursor = win.end; continue; }

        // On parallel off-days, alternate tracks (e.g. Rust/DP first, then CCNA)
        var item = (mode === "parallel" && isVac && slots.length > 0) ? pickItem(lastTrack) : pickItem(null);
        if (!item) break;
        var allowed = Math.min(winLen, budget - used);
        if (item.mins <= allowed || (used === 0 && winLen >= 20 && allowed >= 20) || (mode === "parallel" && winLen >= 30 && allowed >= 30)) {
          var take = Math.min(item.mins, allowed);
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
          lastTrack = item.track;
          cursor = win.start + take + 10;
          used += take;
          if (take >= item.mins) removeItem(item);
          else { item.mins -= take; item.part += 1; item.split = true; }
        } else {
          cursor = win.end;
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
