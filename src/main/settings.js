'use strict';
/**
 * Rechnerspezifische Einstellungen (Fenstergröße, Pfad zum Datenordner, Design).
 * Liegen bewusst NICHT im OneDrive, sondern unter %APPDATA%\noteSnippets.
 */
const { app } = require('electron');
const fs = require('fs');
const path = require('path');

let cache = null;
const file = () => path.join(app.getPath('userData'), 'settings.json');

function defaultDataDir() {
  const candidates = [process.env.OneDriveCommercial, process.env.OneDrive];
  const oneDrive = candidates.find((p) => p && fs.existsSync(p));
  return path.join(oneDrive || app.getPath('documents'), 'noteSnippets');
}

function get() {
  if (!cache) {
    try {
      cache = JSON.parse(fs.readFileSync(file(), 'utf8'));
    } catch {
      cache = {};
    }
    if (!cache.dataDir) cache.dataDir = defaultDataDir();
    if (!cache.theme) cache.theme = 'dark';
  }
  return cache;
}

function set(patch) {
  cache = { ...get(), ...patch };
  try {
    fs.mkdirSync(path.dirname(file()), { recursive: true });
    fs.writeFileSync(file(), JSON.stringify(cache, null, 2));
  } catch (err) {
    console.error('Einstellungen konnten nicht gespeichert werden:', err);
  }
  return cache;
}

module.exports = { get, set, defaultDataDir };
