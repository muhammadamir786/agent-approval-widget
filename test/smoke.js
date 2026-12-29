// Runs the real app against made-up Kiro sessions and checks what it shows.
// "npm run smoke" uses the source; "npm run smoke -- packaged" the built app.
const { spawn } = require('child_process');
const assert = require('node:assert');
const fs = require('fs');
const crypto = require('crypto');
const https = require('https');
const os = require('os');
const path = require('path');

const app = path.join(__dirname, '..');
const packaged = process.argv.includes('packaged');
const shots = process.env.SMOKE_SHOTS;
const PORT = 9340, PHONE_PORT = 47699;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function program() {
  if (!packaged) return [require('electron'), [app]];
  const dist = path.join(app, 'dist');
  if (process.platform === 'win32') return [path.join(dist, 'win-unpacked', 'Agent Approval Widget.exe'), []];
  return [path.join(dist, process.arch === 'arm64' ? 'mac-arm64' : 'mac', 'Agent Approval Widget.app', 'Contents', 'MacOS', 'Agent Approval Widget'), []];
}

// Asks Windows whether the widget is on screen, and whether it has the keyboard.
function screenWatcher(pid) {
  if (process.platform !== 'win32') return { expect: async () => {}, stop: () => {} };
  const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `
    Add-Type -TypeDefinition 'using System; using System.Text; using System.Runtime.InteropServices; public class W {
      delegate bool P(IntPtr h, IntPtr l);
      [StructLayout(LayoutKind.Sequential)] struct LI { public uint s; public uint t; }
      [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LI i);
      static string Input() { var i = new LI(); i.s = 8; GetLastInputInfo(ref i); return " focused, last mouse or keyboard use " + (Environment.TickCount - (int)i.t) + " ms ago"; }
      [DllImport("user32.dll")] static extern bool EnumWindows(P p, IntPtr l);
      [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
      [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
      [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
      [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
      public static string Look(uint pid) { bool on = false; uint q;
        EnumWindows((h, l) => { GetWindowThreadProcessId(h, out q); if (q == pid && IsWindowVisible(h)) { var s = new StringBuilder(200); GetWindowText(h, s, 200); if (s.ToString() == "Agent Approval Widget") on = true; } return true; }, IntPtr.Zero);
        GetWindowThreadProcessId(GetForegroundWindow(), out q); return (on ? "visible" : "hidden") + (q == pid ? Input() : ""); } }'
    while ($null -ne ($line = [Console]::In.ReadLine())) { [Console]::Out.WriteLine([W]::Look(${pid})) }`]);
  let got = null;
  ps.stdout.on('data', (d) => { got?.(String(d).trim()); });
  const look = () => new Promise((r) => { got = r; ps.stdin.write('\n'); });
  return {
    stop: () => ps.kill(),
    expect: async (want, why, seconds = 5) => {
      let is = '';
      for (const end = Date.now() + seconds * 1000; Date.now() < end; await wait(150)) {
        is = await look();
        assert.ok(!is.includes('focused'), `${why}: it must not take the keyboard (${is}). Did you click it during the test?`);
        if (is === want) { console.log(`ok  ${want}: ${why}`); return; }
      }
      throw new Error(`${why}: wanted ${want}, but it is ${is}`);
    },
  };
}

(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent approval '));
  const [home, kiro, logs] = ['home', 'kiro', 'logs'].map((d) => path.join(root, d));
  const logDir = path.join(logs, '20260101T000000', 'window1', 'exthost', 'kiro.kiroAgent');
  const session = path.join(kiro, 'sessions', 'ws', 'sess_a');
  for (const d of [home, logDir, session]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ muted: true }));
  // A phone that was paired earlier.
  const token = crypto.randomBytes(32).toString('base64url');
  fs.mkdirSync(path.join(home, 'phone'));
  fs.writeFileSync(path.join(home, 'phone', 'phones.json'), JSON.stringify([{ id: 'p', name: 'Pixel 9', hash: crypto.createHash('sha256').update(token).digest('hex') }]));
  fs.writeFileSync(path.join(logDir, 'Kiro Logs.log'), 'start\n');
  fs.writeFileSync(path.join(session, 'session.json'), JSON.stringify({ title: 'Fix login bug', workspacePaths: [path.join(root, 'my-shop')], createdAt: new Date().toISOString() }));
  const record = (type, more) => fs.appendFileSync(path.join(session, 'messages.jsonl'), `${JSON.stringify({ timestamp: new Date().toISOString(), payload: { type, ...more } })}\n`);

  // Stands in for GitHub, so the test never contacts it.
  let asked = 0;
  const releases = require('http').createServer((_req, res) => {
    asked += 1;
    res.end(JSON.stringify([{ tag_name: 'v99.0.0', draft: false, assets: [{ name: 'a.exe', state: 'uploaded' }, { name: 'a.dmg', state: 'uploaded' }] }]));
  });
  await new Promise((r) => releases.listen(0, '127.0.0.1', r));

  const [exe, args] = program();
  let errors = '';
  const child = spawn(exe, [...args, `--remote-debugging-port=${PORT}`], { env: { ...process.env, AGENT_APPROVAL_HOME: home, AGENT_APPROVAL_KIRO: kiro, AGENT_APPROVAL_LOGS: logs, AGENT_APPROVAL_PHONE_PORT: String(PHONE_PORT), AGENT_APPROVAL_UPDATES: `http://127.0.0.1:${releases.address().port}/` } });
  const onScreen = screenWatcher(child.pid);
  child.stderr.on('data', (d) => { errors += d; });
  child.on('error', (e) => { errors += e; });
  try {
    let page;
    for (let i = 0; i < 100 && !page; i++) {
      await wait(300);
      try { page = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).find((t) => t.type === 'page'); } catch { /* starting */ }
    }
    assert.ok(page, 'the window opened');
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((r) => { ws.onopen = r; });
    const waiting = new Map(); const thrown = []; let n = 0;
    ws.onmessage = (m) => { const d = JSON.parse(m.data); if (waiting.has(d.id)) waiting.get(d.id)(d.result); else if (d.method === 'Runtime.exceptionThrown') thrown.push(m.data); };
    const cdp = (method, params = {}) => new Promise((r) => { waiting.set(++n, r); ws.send(JSON.stringify({ id: n, method, params })); });
    const js = async (expression) => (await cdp('Runtime.evaluate', { expression, returnByValue: true })).result?.value;
    await cdp('Runtime.enable');
    const shows = async (name, ...texts) => {
      let text = '';
      for (let i = 0; i < 60; i++) {
        text = String(await js('root.innerText'));
        if (texts.every((t) => text.includes(t))) {
          await wait(300);
          assert.equal(await js('root.scrollHeight > innerHeight + 1'), false, `${name}: fits its window`);
          if (shots) { fs.mkdirSync(shots, { recursive: true }); fs.writeFileSync(path.join(shots, `${name}.png`), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64')); }
          console.log(`ok  ${name}`);
          return;
        }
        await wait(100);
      }
      throw new Error(`${name}: wanted ${JSON.stringify(texts)} but it shows ${JSON.stringify(text)}`);
    };
    const { command } = JSON.parse(fs.readFileSync(path.join(kiro, 'hooks', 'agent-approval-widget.json'), 'utf8')).hooks[0].action;
    const hook = () => {
      const h = spawn(command, { shell: true }); let out = '';
      h.stdout.on('data', (c) => { out += c; });
      h.stdin.end(JSON.stringify({ hook_event_name: 'PermissionRequest', session_id: 'sess_a', cwd: root, tool_name: 'execute_shell', tool_input: { command: 'npm test', description: 'Run the tests' }, permission: { capability: 'shell', command: 'npm test' } }));
      return new Promise((r) => h.on('close', (code) => r({ code, out })));
    };
    const press = async (label) => { await wait(700); await js(`[...document.querySelectorAll('.buttons button')].find((b) => b.textContent === '${label}').click()`); };

    await shows('1-idle', 'Kiro is idle', 'my-shop, Fix login bug');
    await shows('9-new-version', 'Version 99.0.0 is available', `You have ${require('../package.json').version}`, 'Get it');
    await onScreen.expect('visible', 'just started', 20);
    await onScreen.expect('hidden', 'Kiro is idle', 20);
    record('turn_start');
    await onScreen.expect('visible', 'a chat started');
    record('tool_call', { toolCallId: '1', toolName: 'str_replace', args: { path: 'src/auth.ts' } });
    await shows('2-working', 'Editing auth.ts');
    let answer = hook();
    await shows('3-approval', 'Kiro wants to run a command', 'npm test', 'Run the tests');
    assert.ok(!(await js('root.innerText')).includes('99.0.0'), 'no version notice next to an approval');
    await press('Approve');
    assert.deepEqual(await answer, { code: 0, out: '{"hookSpecificOutput":{"decision":{"behavior":"allow"}}}' });
    answer = hook();
    await shows('3-approval-again', 'npm test');
    await press('Deny');
    assert.match((await answer).out, /"behavior":"deny"/);

    const phone = (method, url, body, onView) => new Promise((resolve, reject) => {
      const r = https.request({ host: '127.0.0.1', port: PHONE_PORT, path: url, method, rejectUnauthorized: false, agent: false, headers: { Authorization: `Bearer ${token}` } }, (res) => {
        let text = '';
        res.on('data', (c) => { text += c; const l = text.split('\n'); text = l.pop(); for (const x of l) if (onView) onView(JSON.parse(x)); });
        res.on('error', () => {});
        res.on('end', () => resolve(res.statusCode));
        if (onView) resolve(r);
      });
      r.on('error', reject);
      r.end(body && JSON.stringify(body));
    });
    let seen = null;
    const stream = await phone('GET', '/stream', null, (v) => { if (v.type === 'view') seen = v; });
    answer = hook();
    for (let i = 0; i < 60 && !seen?.approvals.length; i++) await wait(100);
    assert.equal(seen.approvals[0].subject, 'npm test');
    assert.equal(await phone('POST', '/answer', { id: seen.approvals[0].id, decision: 'allow' }), 200);
    assert.match((await answer).out, /"behavior":"allow"/);
    stream.destroy();
    console.log('ok  approved from a phone');

    const qr = require('qrcode-generator')(0, 'M');
    qr.addData(`agentapproval:pair?${'x'.repeat(210)}`); qr.make();
    const rows = Array.from({ length: qr.getModuleCount() }, (_, y) => Array.from({ length: qr.getModuleCount() }, (_u, x) => (qr.isDark(y, x) ? '1' : '0')).join(''));
    const card = (p) => js(`view = { ...view, phone: { pairing: ${JSON.stringify({ until: Date.now() + 3e5, ...p })} } }; draw()`);
    await card({ state: 'scan', rows, public: true });
    await shows('7-connect-a-phone', 'Connect a phone', 'set it to Private');
    await card({ state: 'confirm', name: 'Pixel 9', code: '482915' });
    await shows('8-let-phone-in', 'Let this phone in?', '482 915');
    record('tool_result', { toolCallId: '1', success: true });
    record('tool_call', { toolCallId: '2', toolName: 'execute_shell', args: { command: 'npm run build' } });
    record('pending_interaction', { toolCallId: '2', interactionType: 'tool_approval' });
    await shows('6-in-kiro', 'Answer this one in Kiro', 'npm run build');
    record('turn_end', { stopReason: 'end_turn' });
    await shows('5-finished', 'Kiro finished its turn', '1 file changed, 3 approvals');
    await onScreen.expect('visible', 'the turn just finished');
    await onScreen.expect('hidden', 'idle again', 20);
    answer = hook();
    await onScreen.expect('visible', 'an approval while hidden');
    await shows('3-approval-while-idle', 'npm test');
    await press('Approve');
    assert.match((await answer).out, /"behavior":"allow"/);
    await onScreen.expect('hidden', 'answered, and Kiro is idle', 20);
    record('turn_start');
    await onScreen.expect('visible', 'the next message');
    await shows('9-new-version-again', 'Version 99.0.0 is available');
    await js(`document.querySelector('[aria-label="Close until the next version"]').click()`);
    for (let i = 0; i < 30 && (await js('root.innerText')).includes('99.0.0'); i++) await wait(100);
    assert.ok(!(await js('root.innerText')).includes('99.0.0'), 'the notice closes');
    assert.equal(JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8')).skipVersion, '99.0.0');
    assert.equal(asked, 1);
    console.log('ok  the version notice closes and stays closed');
    record('turn_end', { stopReason: 'cancelled' });
    await onScreen.expect('hidden', 'the turn was cancelled');
    assert.deepEqual(thrown, []);
    onScreen.stop();

    child.kill();
    await new Promise((r) => { child.on('close', r); setTimeout(r, 5000); });
    assert.deepEqual(await hook(), { code: 0, out: '' });
    console.log('ok  closed widget gives no answer');
    console.log(`All good on ${process.platform} ${process.arch}${packaged ? ' (packaged app)' : ''}.`);
    process.exit(0);
  } catch (e) {
    console.error(e, errors);
    onScreen.stop();
    child.kill();
    process.exit(1);
  }
})();
