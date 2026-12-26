/* Turns folders, files, CSV and pasted lists into tasks. Files are only measured, never uploaded or stored.
 * To support a new kind of material, add an entry to KINDS. */
window.PlannerImporter = (function () {
  var E = window.PlannerEngine, S = window.PlannerStore;

  /* media: length is read by the browser. pages: length = pages × reading speed. */
  var KINDS = {
    task: { label: "Task", ext: [] },
    video: { label: "Video", ext: ["mp4", "m4v", "webm", "mov", "mkv", "avi", "ogv", "ts", "wmv"], media: "video" },
    audio: { label: "Audio", ext: ["mp3", "m4a", "m4b", "aac", "wav", "ogg", "opus", "flac"], media: "audio" },
    book: { label: "Book", ext: ["pdf", "epub", "mobi", "azw3", "djvu"], pages: true },
    document: { label: "Document", ext: ["doc", "docx", "ppt", "pptx", "odt", "odp", "md", "txt", "html", "ipynb"] },
    link: { label: "Link", ext: [] }
  };

  function extension(name) { var m = /\.([^.]+)$/.exec(name); return m ? m[1].toLowerCase() : ""; }
  function kindOf(name) {
    var ext = extension(name);
    return Object.keys(KINDS).find(function (k) { return KINDS[k].ext.indexOf(ext) !== -1; }) || null;
  }
  function natural(a, b) { return a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }); }

  // --- Measuring files (browser only) ---
  function mediaMinutes(file, tag) {
    return new Promise(function (resolve) {
      var m = document.createElement(tag), url = URL.createObjectURL(file), timer;
      function done(v) {
        clearTimeout(timer);
        m.onloadedmetadata = m.onerror = null;
        m.removeAttribute("src");
        URL.revokeObjectURL(url);
        resolve(v);
      }
      timer = setTimeout(function () { done(0); }, 8000);
      m.preload = "metadata";
      m.onloadedmetadata = function () { done(isFinite(m.duration) ? m.duration / 60 : 0); };
      m.onerror = function () { done(0); };
      m.src = url;
    });
  }
  /** Works for PDFs with a readable page tree; compressed ones return 0 and are flagged in the preview. */
  function pdfPages(file) {
    if (file.size > 80e6) return Promise.resolve(0);
    return file.arrayBuffer().then(function (buf) { return countPdfPages(new TextDecoder("latin1").decode(buf)); }, function () { return 0; });
  }
  function countPdfPages(text) {
    var best = 0, re = /\/Type\s*\/Pages\b[^]{0,400}?\/Count\s+(\d+)|\/Count\s+(\d+)[^]{0,400}?\/Type\s*\/Pages\b/g, m;
    while ((m = re.exec(text))) best = Math.max(best, +(m[1] || m[2]));
    return best || (text.match(/\/Type\s*\/Page\b/g) || []).length;
  }

  /** entries: [{ file, path }] → [{ path, kind, mins }], mins = 0 when unknown. */
  function measure(entries, rules, progress) {
    var list = entries.map(function (e) { return { file: e.file, path: e.path, kind: kindOf(e.path), mins: 0 }; })
      .filter(function (e) { return e.kind && !/(^|\/)[.~]/.test(e.path); })
      .sort(function (a, b) { return natural(a.path, b.path); });
    var next = 0, done = 0;
    function worker() {
      if (next >= list.length) return Promise.resolve();
      var e = list[next++], k = KINDS[e.kind], job = Promise.resolve(0);
      if (k.media) job = mediaMinutes(e.file, k.media);
      else if (k.pages && extension(e.path) === "pdf") job = pdfPages(e.file).then(function (n) { return n * rules.minPerPage; });
      return job.then(function (v) { e.mins = v; delete e.file; progress(++done, list.length); return worker(); });
    }
    return Promise.all([worker(), worker(), worker(), worker()]).then(function () { return list; });
  }

  /** Files and folders dropped on the page. */
  function fromDrop(dt) {
    var out = [];
    function walk(entry) {
      if (!entry) return Promise.resolve();
      if (entry.isFile) {
        return new Promise(function (res) {
          entry.file(function (f) { out.push({ file: f, path: entry.fullPath.replace(/^\//, "") }); res(); }, res);
        });
      }
      var reader = entry.createReader();
      function batch() { // readEntries returns at most 100 at a time
        return new Promise(function (res) { reader.readEntries(res, function () { res([]); }); }).then(function (es) {
          return es.length ? Promise.all(es.map(walk)).then(batch) : null;
        });
      }
      return batch();
    }
    var roots = Array.from(dt.items).map(function (i) { return i.webkitGetAsEntry && i.webkitGetAsEntry(); });
    return Promise.all(roots.map(walk)).then(function () { return out; });
  }

  // --- Building tasks (pure) ---
  function cleanName(name) { return name.replace(/\.[^.]+$/, "").replace(/_+/g, " ").replace(/\s+/g, " ").trim() || name; }

  /** Category = top folder. grouping "folder" makes one task per innermost folder. */
  function filesToTasks(files, grouping, rules) {
    var groups = {}, order = [];
    files.forEach(function (f) {
      var parts = f.path.split("/"), name = parts.pop(), track = parts.shift() || "Imported";
      var title = parts.concat(cleanName(name)).join(" / ");
      var key = f.path;
      if (grouping === "folder") { title = parts.join(" / ") || track; key = track + "/" + title; }
      if (!groups["$" + key]) {
        order.push(groups["$" + key] = S.newTask({ track: track, title: title, kind: f.kind, min1x: 0, note: grouping === "folder" ? "" : name }));
        groups["$" + key].count = groups["$" + key].min1x = 0; // summed up below
        groups["$" + key].guessed = false;
      }
      var g = groups["$" + key];
      g.count++;
      g.min1x += f.mins || rules.defaultMin;
      if (!f.mins) g.guessed = true;
      if (g.kind !== f.kind) g.kind = "task";
    });
    order.forEach(function (t) {
      t.min1x = E.parseDuration(t.min1x);
      if (grouping === "folder") t.note = t.count + (t.count === 1 ? " file" : " files");
      delete t.count;
    });
    return order;
  }

  function parseCsv(text) {
    var sep = /^[^\n]*\t/.test(text) ? "\t" : /^[^\n,]*;/.test(text) ? ";" : ",";
    var rows = [[]], cell = "", quoted = false;
    for (var i = 0; i < text.length; i++) {
      var ch = text[i];
      if (quoted) {
        if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
        else if (ch === '"') quoted = false;
        else cell += ch;
      } else if (ch === '"' && !cell) quoted = true;
      else if (ch === sep) { rows[rows.length - 1].push(cell); cell = ""; }
      else if (ch === "\n") { rows[rows.length - 1].push(cell); cell = ""; rows.push([]); }
      else if (ch !== "\r") cell += ch;
    }
    rows[rows.length - 1].push(cell);
    return rows.filter(function (r) { return r.some(function (c) { return c.trim(); }); });
  }

  var COLUMNS = {
    title: /^(title|task|name)$/, track: /^(category|track|project|course)$/, min1x: /^(length|duration|estimate|time)$/,
    pages: /^pages$/, note: /^(note|notes|description)$/, due: /^(due|deadline|due date)$/, from: /^(from|not before|start)$/,
    link: /^(link|url)$/, priority: /^priority$/, kind: /^(kind|type)$/
  };

  /**
   * A CSV with a "title" column, or one task per line in quick-add syntax.
   * In plain lists "# Heading" or "Heading:" sets the category, and 12:34 means minutes:seconds.
   */
  function textToTasks(text, rules, today, defaultTrack) {
    text = text.replace(/^\uFEFF/, "").trim();
    if (!text) return [];
    var rows = parseCsv(text);
    var head = rows[0].map(function (c) {
      return Object.keys(COLUMNS).find(function (k) { return COLUMNS[k].test(c.trim().toLowerCase()); });
    });
    if (rows[0].length > 1 && head.indexOf("title") !== -1) {
      return rows.slice(1).map(function (r) {
        var o = {};
        head.forEach(function (k, i) { if (k && r[i] && r[i].trim()) o[k] = r[i].trim(); });
        if (!o.title) return null;
        var pages = parseInt(o.pages, 10) || 0;
        var mins = pages ? pages * rules.minPerPage : E.parseDuration(o.min1x, 0);
        return S.newTask({
          title: o.title, track: o.track || defaultTrack || "Imported", note: o.note, link: o.link, min1x: mins || rules.defaultMin, guessed: !mins,
          due: S.parseDate(o.due, today), from: S.parseDate(o.from, today), priority: (o.priority || "").toLowerCase(),
          kind: KINDS[(o.kind || "").toLowerCase()] ? o.kind.toLowerCase() : pages ? "book" : "task"
        });
      }).filter(Boolean);
    }
    var track = defaultTrack || "Imported", out = [];
    text.split(/\r?\n/).forEach(function (line) {
      line = line.replace(/^\s*(?:[-*•]\s+)?(?:\[[ xX]?\]\s*)?/, "").trim();
      if (!line) return;
      var heading = /^#+\s+(.+)$/.exec(line) || /^([^:]+):$/.exec(line);
      if (heading) { track = heading[1].trim(); return; }
      var t = S.parseQuickAdd(line, { rules: rules, today: today, track: track, clock: true });
      if (t) out.push(t);
    });
    return out;
  }

  return {
    KINDS: KINDS, kindOf: kindOf, measure: measure, fromDrop: fromDrop, countPdfPages: countPdfPages,
    filesToTasks: filesToTasks, textToTasks: textToTasks
  };
})();
