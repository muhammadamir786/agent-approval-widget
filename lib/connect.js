// Connects the widget to every Kiro project through one hook file in the home folder.
const fs = require('fs');
const os = require('os');
const path = require('path');

const FILE = 'agent-approval-widget.json';

function hookConfig(home) {
  // Kiro runs this with cmd on Windows and sh on a Mac, and curl comes with both.
  // curl sends the request to the widget and prints the widget's answer.
  // "|| exit 0" matters: some exit codes mean something to Kiro (2 is "deny"), so
  // a widget that is closed or gone must always look like "no answer".
  const settings = path.join(home, 'hook.curl').replace(/\\/g, '/');
  const quoted = process.platform === 'win32' ? settings : settings.replace(/(["$`\\])/g, '\\$1');
  const command = `curl -q -K "${quoted}" || exit 0`;
  return { version: 'v1', hooks: [{ name: 'agent-approval-widget approvals', trigger: 'PermissionRequest', timeout: 3600, action: { type: 'command', command } }] };
}

const globalHook = (kiro = path.join(os.homedir(), '.kiro')) => path.join(kiro, 'hooks', FILE);

function connect(home, kiro) {
  const file = globalHook(kiro);
  const text = `${JSON.stringify(hookConfig(home), null, 2)}\n`;
  let old = '';
  try { old = fs.readFileSync(file, 'utf8'); } catch { /* not there yet */ }
  if (old !== text) { // leave it alone when unchanged, so Kiro does not reload
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  return file;
}
const disconnect = (kiro) => fs.rmSync(globalHook(kiro), { force: true });

// The first version put a file in each project. With the shared one, Kiro would ask twice.
const removeFromProject = (dir) => fs.rmSync(path.join(dir, '.kiro', 'hooks', FILE), { force: true });

module.exports = { connect, disconnect, removeFromProject, globalHook, hookConfig };
