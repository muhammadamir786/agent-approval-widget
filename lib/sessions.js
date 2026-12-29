// Follows Kiro's own chat records in ~/.kiro/sessions (read only, stays on this PC).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { activity, isShell, isWrite, base, oneLine } = require('./describe');

const RECENT_MS = 24 * 60 * 60 * 1000;
const TAILS = [512 * 1024, 8 * 1024 * 1024];

function readTail(file, size, want) {
  const start = Math.max(0, size - want);
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(size - start);
    const n = fs.readSync(fd, buf, 0, buf.length, start);
    const lines = buf.subarray(0, n).toString('utf8').split('\n');
    if (start > 0) lines.shift(); // first line is cut off
    const events = [];
    for (const l of lines) if (l) try { events.push(JSON.parse(l)); } catch { /* still being written */ }
    return { events, whole: start === 0 };
  } finally { fs.closeSync(fd); }
}

// Works out the state of the latest turn from the events. Always from scratch,
// because Kiro sometimes rewrites earlier lines.
function summarize(events) {
  const time = (e) => Date.parse(e.timestamp) || 0;
  let first = events.findLastIndex((e) => e.payload?.type === 'turn_start');
  const known = first >= 0;
  if (!known) first = 0;
  const turn = { since: 0, last: 0, ended: 0, reason: '', activity: { icon: 'dots', text: 'Thinking' }, asking: null, files: 0, answered: 0 };
  const tools = new Map(), asks = new Map(), files = new Set();
  for (const e of events.slice(first)) {
    const p = e.payload || {}, at = time(e), id = p.toolCallId;
    if (!turn.since) turn.since = at;
    turn.last = Math.max(turn.last, at);
    switch (p.type) {
      case 'tool_call': if (!tools.has(id)) tools.set(id, { name: p.toolName, args: p.args || {} }); break;
      case 'tool_result': {
        const t = tools.get(id);
        const file = t?.args.path ?? t?.args.targetFile;
        if (t && isWrite(t.name) && file && p.success !== false && p.status !== 'denied') files.add(String(file).toLowerCase());
        tools.delete(id); asks.delete(id);
        break;
      }
      case 'pending_interaction': asks.set(id, p.interactionType); break;
      case 'interaction_resolved': asks.delete(id); if (p.outcome === 'selected') turn.answered += 1; break;
      case 'sub_agent_start': tools.set(p.subSessionId, { helper: true }); break;
      case 'sub_agent_complete': tools.delete(p.subSessionId); break;
      case 'turn_end': turn.ended = at; turn.reason = p.stopReason || ''; break;
      default:
    }
  }
  const open = [...tools.values()].pop();
  if (open) turn.activity = open.helper ? { icon: 'dots', text: 'Working with a helper agent' } : activity(open.name, open.args);
  turn.busy = tools.size > 0;
  if (asks.size) {
    const [id, kind] = [...asks][0];
    const t = tools.get(id);
    turn.asking = { approval: kind === 'tool_approval', about: !t || t.helper ? '' : isShell(t.name) ? oneLine(t.args.command || '', 60) : activity(t.name, t.args).text };
  }
  turn.files = files.size;
  if (!known && !events.length) return null;
  return { turn, known };
}

function sessionWatcher(root = path.join(os.homedir(), '.kiro', 'sessions')) {
  const cache = new Map(); // folder -> what we last read
  let folders = [], scanned = 0;

  function scan(now) {
    const found = [];
    let spaces = [];
    try { spaces = fs.readdirSync(root); } catch { return []; }
    for (const w of spaces) {
      let names = [];
      try { names = fs.readdirSync(path.join(root, w)); } catch { continue; }
      for (const s of names) {
        if (!s.startsWith('sess_')) continue;
        const dir = path.join(root, w, s);
        try { if (now - fs.statSync(path.join(dir, 'session.json')).mtimeMs < RECENT_MS) { found.push(dir); continue; } } catch { continue; }
        try { if (now - fs.statSync(path.join(dir, 'messages.jsonl')).mtimeMs < RECENT_MS) found.push(dir); } catch { /* no messages */ }
      }
    }
    return found;
  }

  return function check(now = Date.now()) {
    if (!scanned || now - scanned >= 5000) { folders = scan(now); scanned = now; }
    const out = [];
    for (const dir of folders) {
      const c = cache.get(dir) || { info: '', data: '', project: '', cwd: '', title: '', turn: null };
      try {
        const st = fs.statSync(path.join(dir, 'session.json'));
        if (c.info !== `${st.mtimeMs}/${st.size}`) {
          const j = JSON.parse(fs.readFileSync(path.join(dir, 'session.json'), 'utf8'));
          c.cwd = String(j.workspacePaths?.[0] || '');
          c.project = base(c.cwd);
          c.title = j.title && j.title !== 'New Session' ? oneLine(j.title, 48) : '';
          c.created = Date.parse(j.createdAt) || 0;
          c.info = `${st.mtimeMs}/${st.size}`;
        }
      } catch { /* being written */ }
      try {
        const file = path.join(dir, 'messages.jsonl');
        const st = fs.statSync(file);
        if (c.data !== `${st.mtimeMs}/${st.size}`) {
          for (const want of TAILS) {
            const { events, whole } = readTail(file, st.size, want);
            const r = summarize(events);
            c.turn = r?.turn || null;
            if (r?.known || whole) break;
          }
          c.data = `${st.mtimeMs}/${st.size}`;
        }
      } catch { /* no messages yet */ }
      cache.set(dir, c);
      out.push({ id: path.basename(dir), project: c.project, cwd: c.cwd, title: c.title, created: c.created || 0, turn: c.turn });
    }
    return out;
  };
}

module.exports = { sessionWatcher, summarize };
