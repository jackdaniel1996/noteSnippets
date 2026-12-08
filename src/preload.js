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
  create: (section, folderRel, doc, opts) => call('store:create', section, folderRel, doc, opts),
  protect: (rel) => call('store:protect', rel),
  unprotect: (rel) => call('store:unprotect', rel),

  vault: {
    status: () => call('vault:status'),
    setup: (password) => call('vault:setup', password),
    unlock: (password) => call('vault:unlock', password),
    lock: () => call('vault:lock'),
    changePassword: (oldPw, newPw) => call('vault:changePassword', oldPw, newPw),
    onAutoLock: (fn) => ipcRenderer.on('vault:autoLock', () => fn()),
  },
  createFolder: (section, parentRel, name) => call('store:createFolder', section, parentRel, name),
  renameFolder: (section, rel, name) => call('store:renameFolder', section, rel, name),
  move: (section, rel, target) => call('store:move', section, rel, target),
  remove: (section, rel) => call('store:remove', section, rel),
  reveal: (section, rel) => call('store:reveal', section, rel),

  ts: {
    months: () => call('ts:months'),
    read: (month) => call('ts:read', month),
    save: (month, entries) => call('ts:save', month, entries),
    range: (from, to) => call('ts:range', from, to),
    saveRange: (from, to, entries) => call('ts:saveRange', from, to, entries),
    exportPdfRange: (from, to) => call('ts:exportPdfRange', from, to),
    suggestions: () => call('ts:suggestions'),
    getSettings: () => call('ts:getSettings'),
    setSettings: (patch) => call('ts:setSettings', patch),
    exportOds: (month) => call('ts:exportOds', month),
    exportPdf: (month) => call('ts:exportPdf', month),
    openExport: (mode) => call('ts:openExport', mode),
    import: () => call('ts:import'),
  },

  onedrive: {
    status: () => call('onedrive:status'),
    reveal: (rel) => call('onedrive:reveal', rel),
  },

  backup: {
    status: () => call('backup:status'),
    now: () => call('backup:now'),
    restore: (name) => call('backup:restore', name),
    openDir: () => call('backup:openDir'),
    chooseDir: () => call('backup:chooseDir'),
    onDone: (fn) => ipcRenderer.on('backup:done', (_e, res) => fn(res)),
  },

  copy: (text) => call('clipboard:write', text),
  openExternal: (url) => call('shell:openExternal', url),

  onDataChanged: (fn) => ipcRenderer.on('data:changed', () => fn()),
  onClosing: (fn) => ipcRenderer.on('app:closing', () => fn()),
  readyToClose: () => ipcRenderer.send('app:readyToClose'),
});
