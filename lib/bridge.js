// Receives approval requests from the Kiro hook. This PC only, with a secret token.
// There is deliberately no way to approve anything over HTTP: only the
// widget window can, so the agent cannot approve its own requests.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const LIMIT = 20e6;

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > LIMIT) { reject(new Error('too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        const v = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!v || typeof v !== 'object') throw new Error('not an object');
        resolve(v);
      } catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}

// What the hook prints. Kiro reads an empty reply as "no answer" and asks by itself.
function reply(status) {
  if (status !== 'allow' && status !== 'deny') return '';
  const decision = { behavior: status };
  if (status === 'deny') decision.message = 'The user denied this action in Agent Approval Widget.';
  return JSON.stringify({ hookSpecificOutput: { decision } });
}

// Settings for curl. No proxy, and no output on an error reply.
const curlSettings = (port, token) => [
  `url = "http://127.0.0.1:${port}/approval"`, 'data-binary = "@-"', `header = "X-Token: ${token}"`,
  'header = "Content-Type: application/json"', 'header = "Expect:"', 'noproxy = "*"',
  'connect-timeout = 3', 'max-time = 3580', 'silent', 'fail', '',
].join('\n');

function startBridge(store, home) {
  const token = crypto.randomBytes(24).toString('hex');
  const want = Buffer.from(token);
  const send = (res, code, body) => {
    if (res.writableEnded || res.destroyed) return;
    res.writeHead(code, { 'Content-Type': 'application/json' });
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
  };
  const server = http.createServer(async (req, res) => {
    const got = Buffer.from(String(req.headers['x-token'] || ''));
    if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return send(res, 401, { error: 'bad token' });
    if (req.method !== 'POST') return send(res, 405, { error: 'POST only' });
    try {
      const p = await readJson(req);
      if (req.url === '/approval') {
        const id = store.request(p, (status) => send(res, 200, reply(status)));
        res.on('close', () => { if (id) store.finish(id, 'cancelled'); });
        return;
      }
      send(res, 404, { error: 'not found' });
    } catch (e) { send(res, 400, { error: String(e.message) }); }
  });
  server.requestTimeout = 0;
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const file = path.join(home, 'hook.curl');
      fs.rmSync(file, { force: true }); // so the private mode below always applies
      fs.writeFileSync(file, curlSettings(server.address().port, token), { mode: 0o600 });
      resolve({
        port: server.address().port,
        token,
        close() {
          try { if (fs.readFileSync(file, 'utf8').includes(token)) fs.unlinkSync(file); } catch { /* already gone */ }
          server.closeAllConnections();
          server.close();
        },
      });
    });
  });
}

module.exports = { startBridge };
