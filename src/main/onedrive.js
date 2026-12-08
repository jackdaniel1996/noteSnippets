'use strict';
/**
 * Prüft, ob OneDrive den Datenordner gerade wirklich synchronisiert:
 *  - läuft OneDrive.exe?
 *  - ist ein Konto angemeldet, zu dem der Datenordner gehört?
 *    (Registry HKCU\Software\Microsoft\OneDrive\Accounts\<Konto>: UserFolder + UserEmail;
 *     beim Abmelden entfernt OneDrive diese Werte)
 *  - gibt es Konfliktkopien (z. B. "Notiz-DESKTOP-31DOTMN.html"), die OneDrive
 *    anlegt, wenn dieselbe Datei auf zwei Rechnern geändert wurde?
 *
 * Es werden nur Ordnerpfade und das Vorhandensein einer Anmeldung ausgewertet –
 * keine Kontodaten gespeichert oder weitergegeben.
 */
const { execFile } = require('child_process');
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');

const DATA_DIRS = ['Notizen', 'Snippets', 'Stunden'];

function run(cmd, args) {
  return new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, timeout: 8000, encoding: 'utf8' }, (err, stdout) => resolve(err ? null : String(stdout)));
  });
}

/** Wertet die Ausgabe von `reg query ...\OneDrive\Accounts /s` aus. */
function parseAccounts(out) {
  const accounts = [];
  let cur = null;
  for (const line of String(out || '').split(/\r?\n/)) {
    const key = line.match(/^HKEY_CURRENT_USER\\Software\\Microsoft\\OneDrive\\Accounts\\([^\\]+)\s*$/i);
    if (key) {
      cur = { name: key[1], folder: null, signedIn: false };
      accounts.push(cur);
      continue;
    }
    if (/^HKEY_/i.test(line)) {
      cur = null; // Unterschlüssel – ignorieren
      continue;
    }
    if (!cur) continue;
    const val = line.match(/^\s+(\S+)\s+REG_\w+\s+(.*)$/);
    if (!val) continue;
    if (val[1] === 'UserFolder' && val[2].trim()) cur.folder = val[2].trim();
    if (val[1] === 'UserEmail' && val[2].trim()) cur.signedIn = true;
  }
  return accounts.filter((a) => a.folder || a.signedIn);
}

const norm = (p) => path.resolve(p).toLowerCase().replace(/[\\/]+$/, '');
const isInside = (child, parent) => {
  const c = norm(child);
  const p = norm(parent);
  return c === p || c.startsWith(p + path.sep);
};

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Konfliktkopien von OneDrive: "<Name>-<Rechnername>[-<Nr>].<ext>" */
function conflictPattern(hostnames = [os.hostname()]) {
  const hosts = hostnames.filter(Boolean).map(escapeRe);
  return new RegExp(`-(?:(?:DESKTOP|LAPTOP)-[A-Z0-9]{4,}${hosts.length ? '|' + hosts.join('|') : ''})(?:-\\d+)?$`, 'i');
}
const CONFLICT_RE = conflictPattern();
const isConflictName = (fileName) => CONFLICT_RE.test(fileName.replace(/\.[^.]+$/, ''));

async function findConflicts(dataDir) {
  const out = [];
  const walk = async (dir) => {
    let entries = [];
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) await walk(full);
      else if (e.isFile() && isConflictName(e.name)) out.push(path.relative(dataDir, full).split(path.sep).join('/'));
    }
  };
  for (const d of DATA_DIRS) await walk(path.join(dataDir, d));
  return out.sort();
}

/**
 * @returns {Promise<{inOneDrive: boolean, running: boolean|null, signedIn: boolean|null, conflicts: string[], problems: {kind: string, text: string}[]}>}
 */
async function checkStatus(dataDir, fake = process.env.NS_FAKE_ONEDRIVE) {
  let accounts;
  let running;
  if (fake) {
    // Nur für Tests: {"accounts":[...], "running": true}
    const f = JSON.parse(fake);
    accounts = f.accounts || [];
    running = f.running;
  } else {
    const [reg, tasks] = await Promise.all([
      run('reg', ['query', 'HKCU\\Software\\Microsoft\\OneDrive\\Accounts', '/s']),
      run('tasklist', ['/FI', 'IMAGENAME eq OneDrive.exe', '/NH', '/FO', 'CSV']),
    ]);
    accounts = parseAccounts(reg);
    running = tasks === null ? null : /"OneDrive\.exe"/i.test(tasks);
  }
  const envRoots = [process.env.OneDrive, process.env.OneDriveCommercial, process.env.OneDriveConsumer].filter(Boolean);
  const inOneDrive =
    accounts.some((a) => a.folder && isInside(dataDir, a.folder)) || envRoots.some((r) => isInside(dataDir, r)) || /[\\/]OneDrive( - [^\\/]+)?([\\/]|$)/i.test(dataDir);
  const signedIn = inOneDrive ? accounts.some((a) => a.signedIn && a.folder && isInside(dataDir, a.folder)) : null;
  const conflicts = await findConflicts(dataDir);

  const problems = [];
  if (inOneDrive && running === false) {
    problems.push({ kind: 'notRunning', text: 'OneDrive läuft auf diesem Rechner nicht. Änderungen werden nur lokal gespeichert und nicht mit deinen anderen Rechnern abgeglichen.' });
  }
  if (inOneDrive && signedIn === false) {
    problems.push({ kind: 'signedOut', text: 'OneDrive ist auf diesem Rechner nicht (mehr) angemeldet. Änderungen werden nur lokal gespeichert und nicht mit deinen anderen Rechnern abgeglichen.' });
  }
  if (conflicts.length) {
    problems.push({
      kind: 'conflicts',
      text: `OneDrive hat ${conflicts.length === 1 ? 'eine Konfliktkopie' : `${conflicts.length} Konfliktkopien`} angelegt – dieselbe Datei wurde auf zwei Rechnern unterschiedlich geändert.`,
    });
  }
  return { inOneDrive, running, signedIn, conflicts, problems };
}

module.exports = { checkStatus, parseAccounts, isConflictName, conflictPattern };
