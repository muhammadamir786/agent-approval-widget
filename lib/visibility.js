// Decides when the widget appears and hides by itself.
//
// It shows when a chat starts working, or when something new needs you, and
// hides once Kiro is idle. What you do yourself wins: hidden stays hidden until
// the next message or request, and opened stays open until the next turn ends.
const HIDE_MS = 1500; // skips the short gaps between one state and the next
const START_MS = 10 * 1000; // visible at start, so you can see that it is running

class Visibility {
  constructor({ now = Date.now } = {}) {
    this.now = now;
    this.keepUntil = now() + START_MS;
    this.opened = false;
    this.quietSince = 0;
    this.seen = new Set();
  }

  // You opened it. While a chat is working it still hides after that turn.
  open(view) { this.opened = !view.working.length; this.keepUntil = 0; }
  close() { this.opened = false; this.keepUntil = 0; }

  // Returns 'show', 'hide' or null for no change. Safe to call at any time.
  next(view) {
    const now = this.now();
    const reasons = [
      ...view.working.map((id) => `turn ${id}`),
      ...view.approvals.map((a) => `approval ${a.id}`),
      ...view.notices.map((n) => `notice ${n.kind} ${n.id || ''} ${n.text}`),
      ...(view.phone?.pairing ? [`pairing ${view.phone.pairing.state}`] : []),
    ];
    const fresh = reasons.some((r) => !this.seen.has(r));
    this.seen = new Set(reasons);
    if (view.working.length) this.opened = false;

    if (reasons.length || view.main.kind !== 'idle') {
      this.quietSince = 0;
      return fresh ? 'show' : null;
    }
    if (!this.quietSince) this.quietSince = now;
    if (this.opened || now < this.keepUntil || now - this.quietSince < HIDE_MS) return null;
    return 'hide';
  }
}

module.exports = { Visibility, HIDE_MS, START_MS };
