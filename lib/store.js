// Combines Kiro's sessions with waiting approvals, and says what to show.
const { EventEmitter } = require('events');
const crypto = require('crypto');
const { approval, needsKiro, base } = require('./describe');

const MIN = 60 * 1000;
const APPROVAL_MS = 59 * MIN; // shorter than the hook's one hour limit
const DONE_MS = 10 * 1000;

class Store extends EventEmitter {
  constructor({ now = Date.now } = {}) {
    super();
    this.now = now;
    this.sessions = [];
    this.approvals = new Map();
    this.history = []; // newest first, kept in memory only: commands can hold secrets
    this.answered = new Map(); // session -> times answered here, newest last
    this.log = { open: null, opened: new Map(), untrusted: [] };
    this.dismissed = new Set();
    this.problem = '';
  }

  changed() { this.emit('change'); }
  setSessions(list) { this.sessions = list; }
  setLog(log) { this.log = log; }
  setProblem(text) { this.problem = text; this.changed(); }
  dismiss(id) { this.dismissed.add(id); this.changed(); }

  // Calls settle(status) once: allow, deny, kiro (Kiro must ask), expired or cancelled.
  request(p, settle) {
    if (needsKiro(p)) { settle('kiro'); return null; }
    const a = { id: crypto.randomUUID(), sessionId: String(p.session_id || ''), cwd: String(p.cwd || ''), at: this.now(), settle, ...approval(p) };
    this.approvals.set(a.id, a);
    this.changed();
    return a.id;
  }

  finish(id, status, by = '') {
    const a = this.approvals.get(id);
    if (!a) return false;
    this.approvals.delete(id);
    if (status === 'allow' || status === 'deny') this.history = [{ what: a.subject.split('\n')[0].slice(0, 80), project: this.sessions.find((s) => s.id === a.sessionId)?.project || base(a.cwd), decision: status, by, at: this.now() }, ...this.history].slice(0, 20);
    if (status === 'allow' || status === 'deny') this.answered.set(a.sessionId, [...(this.answered.get(a.sessionId) || []), this.now()].slice(-200));
    a.settle(status);
    this.changed();
    return true;
  }

  decide(id, decision, by = 'computer') {
    return (decision === 'allow' || decision === 'deny') && this.finish(id, decision, by);
  }

  tick() {
    for (const a of [...this.approvals.values()]) if (this.now() - a.at >= APPROVAL_MS) this.finish(a.id, 'expired');
  }

  // working, done or idle
  state(s) {
    const t = s.turn, now = this.now();
    if (!t) return 'idle';
    if (t.ended) return now - t.ended < DONE_MS && t.reason !== 'cancelled' ? 'done' : 'idle';
    if ([...this.approvals.values()].some((a) => a.sessionId === s.id)) return 'working';
    // A turn with no end was cut short if Kiro is closed or has long been silent.
    if (this.log.open === false) return 'idle';
    return now - t.last < (t.asking ? 12 * 60 : t.busy ? 60 : 20) * MIN ? 'working' : 'idle';
  }

  view() {
    const label = (s) => [s.project, s.title].filter(Boolean).join(', ');
    // The active chat is the one you last opened or sent a message in.
    const touched = (s) => Math.max(this.log.opened.get(s.id) || 0, s.turn?.since || 0, s.created || 0);
    const all = [...this.sessions].sort((a, b) => touched(b) - touched(a)).map((s) => ({ ...s, state: this.state(s) }));
    const byId = new Map(all.map((s) => [s.id, s]));

    const approvals = [...this.approvals.values()].sort((a, b) => a.at - b.at).map((a) => {
      const s = byId.get(a.sessionId) || { project: base(a.cwd), title: '' };
      return {
        id: a.id, icon: a.icon, heading: a.heading, description: a.description, subject: a.subject,
        details: a.details, openDetails: a.openDetails, project: s.project, label: label(s), expiresAt: a.at + APPROVAL_MS,
      };
    });

    const notices = [];
    if (this.problem) notices.push({ kind: 'problem', title: 'Something needs fixing', text: this.problem });
    for (const s of all) {
      if (s.state !== 'working' || !s.turn.asking) continue;
      const { approval: ok, about } = s.turn.asking;
      notices.push({ kind: 'kiro', title: ok ? 'Answer this one in Kiro' : 'Kiro has a question for you', text: [label(s), about].filter(Boolean).join(': ') });
    }
    for (const id of this.log.untrusted) {
      if (this.dismissed.has(id)) continue;
      const s = byId.get(id);
      notices.push({ kind: 'untrusted', id, title: s ? `Approvals are off for ${s.project}` : 'Approvals are off in one Kiro window', text: 'Trust this folder in Kiro to turn them on' });
    }

    const busy = all.filter((s) => s.state === 'working');
    const done = all.filter((s) => s.state === 'done').sort((a, b) => b.turn.ended - a.turn.ended)[0];
    let main = { kind: 'idle', label: all[0] ? label(all[0]) : '', last: all[0]?.turn?.last || 0 };
    if (busy.length) {
      const s = busy[0];
      main = { kind: 'working', ...s.turn.activity, label: label(s), since: s.turn.since, more: busy.length - 1 };
      if (s.turn.asking) main.text = 'Waiting for you in Kiro';
    } else if (done) {
      const n = (c, w) => `${c} ${w}${c === 1 ? '' : 's'}`;
      const t = done.turn;
      const answers = t.answered + (this.answered.get(done.id) || []).filter((at) => at >= t.since).length;
      const parts = [done.project, t.files && `${n(t.files, 'file')} changed`, answers && n(answers, 'approval')];
      main = { kind: 'done', failed: t.reason === 'error', label: parts.filter(Boolean).join(', '), since: t.since, until: t.ended };
    }
    // One id for each turn in progress, so a new message can be told apart.
    const working = busy.map((s) => `${s.id} ${s.turn?.since || 0}`);
    return { approvals, notices, main, working };
  }
}

module.exports = { Store, APPROVAL_MS, DONE_MS };
