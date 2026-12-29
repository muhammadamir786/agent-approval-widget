const test = require('node:test');
const assert = require('node:assert');
const { Visibility, HIDE_MS, START_MS } = require('../lib/visibility');

const view = (v = {}) => ({ approvals: [], notices: [], working: [], main: { kind: v.working?.length ? 'working' : 'idle' }, ...v });
const idle = view(), chat = (id) => view({ working: [id] }), done = view({ main: { kind: 'done' } });

// A window that follows the decisions, checked once a second like the real one.
function widget() {
  let t = 0, visible = true;
  const v = new Visibility({ now: () => t });
  const see = (x, seconds = 1) => { for (let i = 0; i < seconds; i++) { t += 1000; const c = v.next(x); if (c) visible = c === 'show'; } return visible; };
  return {
    see,
    open: (x) => { v.open(x); visible = true; },
    close: () => { v.close(); visible = false; },
    idleStart: () => see(idle, 20),
  };
}

test('shows at start for a moment, then hides while idle', () => {
  const w = widget();
  assert.equal(w.see(idle, START_MS / 1000 - 1), true);
  assert.equal(w.see(idle, 3), false);
  assert.equal(w.see(idle, 100), false);
});

test('a message in any chat shows it, and it hides after the turn', () => {
  const w = widget(); w.idleStart();
  assert.equal(w.see(chat('a 1')), true);
  assert.equal(w.see(chat('a 1'), 600), true);
  assert.equal(w.see(done, 10), true);
  assert.equal(w.see(idle), true); // a short gap does not make it blink
  assert.equal(w.see(idle, HIDE_MS / 1000 + 1), false);
  assert.equal(w.see(chat('a 2')), true); // next message, same chat
});

test('hidden by you, it stays hidden until the next message or request', () => {
  const w = widget(); w.idleStart();
  w.see(chat('a 1')); w.close();
  assert.equal(w.see(chat('a 1'), 60), false);
  assert.equal(w.see(done, 5), false);
  assert.equal(w.see(chat('a 2')), true);
  w.close();
  assert.equal(w.see(view({ working: ['a 2'], approvals: [{ id: 'x' }] })), true);
  w.close();
  assert.equal(w.see(view({ working: ['a 2'], approvals: [{ id: 'x' }] }), 5), false);
  assert.equal(w.see(view({ working: ['a 2', 'b 1'] })), true); // a second chat
});

test('opened by you while idle, it stays until the next turn ends', () => {
  const w = widget(); w.idleStart();
  w.open(idle);
  assert.equal(w.see(idle, 3600), true);
  w.see(chat('a 1'), 5);
  assert.equal(w.see(idle, 4), false);
  w.see(chat('a 2')); w.close(); w.open(chat('a 2'));
  assert.equal(w.see(idle, 4), false); // opened during a turn
  w.see(done); w.open(done);
  assert.equal(w.see(idle, 60), true); // opened after a turn
  w.close();
  assert.equal(w.see(idle, 60), false);
});

test('approvals, warnings and pairing show it even when no chat is known', () => {
  for (const x of [{ approvals: [{ id: 'x' }] }, { notices: [{ kind: 'untrusted', id: 's', text: 't' }] }, { phone: { pairing: { state: 'scan' } } }]) {
    const w = widget(); w.idleStart();
    assert.equal(w.see(view(x), 30), true);
    assert.equal(w.see(idle, 4), false);
  }
});
