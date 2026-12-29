// Reads the log of each open Kiro window to learn two things Kiro does not record
// elsewhere: which chat was opened last, and whether hooks are off because the
// folder is not trusted.
const fs = require('fs');
const os = require('os');
const path = require('path');

// Same places VS Code based editors use.
function defaultRoot() {
  const home = os.homedir();
  const data = process.platform === 'win32' ? process.env.APPDATA || path.join(home, 'AppData', 'Roaming')
    : process.platform === 'darwin' ? path.join(home, 'Library', 'Application Support') : process.env.XDG_CONFIG_HOME || path.join(home, '.config');
  return path.join(data, 'Kiro', 'logs');
}

const LIVE_MS = 3 * 60 * 1000; // Kiro writes to an open window's log about once a minute

function parse(text, st) {
  for (const line of text.split('\n')) {
    if (line.includes('hooks.v2.executionDisabledUntrustedWorkspace')) st.off = true;
    else if (line.includes('[TrustMigration] starting (isTrusted=true)')) st.off = false;
    else {
      const m = line.match(/^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d\.\d+) .*session\.(?:load|new)\.timing \{"sessionId":"(sess_[\w-]+)"/);
      if (m) { st.session = m[3]; st.opened.set(m[3], Date.parse(`${m[1]}T${m[2]}`) || 0); }
    }
  }
}

function kiroLog(root = defaultRoot()) {
  const files = new Map();
  return function check(now = Date.now()) {
    // open: null means we cannot tell, because there is no log folder.
    const out = { open: null, opened: new Map(), untrusted: [] };
    // The newest folder may be empty: running "kiro" in a terminal makes one too.
    const windows = [];
    try {
      for (const run of fs.readdirSync(root).filter((d) => /^\d{8}T\d{6}$/.test(d)).sort().slice(-10)) {
        for (const w of fs.readdirSync(path.join(root, run))) if (/^window\d+$/.test(w)) windows.push(path.join(root, run, w));
      }
    } catch { return out; }
    out.open = false;
    for (const w of windows) {
      const file = path.join(w, 'exthost', 'kiro.kiroAgent', 'Kiro Logs.log');
      try {
        const { size, mtimeMs } = fs.statSync(file);
        if (now - mtimeMs >= LIVE_MS) continue; // window closed
        let st = files.get(file);
        if (!st || size < st.offset) { st = { offset: 0, rest: '', off: false, session: '', opened: new Map() }; files.set(file, st); }
        if (size > st.offset) {
          const fd = fs.openSync(file, 'r');
          const buf = Buffer.alloc(size - st.offset);
          const n = fs.readSync(fd, buf, 0, buf.length, st.offset);
          fs.closeSync(fd);
          st.offset += n;
          const text = st.rest + buf.subarray(0, n).toString('utf8');
          const cut = text.lastIndexOf('\n') + 1;
          st.rest = text.slice(cut);
          parse(text.slice(0, cut), st);
        }
        out.open = true;
        for (const [id, at] of st.opened) out.opened.set(id, Math.max(at, out.opened.get(id) || 0));
        if (st.off) out.untrusted.push(st.session);
      } catch { /* window has no log yet */ }
    }
    return out;
  };
}

module.exports = { kiroLog };
