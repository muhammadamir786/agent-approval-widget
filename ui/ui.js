const root = document.getElementById('root');
const say = document.getElementById('say');

const ICONS = {
  moon: 'M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z',
  pencil: 'M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4',
  terminal: 'M5 7l5 5-5 5M12 19h7',
  search: 'M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zM20 20l-4.8-4.8',
  dots: 'M5 12h.01M12 12h.01M19 12h.01',
  plug: 'M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4',
  hand: 'M12 8v5M12 16.5h.01M12 3l9.5 17h-19z',
  stack: 'M12 4l8 4-8 4-8-4zM4 12l8 4 8-4M4 16l8 4 8-4',
  check: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM8.5 12l2.5 2.5 4.5-5',
  shield: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6zM10 10l4 4M14 10l-4 4',
  out: 'M11 6H6a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1v-5M13 11l7-7M15 4h5v5',
  phone: 'M8 3h8a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM11 18h2',
  down: 'M12 4v11M7 10l5 5 5-5M5 20h14',
  right: 'M9 6l6 6-6 6', left: 'M15 6l-6 6 6 6', close: 'M6 6l12 12M18 6L6 18', menu: 'M5 7h14M5 12h14M5 17h14',
};

function el(tag, cls, ...kids) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  n.append(...kids.filter((k) => k !== null && k !== undefined && k !== ''));
  return n;
}
function icon(name, cls) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('aria-hidden', 'true');
  if (cls) s.setAttribute('class', cls);
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', ICONS[name] || ICONS.dots);
  if (name === 'dots') p.setAttribute('stroke-width', '3');
  s.append(p);
  return s;
}
function button(cls, label, onClick, ...kids) {
  const b = el('button', cls, ...(kids.length ? kids : [label]));
  if (kids.length) b.setAttribute('aria-label', label);
  b.onclick = onClick;
  return b;
}
// Characters that are invisible or reorder text could disguise a command.
const SNEAKY = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g;
function exact(cls, tag, text) {
  const n = el(tag, cls);
  let at = 0;
  const s = String(text).replace(/\r\n/g, '\n');
  for (const m of s.matchAll(SNEAKY)) {
    n.append(s.slice(at, m.index), el('span', 'hiddenchar', `\\u${m[0].charCodeAt(0).toString(16).padStart(4, '0')}`));
    at = m.index + 1;
  }
  n.append(s.slice(at));
  return n;
}
function ago(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 1) return `${Math.max(0, Math.floor(ms / 1000))} sec`;
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}
// Text that changes with time is refreshed in place, so buttons are never redrawn.
let clocks = [];
function clock(cls, fn) { const n = el('span', cls, fn()); clocks.push([n, fn]); return n; }

const row = (ic, color, title, sub, ...right) => el('div', 'row', icon(ic, color),
  el('div', 'mid', el('p', 'title', title), sub ? el('p', 'small', sub) : null), ...right);

let view = null;
let picked = null;      // approval opened from the list
let opened = new Map(); // approval id -> details open?
let known = new Set();
let armedAt = 0;
let shown = '';

function approvalCard(a, many) {
  const card = el('div', 'card ask', row('hand', 'amber', a.heading, a.label,
    many ? button('icon', 'Back to the list', () => { picked = null; draw(); }, icon('left')) : null));
  if (a.description) card.append(exact('why', 'p', a.description));
  card.append(exact('code', 'div', a.subject));
  const open = opened.has(a.id) ? opened.get(a.id) : a.openDetails;
  const t = button('link', open ? 'Hide details' : 'Show details', () => { opened.set(a.id, !open); draw(); });
  t.setAttribute('aria-expanded', String(open));
  card.append(t);
  if (open) {
    const dl = el('dl', 'details');
    for (const [k, v] of a.details) dl.append(exact('', 'dt', k), exact('', 'dd', v));
    card.append(dl);
  }
  const answer = (d) => () => {
    // Ignore a click that was already on its way when the card appeared.
    if (Date.now() < armedAt) return;
    say.textContent = d === 'allow' ? 'Approved' : 'Denied';
    window.widget.decide(a.id, d);
  };
  card.append(el('div', 'buttons', button('', 'Deny', answer('deny')), button('yes', 'Approve', answer('allow'))));
  card.append(clock('small foot', () => `Moves to Kiro if not answered in ${Math.max(1, Math.ceil((a.expiresAt - Date.now()) / 60000))} min`));
  return card;
}

function listCard(items) {
  const list = el('div', 'list');
  for (const a of items) {
    list.append(button('item', `${a.subject}, ${a.project}`, () => { picked = a.id; draw(); }, icon(a.icon),
      el('div', 'mid', exact('title', 'p', a.subject.split('\n')[0]), el('p', 'small', a.project)), icon('right')));
  }
  return el('div', 'card ask', row('stack', 'amber', `${items.length} approvals waiting`, 'Oldest first'), list);
}

function mainCard(m) {
  const menu = button('icon', 'Menu', () => window.widget.menu(), icon('menu'));
  if (m.kind === 'working') {
    const more = m.more ? ` (+${m.more} more)` : '';
    return el('div', 'card', row(m.icon, 'blue', m.text, `${m.label}${more}`, clock('small', () => ago(Date.now() - m.since)), menu));
  }
  if (m.kind === 'done') return el('div', 'card', row(m.failed ? 'hand' : 'check', m.failed ? 'red' : 'green', m.failed ? 'Kiro stopped with an error' : 'Kiro finished its turn', m.label, el('span', 'small', ago(m.until - m.since)), menu));
  const last = m.last ? clock('small', () => `${ago(Date.now() - m.last)} ago`) : null;
  const card = el('div', 'card', row('moon', 'soft', 'Kiro is idle', m.label, last, menu));
  if (!view.connected) card.append(button('link', 'Approvals are off. Turn them on', () => window.widget.connect()));
  return card;
}

const NOTICE = { problem: ['shield', 'red'], untrusted: ['shield', 'red'], kiro: ['out', 'amber'] };
function noticeCard(n) {
  const [ic, color] = NOTICE[n.kind];
  const x = n.kind === 'untrusted' ? button('icon', 'Dismiss', () => window.widget.dismiss(n.id), icon('close')) : null;
  return el('div', 'card notice', row(ic, color, n.title, n.text, x));
}

function updateCard(u) {
  return el('div', 'card notice', row('down', 'blue', `Version ${u.version} is available`, `You have ${u.current}`,
    button('small-button', 'Get it', () => window.widget.update(true)),
    button('icon', 'Close until the next version', () => window.widget.update(false), icon('close'))));
}

function pairCard(p) {
  const cancel = button('icon', 'Cancel', () => window.widget.pair(false), icon('close'));
  if (p.state === 'confirm') {
    const ok = () => { if (Date.now() >= armedAt) window.widget.pair(true); };
    return el('div', 'card ask', row('phone', 'blue', 'Let this phone in?', p.name, cancel),
      el('p', 'why', 'Only if you see this number on your own phone:'),
      el('div', 'number', `${p.code.slice(0, 3)} ${p.code.slice(3)}`),
      el('div', 'buttons', button('', 'No', () => window.widget.pair(false)), button('yes', 'Yes, it matches', ok)));
  }
  const n = p.rows.length, s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), d = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  s.setAttribute('viewBox', `-4 -4 ${n + 8} ${n + 8}`);
  s.setAttribute('class', 'qr');
  s.setAttribute('role', 'img');
  s.setAttribute('aria-label', 'QR code for the phone app');
  s.setAttribute('shape-rendering', 'crispEdges');
  d.setAttribute('d', p.rows.map((r, y) => [...r].map((c, x) => (c === '1' ? `M${x} ${y}h1v1h-1z` : '')).join('')).join(''));
  s.append(d);
  return el('div', 'card', row('phone', 'blue', 'Connect a phone', 'Scan this in the Agent Approval phone app', cancel), s,
    p.public ? el('p', 'why red', 'Windows treats this network as public, which can block your phone. If this is your own Wi-Fi, set it to Private.') : null,
    p.public ? button('link', 'Open network settings', () => window.widget.network()) : null,
    p.offline ? el('p', 'why red', 'This computer is not on a home network, so the phone cannot reach it.') : el('p', 'small foot wrap', 'Your phone must be on the same Wi-Fi. If Windows asks, allow access on private networks.'),
    clock('small', () => `Works for ${Math.max(1, Math.ceil((p.until - Date.now()) / 60000))} more min`));
}

function draw() {
  clocks = [];
  const { approvals, notices, main } = view;
  const one = approvals.length === 1 ? approvals[0] : approvals.find((a) => a.id === picked);
  if (!one) picked = null;
  const kids = notices.map(noticeCard);
  const pairing = view.phone?.pairing;
  if (pairing) kids.push(pairCard(pairing));
  if (one) kids.push(approvalCard(one, approvals.length > 1));
  else if (approvals.length) kids.push(listCard(approvals));
  else {
    kids.push(mainCard(main));
    if (view.update && !pairing) kids.push(updateCard(view.update));
  }

  const key = (pairing ? pairing.state + pairing.code : '') + (one ? one.id : approvals.length ? 'list' : main.kind);
  if (key !== shown) armedAt = Date.now() + 600;
  shown = key;
  const scroll = root.querySelector('.details')?.scrollTop;
  const focus = document.activeElement?.textContent;
  root.replaceChildren(...kids);
  if (scroll) { const d = root.querySelector('.details'); if (d) d.scrollTop = scroll; }
  if (focus) [...root.querySelectorAll('button')].find((b) => b.textContent === focus)?.focus();
  measure();
}

function measure() {
  // Ask for the height the content would like, not the height it has now.
  root.style.maxHeight = 'none';
  const h = root.getBoundingClientRect().height;
  root.style.maxHeight = '';
  window.widget.height(h);
}

function chime() {
  const ctx = new AudioContext();
  [660, 880].forEach((f, i) => {
    const o = ctx.createOscillator(), g = ctx.createGain(), t = ctx.currentTime + i * 0.13;
    o.frequency.value = f;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.12, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
    o.connect(g).connect(ctx.destination);
    o.start(t); o.stop(t + 0.24);
  });
  setTimeout(() => ctx.close(), 700);
}

let last = '';
window.widget.onView((v) => {
  // While you are answering, background status must not redraw the buttons.
  const text = JSON.stringify(v.approvals.length ? { ...v, main: null, update: null, working: null } : v);
  if (text === last) return;
  last = text;
  view = v;
  const fresh = v.approvals.filter((a) => !known.has(a.id));
  known = new Set(v.approvals.map((a) => a.id));
  for (const id of opened.keys()) if (!known.has(id)) opened.delete(id);
  draw();
  if (fresh.length) {
    say.textContent = fresh[0].heading;
    if (!v.muted) chime();
  }
});
setInterval(() => { for (const [n, fn] of clocks) { const t = fn(); if (n.textContent !== t) n.textContent = t; } }, 1000);
