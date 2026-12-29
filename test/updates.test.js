const test = require('node:test');
const assert = require('node:assert');
const { Updates, newer, newest, page } = require('../lib/updates');

const release = (tag, more = {}) => ({ tag_name: tag, draft: false, prerelease: true, assets: [{ name: 'Setup.exe', state: 'uploaded' }], ...more });
const reply = (body, ok = true) => async () => ({ ok, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });
async function check(fetch, current = '0.4.2') {
  const seen = [];
  const u = new Updates({ current, fetch, platform: 'win32', onFound: (v) => seen.push(v) });
  u.on = true;
  return { ok: await u.check(), found: u.found, seen, u };
}

test('compares versions as numbers', () => {
  assert.equal(newer('0.4.10', '0.4.9'), true);
  assert.equal(newer('1.0.0', '0.99.99'), true);
  for (const [a, b] of [['0.4.2', '0.4.2'], ['0.4.1', '0.4.2'], ['', '0.4.2'], ['0.5', '0.4.2'], ['9.9.9-beta', '0.4.2']]) assert.equal(newer(a, b), false, a);
});

test('finds the newest one you can really download', () => {
  const list = [
    release('v0.4.3'), release('v0.4.10'), release('v0.9.0', { draft: true }), release('v0.8.0', { assets: [] }),
    release('v0.7.0', { assets: [{ name: 'Setup.exe', state: 'starter' }] }), release('v0.6.0', { assets: [{ name: 'phone.apk', state: 'uploaded' }] }),
    release('nightly'), release('v1.0.0/../../evil'), { tag_name: 5 }, null,
  ];
  assert.equal(newest(list, 'win32'), '0.4.10');
  assert.equal(newest(list, 'darwin'), ''); // no Mac download, so no notice there
  assert.equal(page('0.4.10'), 'https://github.com/muhammadamir786/agent-approval-widget/releases/tag/v0.4.10');
});

test('tells you once, and not about the version you have', async () => {
  const a = await check(reply([release('v0.5.0')]));
  assert.deepEqual([a.ok, a.found, a.seen], [true, '0.5.0', ['0.5.0']]);
  await a.u.check();
  assert.deepEqual(a.seen, ['0.5.0']);
  assert.deepEqual((await check(reply([release('v0.4.2'), release('v0.4.1')]))).seen, []);
});

test('no connection, errors and strange replies are ignored', async () => {
  for (const f of [async () => { throw new Error('offline'); }, reply([], false), reply('<html>sign in to this Wi-Fi</html>'), reply('x'.repeat(3e6))]) {
    const r = await check(f);
    assert.deepEqual([r.ok, r.found, r.seen], [false, '', []]);
  }
  for (const body of [{}, null, [], 'null', [[]]]) assert.deepEqual((await check(reply(body))).seen, []);
});

test('sends nothing about you, and turning it off stops it', async () => {
  let sent;
  const r = await check(async (url, o) => { sent = { url, headers: o.headers, body: o.body, credentials: o.credentials }; return { ok: true, text: async () => '[]' }; });
  assert.equal(r.ok, true);
  assert.deepEqual(sent, { url: 'https://api.github.com/repos/muhammadamir786/agent-approval-widget/releases?per_page=10', headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'agent-approval-widget' }, body: undefined, credentials: 'omit' });
  const seen = [];
  const u = new Updates({ current: '0.4.2', platform: 'win32', fetch: reply([release('v0.5.0')]), onFound: (v) => seen.push(v) });
  u.start(); u.stop(); // turned off while the reply is on its way
  await new Promise((done) => setTimeout(done, 20));
  assert.deepEqual([seen, u.found], [[], '']);
});
