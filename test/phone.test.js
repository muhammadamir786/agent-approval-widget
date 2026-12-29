const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const dgram = require('dgram');
const fs = require('fs');
const https = require('https');
const os = require('os');
const path = require('path');
const { Store } = require('../lib/store');
const { Phone, localAddress } = require('../lib/phone');

const until = async (fn) => { for (let i = 0; i < 100; i++) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 30)); } throw new Error('timed out waiting'); };
const ask = (command) => ({ session_id: 's', cwd: 'C:\\code\\my-shop', tool_name: 'execute_pwsh', tool_input: { command }, permission: { capability: 'shell', command } });
const freePort = () => new Promise((r) => { const s = require('net').createServer().listen(0, () => { const { port } = s.address(); s.close(() => r(port)); }); });

// A stand-in for the Android app: it only trusts the pinned certificate.
function client(link) {
  const q = new URLSearchParams(link.split('?')[1]);
  const call = (method, url, { token, body, onLine } = {}) => new Promise((resolve, reject) => {
    const req = https.request({ host: '127.0.0.1', port: q.get('p'), method, path: url, rejectUnauthorized: false, agent: false, headers: token ? { Authorization: `Bearer ${token}` } : {} }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { text += c; let i; while (onLine && (i = text.indexOf('\n')) >= 0) { onLine(JSON.parse(text.slice(0, i))); text = text.slice(i + 1); } });
      res.on('close', () => resolve({ code: res.statusCode, text, ended: true }));
    });
    req.on('error', reject);
    req.on('socket', (s) => s.on('secureConnect', () => {
      const pin = crypto.createHash('sha256').update(s.getPeerCertificate().raw).digest('base64url');
      if (pin !== q.get('f')) req.destroy(new Error('wrong computer'));
    }));
    req.end(body && JSON.stringify(body));
  });
  return { q, call, pair: (onLine, s = q.get('s')) => call('POST', '/pair', { body: { secret: s, name: 'Pixel 9 <b>' }, onLine }) };
}
async function setup() {
  const store = new Store(), home = fs.mkdtempSync(path.join(os.tmpdir(), 'kiro phone '));
  const phone = new Phone(store, home, { port: await freePort(), name: 'Work laptop' });
  return { store, home, phone };
}
async function paired(phone) {
  const c = client(await phone.startPairing()), lines = [];
  const p = c.pair((l) => lines.push(l));
  await until(() => lines.length);
  phone.confirmPairing();
  await p;
  return { ...c, token: lines[1].token, code: lines[0].code };
}

test('pairing needs the code and your confirmation, and works once', async () => {
  const { phone } = await setup();
  try {
    const c = client(await phone.startPairing()), lines = [];
    assert.equal((await c.pair(undefined, 'guess')).code, 403);
    const p = c.pair((l) => lines.push(l));
    await until(() => lines.length);
    assert.equal(phone.view().pairing.code, lines[0].code); // same number on both
    assert.equal(phone.view().pairing.name, 'Pixel 9 b');
    assert.equal(phone.devices.length, 0); // no access before you confirm
    assert.equal((await c.pair()).code, 403); // a second phone with the same code
    phone.confirmPairing();
    await p;
    assert.ok(lines[1].token);
    assert.equal((await c.pair()).code, 403); // the code is used up
    assert.ok(!fs.readFileSync(phone.file, 'utf8').includes(lines[1].token)); // only a fingerprint is stored
  } finally { phone.stop(); }
});

test('saying no, or waiting too long, gives no access', async () => {
  const { phone } = await setup();
  const c = client(await phone.startPairing()), lines = [];
  const p = c.pair((l) => lines.push(l));
  await until(() => lines.length);
  phone.cancelPairing();
  await p;
  assert.deepEqual([lines[1].error, phone.devices.length], ['refused', 0]);
  await until(() => !phone.server); // stops listening
  const late = client(await phone.startPairing());
  phone.now = () => Date.now() + 6 * 60000;
  assert.equal((await late.pair()).code, 403);
  phone.push();
  assert.equal(phone.view().pairing, null);
  phone.stop();
});

test('a paired phone sees requests, answers once, and loses access when removed', async () => {
  const { store, phone, home } = await setup();
  try {
    const c = await paired(phone), seen = [];
    store.on('change', () => phone.push());
    const stream = c.call('GET', '/stream', { token: c.token, onLine: (l) => seen.push(l) });
    await until(() => seen.length);
    const got = [];
    store.request(ask('npm i'), (x) => got.push(x));
    const a = await until(() => seen.at(-1).approvals[0]);
    assert.equal(a.subject, 'npm i');
    const answer = (decision, token = c.token, id = a.id) => c.call('POST', '/answer', { token, body: { id, decision } }).then((r) => r.code);
    assert.equal(await answer('allow', 'x'.repeat(43)), 401);
    assert.equal(await answer('always'), 409);
    assert.deepEqual(got, []);
    assert.equal(await answer('allow'), 200);
    assert.equal(await answer('deny'), 409);
    assert.deepEqual(got, ['allow']);
    const h = await until(() => seen.at(-1).history[0]);
    assert.deepEqual([h.what, h.decision, h.by], ['npm i', 'allow', 'Pixel 9 b']);
    // Too long to show honestly: only the computer may answer.
    const big = store.request(ask('x'.repeat(200000)), (x) => got.push(x));
    const b = await until(() => seen.at(-1).approvals[0]);
    assert.deepEqual([b.tooLong, b.subject], [true, '']);
    assert.equal(await answer('allow', c.token, big), 409);
    // Paired phones survive a restart of the widget.
    assert.equal(new Phone(store, home).devices.length, 1);
    phone.remove(phone.devices[0].id);
    assert.ok((await stream).ended);
    assert.equal(phone.server, null);
  } finally { phone.stop(); }
});

test('there is nothing else a phone can do', async () => {
  const { phone } = await setup();
  try {
    const c = await paired(phone);
    assert.equal((await c.call('GET', '/stream')).code, 401);
    assert.equal((await c.call('GET', '/', { token: c.token })).code, 404);
    assert.equal((await c.call('POST', '/approval', { token: c.token, body: {} })).code, 404);
    assert.equal((await c.call('POST', '/answer', { token: c.token, body: { id: 'x'.repeat(20000) } }).catch(() => ({ code: 'cut off' }))).code !== 200, true);
  } finally { phone.stop(); }
});

test('a phone can find the computer again, but only one it knows', async () => {
  const { phone } = await setup();
  try {
    const c = await paired(phone), s = dgram.createSocket('udp4'), got = [];
    s.on('message', (m) => got.push(m.toString()));
    s.send('agent-approval-widget? someone-else-1234', phone.port, '127.0.0.1');
    s.send(`agent-approval-widget? ${c.q.get('f').slice(0, 16)}`, phone.port, '127.0.0.1');
    await until(() => got.length);
    assert.deepEqual(got, [`agent-approval-widget! ${phone.port}`]);
    s.close();
  } finally { phone.stop(); }
});

test('replacing a code keeps the server up; internet addresses are refused', async () => {
  const { phone } = await setup();
  await phone.startPairing();
  const c = client(await phone.startPairing());
  await new Promise((r) => setTimeout(r, 50));
  assert.equal((await c.pair(undefined, 'guess')).code, 403); // it answers
  phone.stop();
  assert.deepEqual(['192.168.1.5', '::ffff:10.0.0.2', '172.20.1.1', '8.8.8.8', '172.32.0.1', '::1', undefined].map(localAddress), [true, true, true, false, false, false, false]);
});
