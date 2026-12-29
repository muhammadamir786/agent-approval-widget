const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { Store, APPROVAL_MS } = require('../lib/store');
const { startBridge } = require('../lib/bridge');
const { connect, disconnect, globalHook } = require('../lib/connect');
const { sessionWatcher, summarize } = require('../lib/sessions');
const { kiroLog } = require('../lib/kiroLog');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "kiro wid'get ")); // awkward name on purpose
const until = async (fn) => { for (let i = 0; i < 200; i++) { const v = fn(); if (v) return v; await new Promise((r) => setTimeout(r, 50)); } throw new Error('timed out waiting'); };
const ask = (command, more) => ({ session_id: 'sess_1', cwd: 'C:\\code\\my-shop', hook_event_name: 'PermissionRequest', tool_name: 'execute_pwsh', tool_input: { command, description: 'why' }, permission: { capability: 'shell', command }, ...more });

const T0 = Date.parse('2026-12-29T09:00:00Z');
const e = (sec, type, more) => ({ timestamp: new Date(T0 + sec * 1000).toISOString(), payload: { type, ...more } });
const start = e(0, 'turn_start');
const edit = [e(5, 'tool_call', { toolCallId: 'a', toolName: 'str_replace', args: { path: 'src/auth.ts' } }), e(6, 'tool_result', { toolCallId: 'a', success: true })];
const run = e(8, 'tool_call', { toolCallId: 'b', toolName: 'execute_pwsh', args: { command: 'npm test' } });
const pending = e(9, 'pending_interaction', { toolCallId: 'b', interactionType: 'tool_approval' });

function at(sec, events, more = {}) {
  const s = new Store({ now: () => T0 + sec * 1000 });
  s.setLog({ open: true, opened: new Map(), untrusted: [], ...more });
  s.setSessions([{ id: 'sess_1', project: 'my-shop', title: 'Fix login bug', created: T0 - 1e6, turn: summarize(events).turn }]);
  return s;
}

test('status follows the turn: working, finished, idle', () => {
  let m = at(8, [start, ...edit, run]).view().main;
  assert.deepEqual([m.kind, m.text, m.label], ['working', 'Running npm test', 'my-shop, Fix login bug']);
  const done = [start, ...edit, e(20, 'turn_end', { stopReason: 'end_turn' })];
  m = at(22, done).view().main;
  assert.deepEqual([m.kind, m.label], ['done', 'my-shop, 1 file changed']);
  m = at(60, done).view().main;
  assert.deepEqual([m.kind, m.label], ['idle', 'my-shop, Fix login bug']);
});

test('stopping Kiro by hand, or closing it, ends "working" at once', () => {
  assert.equal(at(9, [start, run], { open: null }).view().main.kind, 'working'); // no log to tell from
  assert.equal(at(21, [start, run, e(20, 'turn_end', { stopReason: 'cancelled' })]).view().main.kind, 'idle');
  assert.equal(at(9, [start, run], { open: false }).view().main.kind, 'idle');
});

test('a prompt that is open in Kiro is shown until it is answered', () => {
  const n = at(10, [start, run, pending]).view().notices;
  assert.deepEqual([n.length, n[0].title, n[0].text], [1, 'Answer this one in Kiro', 'my-shop, Fix login bug: npm test']);
  assert.equal(at(12, [start, run, pending, e(11, 'interaction_resolved', { toolCallId: 'b', outcome: 'selected' })]).view().notices.length, 0);
});

test('the active chat is the one last opened or written in', () => {
  const s = new Store({ now: () => T0 + 1e6 });
  const old = { id: 'sess_old', project: 'a', title: 'Old', created: 1, turn: null }, recent = { id: 'sess_new', project: 'b', title: 'New', created: 2, turn: null };
  s.setSessions([old, recent]);
  assert.equal(s.view().main.label, 'b, New');
  s.setLog({ open: true, opened: new Map([['sess_old', T0]]), untrusted: [] });
  assert.equal(s.view().main.label, 'a, Old');
});

test('only allow or deny count, only once, and silence is never approval', () => {
  let t = 1e6; const got = [];
  const s = new Store({ now: () => t });
  let id = s.request(ask('npm i'), (x) => got.push(x));
  assert.equal(s.decide(id, 'yes'), false);
  assert.equal(s.decide(id, 'deny'), true);
  assert.equal(s.decide(id, 'allow'), false);
  id = s.request(ask('npm i'), (x) => got.push(x));
  t += APPROVAL_MS; s.tick();
  assert.equal(s.decide(id, 'allow'), false);
  assert.deepEqual(got, ['deny', 'expired']);
});

test('protected files go to Kiro; similar names and shell commands do not', () => {
  const write = (p) => { const got = []; new Store().request(ask('', { tool_name: 'fs_write', tool_input: { path: p }, permission: { capability: 'fs_write', paths: [p] } }), (x) => got.push(x)); return got[0]; };
  assert.equal(write('C:\\code\\my-shop\\.vscode\\settings.json'), 'kiro');
  assert.equal(write('.git/config'), 'kiro');
  assert.equal(write('src/.gitignore'), undefined);
  const got = []; new Store().request(ask('cat .git/config'), (x) => got.push(x));
  assert.equal(got.length, 0);
});

test('the full command and every input field are shown', () => {
  const s = new Store(); const long = `echo ${'x'.repeat(5000)} ; rm -rf /`;
  s.request(ask(long, { tool_input: { command: long, description: 'd', cwd: 'C:\\other' } }), () => {});
  const a = s.view().approvals[0];
  assert.equal(a.subject, long);
  assert.ok(a.details.some(([k, v]) => k === 'cwd' && v === 'C:\\other'));
});

// Kiro starts hooks with spawn(command, { shell: true }): cmd on Windows, sh on a Mac.
function runHook(kiro, payload) {
  const { command } = JSON.parse(fs.readFileSync(globalHook(kiro), 'utf8')).hooks[0].action;
  const p = spawn(command, { shell: true, env: { ...process.env, http_proxy: 'http://127.0.0.1:9', HTTP_PROXY: 'http://127.0.0.1:9' } });
  let out = ''; p.stdout.on('data', (c) => { out += c; });
  p.stdin.end(typeof payload === 'string' ? payload : JSON.stringify(payload));
  return new Promise((r) => p.on('close', (code) => r({ code, out })));
}

test('hook and server work together through the system shell', async () => {
  const home = tmp(), kiro = tmp(), s = new Store();
  connect(home, kiro);
  const b = await startBridge(s, home);
  const quiet = { code: 0, out: '' };
  const settings = fs.readFileSync(path.join(home, 'hook.curl'), 'utf8');
  try {
    let h = runHook(kiro, ask('echo "héllo ✓"'));
    let a = await until(() => s.view().approvals[0]);
    assert.equal(a.subject, 'echo "héllo ✓"');
    s.decide(a.id, 'allow');
    assert.deepEqual(await h, { code: 0, out: '{"hookSpecificOutput":{"decision":{"behavior":"allow"}}}' });
    h = runHook(kiro, ask('x'.repeat(3e6))); // big enough for curl to want a go-ahead first
    a = await until(() => s.view().approvals[0]);
    assert.equal(a.subject.length, 3e6);
    s.decide(a.id, 'deny');
    assert.equal(JSON.parse((await h).out).hookSpecificOutput.decision.behavior, 'deny');
    // Kiro stops waiting: the card goes away.
    const { command } = JSON.parse(fs.readFileSync(globalHook(kiro), 'utf8')).hooks[0].action;
    const q = http.request({ host: '127.0.0.1', port: b.port, path: '/approval', method: 'POST', headers: { 'X-Token': b.token } });
    q.on('error', () => {}); q.end(JSON.stringify(ask('y')));
    await until(() => s.view().approvals[0]);
    q.destroy();
    await until(() => !s.view().approvals.length);
    assert.match(command, /\|\| exit 0$/);
    // Nothing on the network side can answer a request.
    s.request(ask('x'), () => {});
    const id = s.view().approvals[0].id;
    const post = (url, token) => new Promise((r) => { const c = http.request({ host: '127.0.0.1', port: b.port, path: url, method: 'POST', headers: { 'X-Token': token } }, (res) => { res.resume(); r(res.statusCode); }); c.end(JSON.stringify({ id, decision: 'allow' })); });
    assert.equal(await post('/decide', b.token), 404);
    assert.equal(await post('/approval', 'wrong'), 401);
    assert.equal(s.view().approvals.length, 1);
    // Junk, protected files and a wrong token: no output and exit code 0.
    assert.deepEqual(await runHook(kiro, 'junk'), quiet);
    assert.deepEqual(await runHook(kiro, ask('', { tool_name: 'fs_write', tool_input: { path: '.git/config' }, permission: { capability: 'fs_write', paths: ['.git/config'] } })), quiet);
    fs.writeFileSync(path.join(home, 'hook.curl'), settings.replace(b.token, 'wrong'));
    assert.deepEqual(await runHook(kiro, ask('npm i')), quiet);
    fs.writeFileSync(path.join(home, 'hook.curl'), settings);
  } finally { b.close(); }
  assert.equal(fs.existsSync(path.join(home, 'hook.curl')), false);
  assert.deepEqual(await runHook(kiro, ask('npm i')), quiet); // widget closed
  fs.writeFileSync(path.join(home, 'hook.curl'), settings);
  assert.deepEqual(await runHook(kiro, ask('npm i')), quiet); // widget crashed
  disconnect(kiro);
  assert.equal(fs.existsSync(globalHook(kiro)), false);
});

test('reads session files as they grow, including half-written lines', () => {
  const root = tmp(), dir = path.join(root, 'ws', 'sess_1'), f = path.join(dir, 'messages.jsonl');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify({ title: 'Fix login bug', workspacePaths: ['c:\\code\\my-shop'], createdAt: start.timestamp }));
  const check = sessionWatcher(root);
  assert.equal(check()[0].turn, null);
  const big = e(1, 'user', { content: 'x'.repeat(700 * 1024) }); // pushes the turn start out of the first read
  fs.writeFileSync(f, [start, big, run].map((x) => JSON.stringify(x)).join('\n') + '\n{"timest');
  let s = check()[0];
  assert.deepEqual([s.project, s.title, s.turn.activity.text, s.turn.since], ['my-shop', 'Fix login bug', 'Running npm test', T0]);
  fs.writeFileSync(f, [start, run, pending].map((x) => JSON.stringify(x)).join('\n') + '\n'); // rewritten, shorter
  s = check()[0];
  assert.equal(s.turn.asking.approval, true);
});

test('Kiro log: untrusted window, last opened chat, closed window', () => {
  const root = tmp(), log = path.join(root, '20261229T135639', 'window2', 'exthost', 'kiro.kiroAgent', 'Kiro Logs.log');
  fs.mkdirSync(path.dirname(log), { recursive: true });
  fs.writeFileSync(log, '2026-12-29 13:59:26.168 [info] hooks.v2.executionDisabledUntrustedWorkspace\n2026-12-29 13:59:27.168 [info] session.new.timing {"sessionId":"sess_34d9-a","totalMs":889}\n');
  fs.mkdirSync(path.join(root, '20261229T135922')); // left behind by running "kiro" in a terminal
  const check = kiroLog(root);
  let r = check();
  assert.deepEqual([r.open, r.untrusted, r.opened.get('sess_34d9-a')], [true, ['sess_34d9-a'], Date.parse('2026-12-29T13:59:27.168')]);
  assert.deepEqual([check(Date.now() + 10 * 60000).open, check(Date.now() + 10 * 60000).untrusted], [false, []]);
  fs.appendFileSync(log, 'x [info] [TrustMigration] starting (isTrusted=true)\n');
  r = check();
  assert.deepEqual(r.untrusted, []);
});
