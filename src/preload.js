'use strict';
const { contextBridge, ipcRenderer } = require('electron');

async function call(channel, ...args) {
  const res = await ipcRenderer.invoke(channel, ...args);
  if (!res.ok) throw new Error(res.error);
  return res.value;
}

contextBridge.exposeInMainWorld('api', {
  getSettings: () => call('settings:get'),
  setTheme: (theme) => call('settings:setTheme', theme),
  chooseDataDir: () => call('settings:chooseDataDir'),
  openDataDir: () => call('settings:openDataDir'),

  tree: (section) => call('store:tree', section),
  read: (section, rel) => call('store:read', section, rel),
  save: (section, rel, doc) => call('store:save', section, rel, doc),
  create: (section, folderRel, doc) => call('store:create', section, folderRel, doc),
  createFolder: (section, parentRel, name) => call('store:createFolder', section, parentRel, name),
  renameFolder: (section, rel, name) => call('store:renameFolder', section, rel, name),
  move: (section, rel, target) => call('store:move', section, rel, target),
  remove: (section, rel) => call('store:remove', section, rel),
  reveal: (section, rel) => call('store:reveal', section, rel),

  copy: (text) => call('clipboard:write', text),
  openExternal: (url) => call('shell:openExternal', url),

  onDataChanged: (fn) => ipcRenderer.on('data:changed', () => fn()),
  onClosing: (fn) => ipcRenderer.on('app:closing', () => fn()),
  readyToClose: () => ipcRenderer.send('app:readyToClose'),
});
