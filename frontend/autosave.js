/* Keeps one readable JSON file per plan in a folder the user picks (Edge and Chrome on a computer).
 * The files are a one-way copy: the app never reads them back by itself, and never touches files it did not write. */
window.PlannerAutosave = (function () {
  var DB = "time-planner-files", STORE = "handles", KEY = "folder";

  /** A file name for a plan, avoiding names in `taken` (compared without case, as Windows does). */
  function fileName(name, taken) {
    var base = name.replace(/[<>:"\/\\|?*\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().replace(/[. ]+$/, "").slice(0, 80).trim() || "Plan";
    if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(base)) base += " plan";
    var used = taken.map(function (t) { return t.toLowerCase(); }), out = base + ".json", n = 2;
    while (used.indexOf(out.toLowerCase()) !== -1) out = base + " (" + n++ + ").json";
    return out;
  }

  function idb(mode, fn) {
    return new Promise(function (resolve, reject) {
      var open = indexedDB.open(DB, 1);
      open.onupgradeneeded = function () { open.result.createObjectStore(STORE); };
      open.onerror = function () { reject(open.error); };
      open.onsuccess = function () {
        var tx = open.result.transaction(STORE, mode), req = fn(tx.objectStore(STORE));
        tx.oncomplete = function () { open.result.close(); resolve(req.result); };
        tx.onerror = function () { open.result.close(); reject(tx.error); };
      };
    });
  }

  /** onStatus({ state: "off" | "on" | "paused" | "error", folder, message, savedAt }) */
  function create(onStatus) {
    var folder = null, active = false, written = {}, waiting = {}, timer = null, queue = Promise.resolve();

    function report(state, extra) { onStatus(Object.assign({ state: state, folder: folder ? folder.name : "" }, extra)); }

    /** Finds the plan's file: the one holding the same planId, else a free name. */
    function writeOne(plan) {
      var text = JSON.stringify(plan, null, 1), last = written[plan.planId];
      if (last && last.text === text) return Promise.resolve();
      return owners().then(function (own) {
        var mine = Object.keys(own).filter(function (f) { return own[f] === plan.planId; });
        var others = Object.keys(own).filter(function (f) { return own[f] !== plan.planId; });
        var name = fileName(plan.rules.name, others);
        return folder.getFileHandle(name, { create: true }).then(function (h) { return h.createWritable(); }).then(function (w) {
          return w.write(text).then(function () { return w.close(); }); // replaces the file only when complete
        }).then(function () {
          written[plan.planId] = { text: text };
          // After a rename, drop the copy under the old name; it holds the same plan.
          return Promise.all(mine.filter(function (f) { return f.toLowerCase() !== name.toLowerCase(); }).map(function (f) { return folder.removeEntry(f); }));
        });
      });
    }
    /** { "file name.json": planId or "" for files that are not ours } */
    function owners() {
      var out = {}, it = folder.values();
      function next() {
        return it.next().then(function (r) {
          if (r.done) return out;
          var h = r.value;
          if (h.kind !== "file" || !/\.json$/i.test(h.name)) return next();
          return h.getFile().then(function (f) { return f.text(); }).then(function (t) {
            var id = "";
            try { var p = JSON.parse(t); if (p && p.rules && Array.isArray(p.schedule)) id = p.planId || ""; } catch (e) {}
            out[h.name] = id;
            return next();
          });
        });
      }
      return next();
    }

    function flush() {
      clearTimeout(timer);
      timer = null;
      var batch = waiting;
      waiting = {};
      var ids = Object.keys(batch);
      if (!active || !ids.length) return queue;
      queue = ids.reduce(function (p, id) { return p.then(function () { return writeOne(batch[id]); }); }, queue)
        .then(function () { if (active) report("on", { savedAt: new Date() }); })
        .catch(function (err) {
          if (err && err.name === "NotAllowedError") { active = false; report("paused"); return; }
          report("error", { message: err && err.message || String(err) });
        });
      return queue;
    }

    function start(plans) {
      active = true;
      written = {};
      report("on");
      plans().forEach(save);
      return flush();
    }
    function save(plan) {
      if (!active) return;
      waiting[plan.planId] = JSON.parse(JSON.stringify(plan));
      if (!timer) timer = setTimeout(flush, 1500);
    }

    return {
      supported: "showDirectoryPicker" in window && "indexedDB" in window,
      save: save,
      flush: flush,
      /** plans: function returning every plan, so that all files are written at once. Needs a click. */
      choose: function (plans) {
        return window.showDirectoryPicker({ id: "planner", mode: "readwrite" }).then(function (h) {
          folder = h;
          return idb("readwrite", function (s) { return s.put(h, KEY); }).then(function () { return start(plans); });
        });
      },
      /** On page load: carries on by itself if the browser still allows it, otherwise reports "paused". */
      restore: function (plans) {
        return idb("readonly", function (s) { return s.get(KEY); }).then(function (h) {
          if (!h) return report("off");
          folder = h;
          return h.queryPermission({ mode: "readwrite" }).then(function (p) { return p === "granted" ? start(plans) : report("paused"); });
        });
      },
      /** Needs a click. */
      resume: function (plans) {
        return folder.requestPermission({ mode: "readwrite" }).then(function (p) { return p === "granted" ? start(plans) : report("paused"); });
      },
      stop: function () {
        active = false;
        folder = null;
        waiting = {};
        report("off");
        return idb("readwrite", function (s) { return s.delete(KEY); });
      }
    };
  }

  return { create: create, fileName: fileName };
})();
