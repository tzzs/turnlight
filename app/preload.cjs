'use strict';
const { contextBridge, ipcRenderer } = require('electron');
function subscribe(channel, listener) {
  if (typeof listener !== 'function') throw new TypeError('Expected a listener');
  const deliver = (_event, value) => listener(value);
  ipcRenderer.on(channel, deliver);
  return () => ipcRenderer.removeListener(channel, deliver);
}
contextBridge.exposeInMainWorld('turnlight', Object.freeze({
  read: () => ipcRenderer.invoke('turnlight:read'),
  onBoard: listener => subscribe('turnlight:board', listener),
  onSettings: listener => subscribe('turnlight:settings', listener),
  setFullscreen: enabled => ipcRenderer.invoke('turnlight:fullscreen', enabled),
  setNotifications: enabled => ipcRenderer.invoke('turnlight:notifications', enabled),
}));
