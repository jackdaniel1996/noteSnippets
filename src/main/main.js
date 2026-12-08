'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, Menu, nativeTheme, clipboard, session, powerMonitor } = require('electron');
const fs = require('fs');
const path = require('path');
const settings = require('./settings');
const { Store } = require('./store');
const { Vault } = require('./vault');
const { Backups } = require('./backup');
const { checkStatus: checkOneDrive } = require('./onedrive');
const welcome = require('./welcome');
const { Timesheets, monthName, rangeLabel } = require('./timesheet');
const { printPdf } = require('./pdf');

let win = null;
let store = null;
let vault = null;
let backups = null;
let backupTimer = null;
let backupError = null;
let timesheets = null;
let lastExport = null;
let watcher = null;
let watchTimer = null;
let allowClose = false;

// Testmodus: eigener Daten- und Einstellungsordner (siehe test/screenshot.ps1)
if (process.env.NS_DATA_DIR) {
  app.setPath('userData', path.join(process.env.NS_DATA_DIR, 'userData'));
  settings.set({ dataDir: path.join(process.env.NS_DATA_DIR, 'data') });
}

// Nur eine Instanz der App gleichzeitig
if (!process.env.NS_DATA_DIR && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
}

function applyTheme(theme) {
  nativeTheme.themeSource = theme === 'light' ? 'light' : theme === 'system' ? 'system' : 'dark';
}

async function openStore(dataDir) {
  if (vault) vault.lock();
  vault = new Vault(dataDir);
  store = new Store(dataDir, { trash: (p) => shell.trashItem(p), vault });
  const isNew = await store.ensure();
  if (isNew) await welcome.seed(store);
  timesheets = new Timesheets(dataDir);
  await timesheets.ensure();
  backups = new Backups({ dataDir, backupDir: backupDir() });
  startWatcher();
}

// ---------------------------------------------------------------------------
// Lokale Sicherungen (Schutz, falls OneDrive nicht synchronisiert)
// ---------------------------------------------------------------------------
const BACKUP_INTERVAL = 60 * 60 * 1000;

function backupDir() {
  return settings.get().backupDir || path.join(app.getPath('userData'), 'Sicherungen');
}

async function runBackup(reason, force = false) {
  if (!backups) return { skipped: 'Nicht bereit' };
  try {
    const res = await backups.create({ reason, force });
    backupError = null;
    if (res.name && win && !win.isDestroyed()) win.webContents.send('backup:done', res);
    return res;
  } catch (err) {
    backupError = err.message;
    console.error('Sicherung fehlgeschlagen:', err);
    return { error: err.message };
  }
}

function startBackupSchedule() {
  clearInterval(backupTimer);
  // Kurz nach dem Start (damit der Start nicht gebremst wird), danach stündlich
  setTimeout(() => runBackup('Start'), 15000);
  backupTimer = setInterval(() => runBackup('Automatisch'), BACKUP_INTERVAL);
}

/** Speichern-Dialog für Exporte; merkt sich den zuletzt verwendeten Ordner (pro Rechner). */
async function askExportPath(month, ext, label, range = null) {
  // Gleiches Namensschema wie bisher: Stundenzettel_November_2026.ods
  const name = range
    ? `Wochenbericht_${range.from}_bis_${range.to}.${ext}`
    : `Stundenzettel_${monthName(month).replace(' ', '_')}.${ext}`;
  const dir = settings.get().lastExportDir || app.getPath('documents');
  const res = await dialog.showSaveDialog(win, {
    title: range ? `Wochenbericht ${rangeLabel(range.from, range.to)} als ${label} exportieren` : `Stundenzettel ${monthName(month)} als ${label} exportieren`,
    defaultPath: path.join(dir, name),
    filters: [{ name: label, extensions: [ext] }],
  });
  if (res.canceled || !res.filePath) return null;
  settings.set({ lastExportDir: path.dirname(res.filePath) });
  return res.filePath;
}


/** Beobachtet den Datenordner, damit Änderungen von OneDrive (anderer Rechner) sofort erscheinen. */
function startWatcher() {
  if (watcher) {
    watcher.close();
    watcher = null;
  }
  try {
    watcher = fs.watch(store.dataDir, { recursive: true }, (_event, filename) => {
      if (filename && /\.~tmp$/.test(filename)) return;
      clearTimeout(watchTimer);
      watchTimer = setTimeout(() => {
        if (win && !win.isDestroyed()) win.webContents.send('data:changed');
      }, 400);
    });
    watcher.on('error', () => {});
  } catch (err) {
    console.error('Ordnerüberwachung nicht möglich:', err);
  }
}

function createWindow() {
  const s = settings.get();
  const bounds = s.windowBounds || { width: 1320, height: 860 };
  win = new BrowserWindow({
    ...bounds,
    minWidth: 760,
    minHeight: 480,
    show: false,
    title: 'noteSnippets',
    backgroundColor: s.theme === 'light' ? '#f7f7f8' : '#1b1c1f',
    icon: path.join(__dirname, '..', '..', 'build', 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: true,
    },
  });
  if (s.maximized) win.maximize();
  win.once('ready-to-show', () => win.show());
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

  // Links nie im App-Fenster öffnen, sondern im Standardbrowser
  win.webContents.setWindowOpenHandler(({ url }) => {
    openExternalSafe(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    e.preventDefault();
    openExternalSafe(url);
  });

  // Entwicklerwerkzeuge: Strg+Umschalt+I, Neu laden: Strg+R
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown') return;
    if (input.control && input.shift && input.key.toLowerCase() === 'i') {
      win.webContents.toggleDevTools();
      e.preventDefault();
    }
  });

  // Rechtsklick-Menü im Text (Rechtschreibung, Ausschneiden, Kopieren, Einfügen)
  win.webContents.on('context-menu', (_e, params) => {
    const items = [];
    for (const s of params.dictionarySuggestions || []) {
      items.push({ label: s, click: () => win.webContents.replaceMisspelling(s) });
    }
    if (params.misspelledWord) {
      if (!items.length) items.push({ label: 'Keine Vorschläge', enabled: false });
      items.push({
        label: 'Zum Wörterbuch hinzufügen',
        click: () => win.webContents.session.addWordToSpellCheckerDictionary(params.misspelledWord),
      });
      items.push({ type: 'separator' });
    }
    if (params.isEditable) {
      items.push(
        { label: 'Ausschneiden', role: 'cut', enabled: params.editFlags.canCut },
        { label: 'Kopieren', role: 'copy', enabled: params.editFlags.canCopy },
        { label: 'Einfügen', role: 'paste', enabled: params.editFlags.canPaste },
        { label: 'Als reinen Text einfügen', role: 'pasteAndMatchStyle', enabled: params.editFlags.canPaste },
        { type: 'separator' },
        { label: 'Alles auswählen', role: 'selectAll' }
      );
    } else if (params.selectionText) {
      items.push({ label: 'Kopieren', role: 'copy' });
    }
    if (params.linkURL && /^https?:/i.test(params.linkURL)) {
      items.push({ type: 'separator' }, { label: 'Link im Browser öffnen', click: () => openExternalSafe(params.linkURL) });
    }
    if (items.length) Menu.buildFromTemplate(items).popup({ window: win });
  });

  const rememberBounds = () => {
    if (!win.isMaximized() && !win.isMinimized()) settings.set({ windowBounds: win.getBounds() });
  };
  win.on('resize', rememberBounds);
  win.on('move', rememberBounds);

  // Vor dem Schließen ungespeicherte Änderungen sichern lassen
  win.on('close', (e) => {
    settings.set({ maximized: win.isMaximized() });
    if (allowClose) return;
    e.preventDefault();
    win.webContents.send('app:closing');
    setTimeout(() => {
      allowClose = true;
      if (win && !win.isDestroyed()) win.close();
    }, 9000);
  });
  win.on('closed', () => {
    win = null;
  });
}

function openExternalSafe(url) {
  if (/^(https?:|mailto:)/i.test(String(url))) shell.openExternal(url);
}

function registerIpc() {
  const handle = (channel, fn) =>
    ipcMain.handle(channel, async (_e, ...args) => {
      try {
        return { ok: true, value: await fn(...args) };
      } catch (err) {
        return { ok: false, error: err && err.message ? err.message : String(err) };
      }
    });

  handle('settings:get', () => ({ ...settings.get(), defaultDataDir: settings.defaultDataDir() }));
  handle('settings:setTheme', (theme) => {
    settings.set({ theme });
    applyTheme(theme);
    return theme;
  });
  handle('settings:chooseDataDir', async () => {
    const res = await dialog.showOpenDialog(win, {
      title: 'Datenordner wählen',
      defaultPath: settings.get().dataDir,
      properties: ['openDirectory', 'createDirectory'],
    });
    if (res.canceled || !res.filePaths[0]) return null;
    const dataDir = res.filePaths[0];
    settings.set({ dataDir });
    await openStore(dataDir);
    return dataDir;
  });
  handle('settings:openDataDir', () => shell.openPath(store.dataDir));

  // OneDrive-Zustand (läuft, angemeldet, Konfliktkopien)
  handle('onedrive:status', () => checkOneDrive(store.dataDir));
  handle('onedrive:reveal', (rel) => {
    const p = path.resolve(store.dataDir, ...String(rel).split('/'));
    if (!p.startsWith(path.resolve(store.dataDir) + path.sep)) throw new Error('Ungültiger Pfad');
    shell.showItemInFolder(p);
  });

  // Lokale Sicherungen
  handle('backup:status', async () => ({
    dir: backupDir(),
    defaultDir: path.join(app.getPath('userData'), 'Sicherungen'),
    list: (await backups.list()).map(({ name, created, size, reason, files }) => ({ name, created, size, reason, files })),
    error: backupError,
  }));
  handle('backup:now', () => runBackup('Manuell'));
  handle('backup:restore', (name) => backups.restore(name));
  handle('backup:openDir', async () => {
    await fs.promises.mkdir(backupDir(), { recursive: true });
    return shell.openPath(backupDir());
  });
  handle('backup:chooseDir', async () => {
    const res = await dialog.showOpenDialog(win, {
      title: 'Ordner für lokale Sicherungen wählen',
      defaultPath: backupDir(),
      properties: ['openDirectory', 'createDirectory'],
    });
    if (res.canceled || !res.filePaths[0]) return null;
    const dir = res.filePaths[0];
    const inData = path.resolve(dir).toLowerCase().startsWith(path.resolve(store.dataDir).toLowerCase());
    if (inData) throw new Error('Der Sicherungsordner darf nicht im Datenordner liegen.');
    settings.set({ backupDir: dir });
    backups = new Backups({ dataDir: store.dataDir, backupDir: dir });
    runBackup('Neuer Sicherungsordner');
    return dir;
  });

  handle('store:tree', (section) => store.tree(section));
  handle('store:read', (section, rel) => store.read(section, rel));
  handle('store:save', (section, rel, doc) => store.save(section, rel, doc));
  handle('store:create', (section, folderRel, doc, opts) => store.create(section, folderRel, doc, opts || {}));
  handle('store:protect', (rel) => store.protect(rel));
  handle('store:unprotect', (rel) => store.unprotect(rel));

  // Tresor für geschützte Notizen (Schlüssel bleibt im Hauptprozess)
  handle('vault:status', () => vault.status());
  handle('vault:setup', (password) => vault.setup(password).then(() => vault.status()));
  handle('vault:unlock', (password) => vault.unlock(password));
  handle('vault:lock', () => vault.lock());
  handle('vault:changePassword', (oldPw, newPw) => vault.changePassword(oldPw, newPw));
  handle('store:createFolder', (section, parentRel, name) => store.createFolder(section, parentRel, name));
  handle('store:renameFolder', (section, rel, name) => store.renameFolder(section, rel, name));
  handle('store:move', (section, rel, target) => store.move(section, rel, target));
  handle('store:remove', (section, rel) => store.remove(section, rel));
  handle('store:reveal', (section, rel) => {
    const p = store.abs(section, rel);
    if (fs.existsSync(p) && fs.statSync(p).isDirectory()) return shell.openPath(p);
    shell.showItemInFolder(p);
  });

  // Stundenzettel
  handle('ts:months', () => timesheets.listMonths());
  handle('ts:read', (month) => timesheets.read(month));
  handle('ts:save', (month, entries) => timesheets.save(month, entries));
  handle('ts:suggestions', () => timesheets.suggestions());
  handle('ts:getSettings', () => timesheets.getSettings());
  handle('ts:range', (from, to) => timesheets.range(from, to));
  handle('ts:saveRange', (from, to, entries) => timesheets.saveRange(from, to, entries));
  handle('ts:setSettings', (patch) => {
    const clean = {};
    if (typeof patch.name === 'string') clean.name = patch.name.slice(0, 120);
    if (Number.isInteger(patch.weekStart) && patch.weekStart >= 0 && patch.weekStart <= 6) clean.weekStart = patch.weekStart;
    return timesheets.setSettings(clean);
  });
  handle('ts:exportPdfRange', async (from, to) => {
    const file = await askExportPath(null, 'pdf', 'PDF', { from, to });
    if (!file) return null;
    await printPdf(await timesheets.pdfHtmlRange(from, to), file);
    return (lastExport = file);
  });
  handle('ts:exportOds', async (month) => {
    const file = await askExportPath(month, 'ods', 'ODS-Tabelle');
    if (!file) return null;
    await timesheets.exportOds(month, file);
    return (lastExport = file);
  });
  handle('ts:exportPdf', async (month) => {
    const file = await askExportPath(month, 'pdf', 'PDF');
    if (!file) return null;
    await printPdf(await timesheets.pdfHtml(month), file);
    return (lastExport = file);
  });
  handle('ts:openExport', (mode) => {
    if (!lastExport || !fs.existsSync(lastExport)) return;
    if (mode === 'folder') shell.showItemInFolder(lastExport);
    else shell.openPath(lastExport);
  });
  handle('ts:import', async () => {
    const res = await dialog.showOpenDialog(win, {
      title: 'Stundenzettel (.ods) importieren',
      defaultPath: settings.get().lastImportDir || app.getPath('documents'),
      filters: [{ name: 'ODS-Tabellen', extensions: ['ods'] }],
      properties: ['openFile', 'multiSelections'],
    });
    if (res.canceled || !res.filePaths.length) return null;
    settings.set({ lastImportDir: path.dirname(res.filePaths[0]) });
    return timesheets.importOds(res.filePaths);
  });

  handle('clipboard:write', (text) => clipboard.writeText(String(text)));
  handle('shell:openExternal', (url) => openExternalSafe(url));

  ipcMain.on('app:readyToClose', async () => {
    // Vor dem Beenden noch sichern (nur bei Änderungen, höchstens 5 s)
    if (win && !win.isDestroyed()) win.hide();
    await Promise.race([runBackup('Beenden'), new Promise((r) => setTimeout(r, 5000))]);
    allowClose = true;
    if (win && !win.isDestroyed()) win.close();
  });
}

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  applyTheme(settings.get().theme);
  try {
    session.defaultSession.setSpellCheckerLanguages(['de-DE', 'en-US']);
  } catch {
    /* Sprache nicht verfügbar */
  }
  registerIpc();
  try {
    await openStore(settings.get().dataDir);
  } catch (err) {
    dialog.showErrorBox(
      'Datenordner nicht verfügbar',
      `Der Ordner "${settings.get().dataDir}" konnte nicht geöffnet werden.\n${err.message}\n\nEs wird der Standardordner verwendet.`
    );
    settings.set({ dataDir: settings.defaultDataDir() });
    await openStore(settings.get().dataDir);
  }
  createWindow();
  startBackupSchedule();

  // Beim Sperren des Rechners oder Ruhezustand den Tresor sperren
  const autoLock = () => {
    if (!vault || !vault.unlocked) return;
    if (win && !win.isDestroyed()) {
      win.webContents.send('vault:autoLock');
      // Falls das Fenster nicht reagiert: spätestens nach 3 s hart sperren
      setTimeout(() => vault.lock(), 3000);
    } else vault.lock();
  };
  powerMonitor.on('lock-screen', autoLock);
  powerMonitor.on('suspend', autoLock);

  // Testmodus: Screenshot erstellen und beenden (npm run screenshot)
  if (process.env.NS_SCREENSHOT) require('./screenshot').run(win, process.env.NS_SCREENSHOT);
});

app.on('window-all-closed', () => {
  if (watcher) watcher.close();
  app.quit();
});
