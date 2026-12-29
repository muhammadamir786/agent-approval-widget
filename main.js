const { app, BrowserWindow, Tray, Menu, dialog, shell, ipcMain, screen, nativeImage } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Store } = require('./lib/store');
const { startBridge } = require('./lib/bridge');
const { connect, disconnect, removeFromProject } = require('./lib/connect');
const { sessionWatcher } = require('./lib/sessions');
const { kiroLog } = require('./lib/kiroLog');
const { Phone } = require('./lib/phone');
const { Visibility } = require('./lib/visibility');

const HOME = process.env.AGENT_APPROVAL_HOME || path.join(os.homedir(), '.agent-approval-widget');
const KIRO = process.env.AGENT_APPROVAL_KIRO || path.join(os.homedir(), '.kiro');
const CONFIG = path.join(HOME, 'config.json');
const WIDTH = 360;
const MAC = process.platform === 'darwin';
const GAP = 12;

fs.mkdirSync(HOME, { recursive: true, mode: 0o700 });
app.setPath('userData', path.join(HOME, 'electron'));

let config = { connected: true, muted: false, spot: null };
try { config = { ...config, ...JSON.parse(fs.readFileSync(CONFIG, 'utf8')) }; } catch { /* first run */ }
const save = () => fs.writeFileSync(CONFIG, JSON.stringify(config, null, 2));

const store = new Store();
const phone = new Phone(store, HOME, { port: Number(process.env.AGENT_APPROVAL_PHONE_PORT) || undefined });
const visibility = new Visibility();
let win, tray, bridge;
let ready = false, showing = null;
let height = 80;

// The widget hangs from its bottom edge in the lower half of the screen, so it
// grows upwards there, and from its top edge in the upper half.
function place() {
  const spot = config.spot || {};
  const area = screen.getDisplayNearestPoint({ x: spot.x ?? 1e6, y: spot.y ?? 1e6 }).workArea;
  const home = config.spot ? area : screen.getPrimaryDisplay().workArea;
  const h = Math.min(height, home.height - GAP * 2);
  const x = config.spot ? spot.x : home.x + home.width - WIDTH - GAP;
  const y = !config.spot ? home.y + home.height - h - GAP : spot.fromBottom ? spot.y - h : spot.y;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(v, hi));
  win.setBounds({
    width: WIDTH, height: h,
    x: Math.round(clamp(x, home.x, home.x + home.width - WIDTH)),
    y: Math.round(clamp(y, home.y, home.y + home.height - h)),
  });
}

function remember() {
  const b = win.getBounds();
  const area = screen.getDisplayMatching(b).workArea;
  const fromBottom = b.y + b.height / 2 > area.y + area.height / 2;
  config.spot = { x: b.x, y: fromBottom ? b.y + b.height : b.y, fromBottom };
  save();
}

let sent = '';
function push(force) {
  if (!win || win.isDestroyed()) return;
  const view = { ...store.view(), muted: config.muted, connected: config.connected, phone: phone.view() };
  const text = JSON.stringify(view);
  if (text !== sent || force === true) {
    sent = text;
    win.webContents.send('view', view);
  }
  const change = visibility.next(view);
  if (change === 'show') show();
  else if (change === 'hide') hide();
}

// Never takes the keyboard from what you are doing. The short wait lets the
// window draw its new contents first.
function show() {
  if (!ready || win.isVisible() || showing) return;
  showing = setTimeout(() => { showing = null; if (win.isDestroyed()) return; place(); win.showInactive(); }, 60);
}
function hide() {
  clearTimeout(showing);
  showing = null;
  if (win.isVisible()) win.hide();
}

// Showing and hiding it yourself, from the tray.
function open() { visibility.open(store.view()); show(); }
function toggle() { if (win.isVisible()) { visibility.close(); hide(); } else open(); }

function createWindow() {
  win = new BrowserWindow({
    width: WIDTH, height, show: false, frame: false, transparent: true, resizable: false, maximizable: false,
    minimizable: false, fullscreenable: false, skipTaskbar: true, alwaysOnTop: true, hasShadow: false, title: 'Agent Approval Widget',
    ...(MAC && { type: 'panel' }), // a Mac panel can be clicked without switching apps
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true,
      autoplayPolicy: 'no-user-gesture-required', backgroundThrottling: false,
    },
  });
  win.setAlwaysOnTop(true, 'screen-saver');
  if (MAC) win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.loadFile(path.join(__dirname, 'ui', 'index.html'));
  win.on('moved', remember);
  win.once('ready-to-show', () => { ready = true; show(); });
}

function updateMenu() {
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Show or hide the widget', click: toggle },
    { label: 'Move back to the corner', click: () => { config.spot = null; save(); place(); open(); } },
    { type: 'separator' },
    { label: 'Answer Kiro approvals here', type: 'checkbox', checked: config.connected, click: (i) => setConnected(i.checked) },
    { label: 'Connect a phone…', click: connectPhone },
    {
      label: 'Phones', enabled: phone.devices.length > 0,
      submenu: phone.devices.map((d) => ({ label: d.name, submenu: [{ label: 'Remove this phone', click: () => phone.remove(d.id) }] })),
    },
    { label: 'Mute sound', type: 'checkbox', checked: config.muted, click: (i) => { config.muted = i.checked; save(); push(); } },
    ...(app.isPackaged ? [{
      label: MAC ? 'Open at login' : 'Start with Windows', type: 'checkbox', checked: app.getLoginItemSettings().openAtLogin,
      click: (i) => app.setLoginItemSettings({ openAtLogin: i.checked }),
    }] : []),
    { type: 'separator' },
    { label: 'Quit', click: () => app.quit() },
  ]));
}

async function connectPhone() {
  try { await phone.startPairing(); } catch (e) { dialog.showErrorBox('Could not get ready for a phone', e.code === 'EADDRINUSE' ? 'Another program is using the port the widget needs.' : String(e.message)); }
}

function setConnected(on) {
  try { if (on) connect(HOME, KIRO); else disconnect(KIRO); } catch (e) { dialog.showErrorBox('Could not change the Kiro connection', String(e.message)); return; }
  config.connected = on;
  save(); updateMenu(); push();
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (win) open(); });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', () => { bridge?.close(); phone.stop(); });

  app.whenReady().then(async () => {
    if (MAC) app.dock?.hide();
    ipcMain.on('ready', () => push(true));
    ipcMain.on('decide', (_e, id, decision) => store.decide(String(id), decision));
    ipcMain.on('dismiss', (_e, id) => store.dismiss(String(id)));
    ipcMain.on('connect', () => setConnected(true));
    ipcMain.on('network', () => { if (process.platform === 'win32') shell.openExternal('ms-settings:network-status'); });
    ipcMain.on('pair', (_e, ok) => { if (ok === true) phone.confirmPairing(); else phone.cancelPairing(); });
    ipcMain.on('menu', () => tray.popUpContextMenu());
    ipcMain.on('height', (_e, h) => {
      if (!Number.isFinite(h) || h < 20 || Math.ceil(h) === height) return;
      height = Math.ceil(h);
      place();
    });
    store.on('change', () => { push(); phone.push(); });
    let known = '';
    phone.on('change', () => {
      const now = JSON.stringify(phone.devices);
      if (now !== known) { known = now; updateMenu(); }
      push();
    });

    tray = new Tray(nativeImage.createFromPath(path.join(__dirname, 'assets', MAC ? 'trayTemplate.png' : 'tray.png')));
    tray.setToolTip('Agent Approval Widget');
    if (!MAC) tray.on('click', toggle); // on a Mac a click opens the menu
    updateMenu();
    createWindow();
    screen.on('display-removed', place);
    screen.on('display-metrics-changed', place);

    try { bridge = await startBridge(store, HOME); } catch (e) { store.setProblem(String(e.message)); }
    for (const dir of config.projects || []) try { removeFromProject(dir); } catch { /* drive not there */ }
    delete config.projects;
    save();
    if (config.connected) setConnected(true);

    if (phone.devices.length) phone.start().catch((e) => store.setProblem(`Phones cannot connect: ${e.message}`));

    const log = kiroLog(process.env.AGENT_APPROVAL_LOGS || undefined);
    const sessions = sessionWatcher(path.join(KIRO, 'sessions'));
    const look = () => {
      try { store.setLog(log()); store.setSessions(sessions()); store.tick(); push(); phone.push(); } catch (e) { console.error(e); }
    };
    look();
    setInterval(look, 1000);
  });
}
