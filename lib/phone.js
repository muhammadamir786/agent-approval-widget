// Lets paired phones on the same network see the status and answer approvals.
//
// - Everything is encrypted (TLS). The phone learns this computer's certificate
//   fingerprint from the QR code and refuses to talk to anything else.
// - The QR code holds a secret that works once, for five minutes. Even then you
//   must confirm the phone here, on the computer, before it gets access.
// - A paired phone can read the view and answer allow or deny. Nothing more.
const https = require('https');
const dgram = require('dgram');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { EventEmitter } = require('events');
const qrcode = require('qrcode-generator');
const selfsigned = require('selfsigned');

const PAIR_MS = 5 * 60 * 1000;
const PING_MS = 25 * 1000; // the phone gives up after 60 seconds of silence
const TOO_LONG = 100 * 1000; // a phone cannot show more than this honestly
const sha = (v) => crypto.createHash('sha256').update(v).digest();
const secret = () => crypto.randomBytes(32).toString('base64url');
const same = (a, b) => a.length === b.length && crypto.timingSafeEqual(a, b);

function localAddress(ip) {
  const a = String(ip || '').replace(/^::ffff:/, '').split('.').map(Number);
  if (a.length !== 4) return false;
  return a[0] === 10 || a[0] === 127 || (a[0] === 172 && a[1] >= 16 && a[1] <= 31) || (a[0] === 192 && a[1] === 168)
    || (a[0] === 169 && a[1] === 254) || (a[0] === 100 && a[1] >= 64 && a[1] <= 127);
}

// This computer's addresses, the one used for normal traffic first.
async function addresses() {
  const all = Object.values(os.networkInterfaces()).flat().filter((i) => i.family === 'IPv4' && !i.internal && localAddress(i.address)).map((i) => i.address);
  const main = await new Promise((resolve) => {
    const s = dgram.createSocket('udp4');
    s.on('error', () => { s.close(); resolve(''); });
    s.connect(9, '192.0.2.1', () => { const { address } = s.address(); s.close(); resolve(address); }); // sends nothing
  });
  return [...new Set([main, ...all])].filter((a) => all.includes(a)).slice(0, 4);
}

// Windows usually blocks other devices on networks it treats as public.
function onPublicNetwork() {
  if (process.platform !== 'win32') return Promise.resolve(false);
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "@(Get-NetConnectionProfile | Where-Object { $_.NetworkCategory -eq 'Public' }).Count"], { windowsHide: true, timeout: 15000 }, (e, out) => resolve(!e && Number(out) > 0));
  });
}

class Phone extends EventEmitter {
  constructor(store, home, { port = 47616, name = os.hostname(), now = Date.now } = {}) {
    super();
    Object.assign(this, { store, port, name, now, pairing: null, server: null, streams: new Map(), problem: '' });
    this.dir = path.join(home, 'phone');
    this.file = path.join(this.dir, 'phones.json');
    this.devices = [];
    try { this.devices = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { /* none yet */ }
    this.lastSent = '';
  }

  save() {
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(this.file, JSON.stringify(this.devices, null, 2), { mode: 0o600 });
  }

  async certificate() {
    const files = ['key.pem', 'cert.pem'].map((f) => path.join(this.dir, f));
    try { return files.map((f) => fs.readFileSync(f, 'utf8')); } catch { /* make one */ }
    const made = await selfsigned.generate([{ name: 'commonName', value: 'Agent Approval Widget' }], {
      keyType: 'ec', curve: 'P-256', algorithm: 'sha256', notBeforeDate: new Date(Date.now() - 864e5), notAfterDate: new Date(Date.now() + 20 * 365 * 864e5),
    });
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(files[0], made.private, { mode: 0o600 });
    fs.writeFileSync(files[1], made.cert);
    return [made.private, made.cert];
  }

  // Listens only while a phone is paired or being paired.
  async start() {
    if (this.server) return;
    const [key, cert] = await this.certificate();
    this.pin = sha(new crypto.X509Certificate(cert).raw).toString('base64url');
    const server = https.createServer({ key, cert, minVersion: 'TLSv1.2' }, (req, res) => {
      this.handle(req, res).catch(() => { if (!res.headersSent) res.writeHead(400); res.end(); });
    });
    server.maxConnections = 40;
    server.headersTimeout = 10000;
    server.on('connection', (s) => { if (!localAddress(s.remoteAddress)) s.destroy(); });
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(this.port, '0.0.0.0', resolve); });
    server.on('error', () => {});
    this.server = server;
    this.port = server.address().port;
    // Helps a phone find this computer again after its address changes. A fake
    // answer gains nothing, because the certificate is still checked.
    this.finder = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    this.finder.on('error', () => {});
    this.finder.on('message', (m, from) => {
      if (localAddress(from.address) && m.length < 100 && m.toString() === `agent-approval-widget? ${this.pin.slice(0, 16)}`) this.finder.send(`agent-approval-widget! ${this.port}`, from.port, from.address);
    });
    this.finder.bind(this.port, '0.0.0.0');
    this.pinger = setInterval(() => this.write('{"type":"ping"}\n'), PING_MS);
  }

  stop() {
    clearInterval(this.pinger);
    this.cancelPairing();
    this.server?.closeAllConnections();
    this.server?.close();
    try { this.finder?.close(); } catch { /* not open */ }
    this.server = null;
    this.streams.clear();
  }

  // --- pairing, driven from the computer
  async startPairing() {
    this.starting = true; // keeps the server up while an older code is replaced
    this.cancelPairing();
    let found;
    try { await this.start(); found = await addresses(); } finally { this.starting = false; }
    const s = secret();
    const link = `agentapproval:pair?${new URLSearchParams({ v: '1', h: found.join(','), p: String(this.port), f: this.pin, s, n: this.name.slice(0, 40) })}`;
    const qr = qrcode(0, 'M');
    qr.addData(link);
    qr.make();
    const n = qr.getModuleCount();
    const rows = Array.from({ length: n }, (_, y) => Array.from({ length: n }, (_u, x) => (qr.isDark(y, x) ? '1' : '0')).join(''));
    this.pairing = { state: 'scan', secret: sha(s), rows, link, until: this.now() + PAIR_MS, offline: !found.length };
    this.emit('change');
    const mine = this.pairing;
    onPublicNetwork().then((yes) => { if (yes && this.pairing === mine) { mine.public = true; this.emit('change'); } });
    return link;
  }

  cancelPairing() {
    const p = this.pairing;
    if (!p) return;
    this.pairing = null;
    p.answer?.(null);
    if (!this.devices.length && this.server) setImmediate(() => { if (!this.pairing && !this.starting && !this.devices.length) this.stop(); });
    this.emit('change');
  }

  confirmPairing() {
    const p = this.pairing;
    if (p?.state !== 'confirm') return;
    const token = secret();
    const device = { id: crypto.randomUUID(), name: p.name, hash: sha(token).toString('hex'), added: new Date(this.now()).toISOString() };
    this.devices.push(device);
    this.save();
    this.pairing = null;
    p.answer({ token, name: this.name });
    this.emit('change');
  }

  remove(id) {
    this.devices = this.devices.filter((d) => d.id !== id);
    this.save();
    for (const [res, d] of this.streams) if (d.id === id) { this.streams.delete(res); res.destroy(); }
    if (!this.devices.length && !this.pairing) this.stop();
    this.emit('change');
  }

  // --- requests from phones
  who(req) {
    const m = /^Bearer ([\w-]{20,100})$/.exec(req.headers.authorization || '');
    if (!m) return null;
    const got = sha(m[1]);
    return this.devices.find((d) => same(Buffer.from(d.hash, 'hex'), got)) || null;
  }

  async handle(req, res) {
    const reply = (code, body = {}) => { if (!res.writableEnded && !res.destroyed) { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); } };
    if (req.method === 'POST' && req.url === '/pair') {
      const b = await body(req);
      const p = this.pairing;
      if (!p || p.state !== 'scan' || this.now() > p.until || typeof b.secret !== 'string' || !same(sha(b.secret), p.secret)) return reply(403, { error: 'code' });
      p.state = 'confirm';
      p.name = String(b.name || 'Phone').replace(/[^\p{L}\p{N} .,'()_-]/gu, '').trim().slice(0, 40) || 'Phone';
      p.code = String(crypto.randomInt(1e6)).padStart(6, '0');
      p.until = this.now() + 2 * 60 * 1000;
      // First the number to compare, then (once you confirm here) the access.
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
      res.write(`${JSON.stringify({ code: p.code, name: this.name })}\n`);
      p.answer = (ok) => res.end(`${JSON.stringify(ok || { error: 'refused' })}\n`);
      res.on('close', () => { if (this.pairing === p) this.cancelPairing(); });
      this.emit('change');
      return;
    }
    const device = this.who(req);
    if (!device) return reply(401, { error: 'not paired' });
    if (req.method === 'GET' && req.url === '/stream') {
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store' });
      this.streams.set(res, device);
      res.on('close', () => { this.streams.delete(res); this.emit('change'); });
      res.write(this.message());
      this.emit('change');
      return;
    }
    if (req.method === 'POST' && req.url === '/answer') {
      const b = await body(req);
      if (!this.who(req)) return reply(401, { error: 'not paired' }); // removed meanwhile
      const a = this.store.approvals.get(String(b.id));
      if (a && tooLong(a)) return reply(409, { error: 'too long' });
      return this.store.decide(String(b.id), b.decision, device.name) ? reply(200) : reply(409, { error: 'settled' });
    }
    reply(404, { error: 'not found' });
  }

  message() {
    const v = this.store.view();
    const approvals = v.approvals.map((a) => (tooLong(a) ? { ...a, subject: '', details: [], tooLong: true } : a));
    return `${JSON.stringify({ type: 'view', name: this.name, now: this.now(), approvals, notices: v.notices, main: v.main, history: this.store.history })}\n`;
  }

  write(text) { for (const res of this.streams.keys()) res.write(text); }

  // Called about once a second, and at once when something changes.
  push() {
    if (this.pairing && this.now() > this.pairing.until) this.cancelPairing();
    if (!this.streams.size) { this.lastSent = ''; return; }
    const text = this.message();
    const key = text.replace(/"now":\d+,/, '');
    if (key === this.lastSent) return;
    this.lastSent = key;
    this.write(text);
  }

  view() {
    const p = this.pairing;
    return {
      online: new Set([...this.streams.values()].map((d) => d.id)).size,
      pairing: p && { state: p.state, rows: p.state === 'scan' ? p.rows : null, name: p.name, code: p.code, until: p.until, offline: p.offline, public: !!p.public },
    };
  }
}

const tooLong = (a) => a.subject.length + a.details.reduce((n, [, v]) => n + v.length, 0) > TOO_LONG;

function body(req) {
  return new Promise((resolve, reject) => {
    let text = '';
    req.setEncoding('utf8');
    req.on('data', (c) => { text += c; if (text.length > 10000) { reject(new Error('too large')); req.destroy(); } });
    req.on('end', () => { try { const v = JSON.parse(text); if (!v || typeof v !== 'object') throw new Error('not an object'); resolve(v); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}

module.exports = { Phone, localAddress };
