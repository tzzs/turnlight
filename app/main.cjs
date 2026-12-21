'use strict';
const { app, BrowserWindow, Notification, ipcMain, session } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { readEvents } = require('../core/events.cjs');
const { deriveBoard, notificationTransitions } = require('../core/status.cjs');
const { createNoticePolicy } = require('./toasts.cjs');

const args = process.argv.slice(1);
const arg = name => args.find(value => value.startsWith(name + '='))?.slice(name.length + 1);
const demo = args.includes('--demo');
const smoke = args.includes('--smoke') && !app.isPackaged;
const isolatedData = arg('--user-data-dir');
const eventsDir = smoke ? arg('--events-dir') : undefined;
const intervalMs = 2000;

let window;
let notifications = !demo && !smoke;
let previous = null;
let board = null;
let timer = null;
let refreshing = false;
let closing = false;
const liveToasts = new Set();
const chooseNotices = createNoticePolicy();
const localFiles = new Set(['index.html', 'renderer.js', 'styles.css'].map(name => pathToFileURL(path.join(__dirname, name)).href));
const home = pathToFileURL(path.join(__dirname, 'index.html')).href;
const states = new Set(['running', 'attention', 'ended', 'stale', 'interrupted', 'failed']);

function settingState() {
  return { notifications, notificationsAvailable: !demo && !smoke && Notification.isSupported(), fullscreen: window?.isFullScreen() ?? false };
}
function send(channel, data) {
  if (!closing && window && !window.isDestroyed() && !window.webContents.isDestroyed()) {
    window.webContents.send(channel, data);
  }
}
function outboundBoard(value) {
  const rows = Array.isArray(value?.sessions) ? value.sessions : [];
  const counts = { running: 0, attention: 0, ended: 0, stale: 0 };
  const sessions = rows.slice(0, 100).filter(row => row && states.has(row.state)).map(row => {
    const counter = row.state === 'failed' || row.state === 'interrupted' ? 'ended' : row.state;
    counts[counter]++;
    const text = (value, limit) => typeof value === 'string' ? value.replace(/[\r\n\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ').trim().slice(0, limit) : '';
    return {
      source: text(row.source, 40),
      project: text(row.project, 84),
      state: row.state,
      action: text(row.action, 110),
      lastAt: Number.isFinite(row.lastAt) ? row.lastAt : null,
    };
  });
  return { now: Number.isFinite(value?.now) ? value.now : Date.now(), demo, counts, sessions, feed: value?.feed === 'ready' ? 'ready' : 'empty' };
}
function notify(transitions) {
  if (!notifications || !Notification.isSupported() || closing || demo || smoke || !Array.isArray(transitions)) return;
  for (const options of chooseNotices(transitions, { enabled: true })) {
    const notification = new Notification(options);
    liveToasts.add(notification);
    const release = () => liveToasts.delete(notification);
    notification.once('close', release);
    notification.once('failed', release);
    notification.once('click', () => {
      release();
      if (window && !window.isDestroyed()) { window.restore(); window.show(); window.focus(); }
    });
    notification.show();
  }
}
async function refresh() {
  if (refreshing || closing) return;
  refreshing = true;
  try {
    const now = Date.now();
    const events = demo ? [] : await readEvents({ ...(eventsDir ? { dir: eventsDir } : {}), now, limit: 1000 });
    if (closing) return;
    const next = deriveBoard(events, { now, demo });
    board = { ...outboundBoard(next), unavailable: false };
    if (previous) {
      try { notify(notificationTransitions(previous, next)); } catch {}
    }
    previous = next;
  } catch {
    // Never replay or infer transitions over a read interruption; keep no old telemetry on screen.
    previous = null;
    board = { ...outboundBoard(null), unavailable: true };
  } finally {
    refreshing = false;
    send('turnlight:board', board);
  }
}
function registerIPC() {
  const handle = (name, operation) => ipcMain.handle('turnlight:' + name, (event, ...values) => {
    if (!window || window.isDestroyed() || event.sender !== window.webContents ||
      event.senderFrame !== window.webContents.mainFrame || event.senderFrame?.url !== home) {
      throw new Error('Unexpected Turnlight IPC sender');
    }
    return operation(...values);
  });
  handle('read', () => ({ board, settings: settingState() }));
  handle('fullscreen', enabled => {
    if (typeof enabled !== 'boolean') throw new TypeError('Invalid fullscreen setting');
    window.setFullScreen(enabled);
    return settingState();
  });
  handle('notifications', enabled => {
    if (typeof enabled !== 'boolean') throw new TypeError('Invalid notification setting');
    notifications = settingState().notificationsAvailable && enabled;
    return settingState();
  });
}
function makeWindow() {
  const local = session.fromPartition('persist:turnlight');
  local.on('will-download', event => event.preventDefault());
  local.setPermissionRequestHandler((_contents, _permission, done) => done(false));
  local.setPermissionCheckHandler(() => false);
  local.webRequest.onBeforeRequest((details, done) => done({ cancel: !localFiles.has(details.url) }));
  window = new BrowserWindow({
    width: 1190, height: 790, minWidth: 390, minHeight: 420,
    backgroundColor: '#101a22', title: 'Turnlight', autoHideMenuBar: true,
    show: !smoke,
    webPreferences: {
      session: local,
      preload: path.join(__dirname, 'preload.cjs'),
      sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true,
      devTools: false, backgroundThrottling: !smoke,
    },
  });
  const deny = event => event.preventDefault();
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', deny);
  window.webContents.on('will-frame-navigate', deny);
  window.webContents.on('will-redirect', deny);
  window.webContents.on('will-attach-webview', deny);
  window.on('enter-full-screen', () => send('turnlight:settings', settingState()));
  window.on('leave-full-screen', () => send('turnlight:settings', settingState()));
  window.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || input.isAutoRepeat) return;
    if (input.key === 'F11') {
      event.preventDefault();
      window.setFullScreen(!window.isFullScreen());
    } else if (input.key === 'Escape' && window.isFullScreen()) {
      event.preventDefault();
      window.setFullScreen(false);
    }
  });
  registerIPC();
  return window.loadFile(path.join(__dirname, 'index.html'));
}

app.setName('Turnlight');
app.setAppUserModelId('dev.turnlight.desktop');
app.commandLine.appendSwitch('disable-background-networking');
if (isolatedData && path.isAbsolute(isolatedData)) app.setPath('userData', path.resolve(isolatedData));
if (smoke && (!demo && !path.isAbsolute(eventsDir ?? '') || !path.isAbsolute(isolatedData ?? ''))) {
  // Never run hidden smoke against a real profile or event source.
  app.exit(2);
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!smoke && window && !window.isDestroyed()) {
      if (window.isMinimized()) window.restore();
      window.show();
      window.focus();
    }
  });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', () => {
    closing = true;
    clearInterval(timer);
    for (const notification of liveToasts) notification.close();
  });
  app.whenReady().then(async () => {
    await makeWindow();
    await refresh();
    timer = setInterval(refresh, intervalMs);
    if (smoke) {
      try {
        await require('../scripts/smoke-window.cjs').inspect(window, { out: arg('--smoke-out'), demo });
        app.quit();
      } catch (error) {
        console.error(error instanceof Error ? error.message : 'Turnlight smoke failed');
        app.exit(1);
      }
    }
  }).catch(() => {
    console.error('Turnlight could not start its local window.');
    app.exit(1);
  });
}
