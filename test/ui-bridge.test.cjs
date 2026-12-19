'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const file = name => fs.readFileSync(path.join(__dirname, '..', 'app', name), 'utf8');
test('the page and public preload are local and narrowly scoped', async () => {
  const calls = [];
  let world;
  vm.runInNewContext(file('preload.cjs'), {
    require: id => {
      assert.equal(id, 'electron');
      return {
        contextBridge: { exposeInMainWorld(scope, api) { assert.equal(scope, 'turnlight'); world = api; } },
        ipcRenderer: {
          invoke: (...args) => { calls.push(args); },
          on: (channel, deliver) => { calls.push(channel); deliver({ private: true }, 'public'); },
          removeListener: channel => { calls.push(channel); },
        },
      };
    },
  });
  assert.deepEqual(Object.keys(world).sort(), ['onBoard', 'onSettings', 'read', 'setFullscreen', 'setNotifications'].sort());
  assert.throws(() => world.onBoard({}), /Expected a listener/);
  const cancel = world.onBoard((...args) => assert.deepEqual(args, ['public']));
  cancel();
  world.setFullscreen(true);
  world.setNotifications(false);
  assert.equal(calls[0], 'turnlight:board');
  assert.equal(calls[1], 'turnlight:board');
  assert.equal(calls[2][0], 'turnlight:fullscreen');
  assert.equal(calls[2][1], true);
  assert.equal(calls[3][0], 'turnlight:notifications');
  assert.match(file('index.html'), /connect-src 'none'/);
  assert.match(file('index.html'), /default-src 'none'/);
  assert.doesNotMatch(file('index.html'), /https?:\/\//);
});


test('notification policy is generic, demo-safe, transition-only and replay-resistant', () => {
  const { createNoticePolicy } = require('../app/toasts.cjs');
  const notices = createNoticePolicy();
  const sample = [
    { id: 'a', state: 'attention', project: 'example-private-project', action: 'example-private-action' },
    { id: 'b', state: 'ended' }, { id: 'c', state: 'ended' }, { id: 'c', state: 'ended' },
    { id: 'd', state: 'failed' }, { id: 'e', state: 'stale' }, { id: 'f', state: 'interrupted' },
  ];
  assert.deepEqual(notices(undefined, { enabled: true }), []);
  assert.deepEqual(notices(sample, { enabled: true, demo: true }), []);
  assert.deepEqual(notices(sample, { enabled: false }), []);
  assert.deepEqual(notices(sample, { enabled: true }), [
    { title: 'Turnlight', body: 'An agent needs your attention.', silent: true },
    { title: 'Turnlight', body: 'An agent turn ended.', silent: true },
  ]);
  assert.deepEqual(notices(sample, { enabled: true }), []);
  assert.equal(notices([{ id: 'new-end', state: 'ended' }], { enabled: true }).length, 1);
});

test('the Electron controller toggles F11, exits on Escape and ignores repeats', async () => {
  const { EventEmitter, once } = require('node:events');
  const { pathToFileURL } = require('node:url');
  const uiReady = new EventEmitter();
  const electronApp = new EventEmitter();
  let created;
  let passed;
  electronApp.setName = electronApp.setAppUserModelId = () => {};
  electronApp.commandLine = { appendSwitch() {} };
  electronApp.requestSingleInstanceLock = () => true;
  electronApp.whenReady = () => Promise.resolve();
  electronApp.exit = code => { throw new Error('unexpected exit ' + code); };
  class Window extends EventEmitter {
    constructor() {
      super();
      created = this;
      this.webContents = new EventEmitter();
      this.webContents.setWindowOpenHandler = () => {};
      this.webContents.isDestroyed = () => false;
      this.webContents.send = () => {};
      this.fullscreen = false;
    }
    async loadFile(filename) { this.webContents.mainFrame = { url: pathToFileURL(filename).href }; }
    isFullScreen() { return this.fullscreen; }
    setFullScreen(value) { this.fullscreen = value; }
    isDestroyed() { return false; }
  }
  const ipc = new Map();
  const ready = once(uiReady, 'ready');
  vm.runInNewContext(file('main.cjs'), {
    __dirname: path.join(__dirname, '..', 'app'),
    process: { argv: ['electron'] },
    console,
    setInterval() { uiReady.emit('ready'); return 0; }, clearInterval() {},
    require(id) {
      if (id === 'electron') {
        const service = new EventEmitter();
        service.setPermissionRequestHandler = () => {};
        service.setPermissionCheckHandler = () => {};
        service.webRequest = { onBeforeRequest() {} };
        return {
          app: electronApp,
          BrowserWindow: Window,
          ipcMain: { handle(name, operation) { ipc.set(name, operation); } },
          Notification: { isSupported: () => true },
          session: { fromPartition: () => service },
        };
      }
      if (id === '../core/events.cjs') return { readEvents: async () => [] };
      if (id === '../core/status.cjs') return { deriveBoard: () => ({ sessions: [] }) };
      if (id === './toasts.cjs') return { createNoticePolicy: () => () => [] };
      return require(id);
    },
  });
  await ready;
  function keyboard(key, isAutoRepeat = false) {
    passed = false;
    created.webContents.emit('before-input-event',
      { preventDefault: () => { passed = true; } }, { key, type: 'keyDown', isAutoRepeat });
    return passed;
  }
  assert.equal(keyboard('F11'), true);
  assert.equal(created.isFullScreen(), true);
  assert.equal(keyboard('F11', true), false);
  assert.equal(created.isFullScreen(), true);
  assert.equal(keyboard('Escape'), true);
  assert.equal(created.isFullScreen(), false);
  assert.equal(keyboard('Escape'), false);
  const exactFrame = { sender:created.webContents, senderFrame:created.webContents.mainFrame };
  assert.equal(ipc.get('turnlight:fullscreen')(exactFrame, true).fullscreen, true);
  assert.throws(() => ipc.get('turnlight:fullscreen')({ ...exactFrame, senderFrame:{ ...exactFrame.senderFrame } }, false), /Unexpected/);
  assert.throws(() => ipc.get('turnlight:fullscreen')(exactFrame, 'true'), /Invalid/);
});

test('board text and state badges retain at least 4.5:1 contrast in both palettes', () => {
  const palettes = [...file('styles.css').matchAll(/:root\s*\{([^}]+)\}/g)].slice(0, 2)
    .map(match => Object.fromEntries([...match[1].matchAll(/--([\w-]+):#([0-9a-f]{6})/g)].map(entry => [entry[1], entry[2]])));
  assert.equal(palettes.length, 2);
  const luminance = hex => hex.match(/../g)
    .map(channel => parseInt(channel, 16) / 255)
    .map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
    .reduce((sum, value, index) => sum + value * [0.2126,0.7152,0.0722][index], 0);
  for (const palette of palettes) {
    const pairs = [['ink','bg'],['muted','sheet'],['accent','bg'],
      ...['running','attention','ended','stale','interrupted','failed'].map(mode => [mode, mode + '-bg'])];
    for (const [foreground, background] of pairs) {
      const a = luminance(palette[foreground]), b = luminance(palette[background]);
      const ratio = (Math.max(a,b) + 0.05) / (Math.min(a,b) + 0.05);
      assert(ratio >= 4.5, foreground + ' on ' + background + ': ' + ratio);
    }
  }
});
