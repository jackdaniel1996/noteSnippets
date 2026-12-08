'use strict';
// Tests für lokale Sicherungen (ohne Electron): node test/backup.test.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Backups, selectToKeep, MANIFEST } = require('../src/main/backup');
const { readZipEntry } = require('../src/main/zip');

(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ns-backup-'));
  const dataDir = path.join(root, 'data');
  const backupDir = path.join(root, 'Sicherungen');
  const write = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(dataDir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dataDir, rel), text);
  };
  try {
    const b = new Backups({ dataDir, backupDir });
    fs.mkdirSync(dataDir);
    assert.ok((await b.create()).skipped, 'Leerer Ordner wird nicht gesichert');

    write('Notizen/Arbeit/Öffnungszeiten.html', '<p>Mo–Fr</p>');
    write('Notizen/geschuetzt-abc.nsenc', '{"verschluesselt":true}');
    write('Snippets/x.json', '{}');
    write('Stunden/2026-12.json', '{"entries":[]}');
    write('tresor.json', '{}');
    write('Notizen/halb.html.~tmp', 'temp');
    write('noteSnippets Setup 1.3.0.exe', 'installer – gehört nicht in die Sicherung');

    const t0 = new Date(2026, 11, 8, 10, 0, 0);
    const r1 = await b.create({ reason: 'Test', now: t0 });
    assert.strictEqual(r1.name, 'noteSnippets_2026-12-08_10-00-00.zip');
    assert.strictEqual(r1.files, 5, 'Temporäre Dateien werden nicht gesichert');
    const zip = fs.readFileSync(path.join(backupDir, r1.name));
    assert.strictEqual(readZipEntry(zip, 'Notizen/Arbeit/Öffnungszeiten.html').toString(), '<p>Mo–Fr</p>');
    assert.strictEqual(JSON.parse(readZipEntry(zip, MANIFEST)).files, 5);

    // Ohne Änderung keine neue Sicherung – auch nach Neustart (neue Instanz)
    assert.ok((await b.create({ now: new Date(2026, 11, 8, 11) })).skipped);
    assert.ok((await new Backups({ dataDir, backupDir }).create({ now: new Date(2026, 11, 8, 11) })).skipped);

    // Änderung -> neue Sicherung
    write('Notizen/Neu.html', '<p>neu</p>');
    const r2 = await b.create({ now: new Date(2026, 11, 8, 12) });
    assert.strictEqual(r2.files, 6);
    assert.strictEqual((await b.list()).length, 2);

    // Wiederherstellen: verlorene/überschriebene Datei zurück, neuere bleibt, vorher Sicherung
    fs.rmSync(path.join(dataDir, 'Notizen/Arbeit'), { recursive: true });
    write('Stunden/2026-12.json', '{"entries":["kaputt"]}');
    write('Notizen/Neuer als Sicherung.html', '<p>bleibt</p>');
    const res = await b.restore(r1.name);
    assert.strictEqual(res.written, 2);
    assert.strictEqual(res.unchanged, 3);
    assert.ok(res.safety);
    assert.strictEqual(fs.readFileSync(path.join(dataDir, 'Notizen/Arbeit/Öffnungszeiten.html'), 'utf8'), '<p>Mo–Fr</p>');
    assert.strictEqual(fs.readFileSync(path.join(dataDir, 'Stunden/2026-12.json'), 'utf8'), '{"entries":[]}');
    assert.ok(fs.existsSync(path.join(dataDir, 'Notizen/Neuer als Sicherung.html')));
    await assert.rejects(b.restore('../../etwas.zip'), /Ungültiger Sicherungsname/);

    // Aufbewahrung: 48 h alles, dann eine pro Tag (60 Tage), dann eine pro Monat
    const now = new Date(2026, 11, 8, 12);
    const mk = (d) => ({ name: d.toISOString(), date: d });
    const list = [
      mk(new Date(2026, 11, 8, 11)),
      mk(new Date(2026, 11, 7, 9)),
      mk(new Date(2026, 11, 5, 18)), // Tag 5: neueste behalten
      mk(new Date(2026, 11, 5, 8)), //  Tag 5: weg
      mk(new Date(2026, 9, 20, 18)), // 49 Tage alt: behalten
      mk(new Date(2026, 5, 30)), // Juni: neueste behalten
      mk(new Date(2026, 5, 2)), //  Juni: weg
    ];
    const keep = selectToKeep(list, now);
    assert.deepStrictEqual(
      list.map((x) => keep.has(x.name)),
      [true, true, true, false, true, true, false]
    );

    console.log('Alle Sicherungs-Tests bestanden.');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
