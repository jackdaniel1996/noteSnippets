'use strict';
// Tests für die OneDrive-Statusprüfung (ohne Electron): node test/onedrive.test.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { checkStatus, parseAccounts, conflictPattern } = require('../src/main/onedrive');

(async () => {
  // reg-query-Ausgabe (Beispielwerte, keine echten Kontodaten)
  const reg = [
    '',
    'HKEY_CURRENT_USER\\Software\\Microsoft\\OneDrive\\Accounts\\FileCoAuth',
    '    FeatureSupportService    REG_DWORD    0x1',
    '',
    'HKEY_CURRENT_USER\\Software\\Microsoft\\OneDrive\\Accounts\\Personal',
    '    UserFolder    REG_SZ    C:\\Users\\Max\\OneDrive',
    '    UserEmail    REG_SZ    max@example.com',
    '',
    'HKEY_CURRENT_USER\\Software\\Microsoft\\OneDrive\\Accounts\\Personal\\Tenants',
    '    UserFolder    REG_SZ    C:\\falsch',
    '',
    'HKEY_CURRENT_USER\\Software\\Microsoft\\OneDrive\\Accounts\\Business1',
    '    UserFolder    REG_SZ    C:\\Users\\Max\\OneDrive - Firma',
    '',
  ].join('\r\n');
  assert.deepStrictEqual(parseAccounts(reg), [
    { name: 'Personal', folder: 'C:\\Users\\Max\\OneDrive', signedIn: true },
    { name: 'Business1', folder: 'C:\\Users\\Max\\OneDrive - Firma', signedIn: false },
  ]);

  // Konfliktkopien erkennen, normale Titel nicht
  const re = conflictPattern(['HOMEPC']);
  for (const n of ['Beispiel-DESKTOP-31DOTMN', 'Notiz-LAPTOP-AB12CD3-2', '2026-12-HOMEPC', 'Plan-homepc']) assert.ok(re.test(n), n);
  for (const n of ['Yii-Entfernen auf Mike2', 'Server-Liste', '2026-12', 'Notiz-DESKTOP', 'Meeting-Mittwoch']) assert.ok(!re.test(n), n);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ns-od-'));
  const dir = path.join(tmp, 'OneDrive');
  try {
    const data = path.join(dir, 'noteSnippets');
    fs.mkdirSync(path.join(data, 'Snippets', 'PowerShell'), { recursive: true });
    fs.mkdirSync(path.join(data, 'Stunden'), { recursive: true });
    fs.writeFileSync(path.join(data, 'Snippets', 'PowerShell', 'Suche-DESKTOP-31DOTMN.json'), '{}');
    fs.writeFileSync(path.join(data, 'Stunden', '2026-12.json'), '{}');
    fs.writeFileSync(path.join(data, 'noteSnippets Setup 1.4.0-DESKTOP-31DOTMN.exe'), ''); // außerhalb der Datenordner: egal

    const ok = await checkStatus(data, JSON.stringify({ accounts: [{ folder: dir, signedIn: true }], running: true }));
    assert.strictEqual(ok.inOneDrive, true);
    assert.strictEqual(ok.signedIn, true);
    assert.deepStrictEqual(ok.conflicts, ['Snippets/PowerShell/Suche-DESKTOP-31DOTMN.json']);
    assert.deepStrictEqual(ok.problems.map((p) => p.kind), ['conflicts']);

    // Abgemeldet: Konto ohne Anmeldung, Programm läuft nicht
    const bad = await checkStatus(data, JSON.stringify({ accounts: [{ folder: dir, signedIn: false }], running: false }));
    assert.deepStrictEqual(bad.problems.map((p) => p.kind), ['notRunning', 'signedOut', 'conflicts']);
    // Abgemeldet: Konto ganz entfernt (Ordnername verrät OneDrive)
    const gone = await checkStatus(data, JSON.stringify({ accounts: [], running: true }));
    assert.strictEqual(gone.inOneDrive, true);
    assert.strictEqual(gone.signedIn, false);

    // Lokaler Ordner ohne OneDrive: keine Warnung zu Anmeldung/Programm
    const local = fs.mkdtempSync(path.join(os.tmpdir(), 'ns-lokal-'));
    const loc = await checkStatus(local, JSON.stringify({ accounts: [{ folder: dir, signedIn: true }], running: false }));
    assert.strictEqual(loc.inOneDrive, false);
    assert.deepStrictEqual(loc.problems, []);
    fs.rmSync(local, { recursive: true, force: true });

    console.log('Alle OneDrive-Tests bestanden.');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
