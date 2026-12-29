// Checks the phone app's connection code against the widget's real server.
// node android/test/run.js   (same settings as android/build.js)
const { execFileSync, spawn } = require('child_process');
const assert = require('assert');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { Store } = require('../../lib/store');
const { Phone } = require('../../lib/phone');

const { JAVA_HOME, ZXING_JAR } = process.env;
const bin = (n) => path.join(JAVA_HOME, 'bin', process.platform === 'win32' ? `${n}.exe` : n);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-java-'));
const src = path.join(__dirname, '../src/app/agentapproval/phone');
execFileSync(bin('javac'), ['-encoding', 'UTF-8', '-cp', ZXING_JAR, '-d', tmp, path.join(src, 'Computer.java'), path.join(src, 'Client.java'), path.join(__dirname, 'app/agentapproval/phone/ClientCheck.java')], { stdio: 'inherit' });

(async () => {
  const port = await new Promise((r) => { const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
  const store = new Store(), phone = new Phone(store, path.join(tmp, 'home'), { port, name: "Sam's laptop & co" });
  store.on('change', () => phone.push());
  await phone.startPairing();
  const java = spawn(bin('java'), ['-cp', [tmp, ZXING_JAR].join(path.delimiter), 'app.agentapproval.phone.ClientCheck'], { stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = [], waiting = [];
  let rest = '';
  java.stdout.on('data', (d) => { rest += d; const p = rest.split(/\r?\n/); rest = p.pop(); lines.push(...p); waiting.forEach((f) => f()); });
  const next = (start) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`No "${start}". Got: ${lines.join(' | ')}`)), 15000);
    const look = () => { const i = lines.findIndex((l) => l.startsWith(start)); if (i >= 0) { clearTimeout(timer); waiting.splice(waiting.indexOf(look), 1); resolve(lines.splice(i, 1)[0].slice(start.length + 1)); } };
    waiting.push(look); look();
  });
  const say = (s) => java.stdin.write(`${s}\n`);
  const ok = (what) => console.log(`ok  ${what}`);

  const { rows } = phone.pairing;
  say(rows.length); rows.forEach(say);
  assert.equal(await next('name'), "Sam's laptop & co"); ok('the app reads the QR code the widget draws');
  assert.equal(await next('strange'), 'true'); ok('other QR codes are ignored');
  assert.equal(await next('impostor'), 'refused'); ok('a computer with another certificate is refused');
  assert.equal(await next('code'), phone.view().pairing.code); ok('both show the same number');
  phone.confirmPairing();
  assert.equal(await next('stranger'), '401'); ok('an unpaired phone is refused');
  assert.equal(await next('approval'), 'none'); ok('connected');
  const got = [];
  for (const d of ['allow', 'deny']) {
    store.request({ session_id: 's', cwd: '/code/shop', tool_name: 'execute_bash', tool_input: { command: `run ${d}` }, permission: { capability: 'shell', command: `run ${d}` } }, (r) => got.push(r));
    const [id, ...what] = (await next('approval')).split(' ');
    assert.equal(what.join(' '), `run ${d}`);
    say(`answer ${id} ${d}`);
    assert.equal(await next('answered'), '200');
    say(`answer ${id} allow`);
    assert.equal(await next('answered'), '409');
    assert.equal(await next('approval'), 'none');
  }
  assert.deepEqual(got, ['allow', 'deny']); ok('approve and deny arrive, once each');
  say('find'); assert.equal(await next('found'), String(port)); ok('the phone finds the computer again');
  phone.remove(phone.devices[0].id);
  await next('ended'); ok('removing the phone disconnects it');
  say('quit');
  java.on('exit', () => { fs.rmSync(tmp, { recursive: true, force: true }); console.log('All good.'); process.exit(0); });
})().catch((e) => { console.error(e); process.exit(1); });
