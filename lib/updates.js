// Looks for a newer version on the project's public GitHub Releases page.
// It only reads the list: nothing is downloaded or installed by itself.
const REPO = 'muhammadamir786/agent-approval-widget';
const LIST = `https://api.github.com/repos/${REPO}/releases?per_page=10`;
const DAY = 24 * 60 * 60 * 1000;
const RETRY = 30 * 60 * 1000;
const MAX = 2 * 1024 * 1024;

const parts = (v) => (/^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(v) ? v.split('.').map(Number) : null);
function newer(a, b) {
  const x = parts(a), y = parts(b);
  if (!x || !y) return false;
  const i = x.findIndex((n, at) => n !== y[at]);
  return i >= 0 && x[i] > y[i];
}

// The newest version with a finished download for this kind of computer, or ''.
function newest(list, platform = process.platform) {
  const file = platform === 'darwin' ? /\.dmg$/i : /\.exe$/i;
  let best = '';
  for (const r of Array.isArray(list) ? list : []) {
    const v = typeof r?.tag_name === 'string' ? r.tag_name.replace(/^v/, '') : '';
    if (!parts(v) || r.draft || !Array.isArray(r.assets)) continue;
    if (!r.assets.some((a) => file.test(a?.name) && a.state === 'uploaded')) continue;
    if (!best || newer(v, best)) best = v;
  }
  return best;
}

// Built here from a checked version number, never taken from the reply.
const page = (v) => `https://github.com/${REPO}/releases/tag/v${v}`;

class Updates {
  constructor({ current, fetch, url = LIST, onFound, platform }) {
    Object.assign(this, { current, fetch, url, onFound, platform, found: '', timer: null, on: false });
  }

  start() { if (!this.on) { this.on = true; this.run(); } }
  stop() { this.on = false; clearTimeout(this.timer); this.found = ''; }

  async run() {
    const ok = await this.check();
    if (!this.on) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.run(), ok ? DAY : RETRY);
    this.timer.unref?.();
  }

  // Never fails: with no connection or a strange reply it just tries again later.
  async check() {
    try {
      const res = await this.fetch(this.url, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'agent-approval-widget' },
        credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(20000),
      });
      if (!res.ok) return false;
      const text = await res.text();
      if (text.length > MAX) return false;
      const v = newest(JSON.parse(text), this.platform);
      if (!this.on) return true;
      const found = newer(v, this.current) ? v : '';
      if (found !== this.found) { this.found = found; this.onFound(found); }
      return true;
    } catch { return false; }
  }
}

module.exports = { Updates, newer, newest, page };
