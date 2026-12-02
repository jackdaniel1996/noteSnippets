'use strict';
// Tests für Stundenzettel (ohne Electron): node test/timesheet.test.js [ordner-mit-ods-dateien]
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Timesheets, parseDurationText, parseOdsRows, buildOds, rangeLabel } = require('../src/main/timesheet');
const { readZipEntry } = require('../src/main/zip');

(async () => {
  // Dauer-Eingaben
  assert.strictEqual(parseDurationText('8'), 480);
  assert.strictEqual(parseDurationText('1,5'), 90);
  assert.strictEqual(parseDurationText('1.25'), 75);
  assert.strictEqual(parseDurationText('1:30'), 90);
  assert.strictEqual(parseDurationText('0:45'), 45);
  assert.strictEqual(parseDurationText('90m'), 90);
  assert.strictEqual(parseDurationText('2h'), 120);
  assert.strictEqual(parseDurationText('2h15'), 135);
  assert.ok(Number.isNaN(parseDurationText('abc')));

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ns-ts-'));
  try {
    const ts = new Timesheets(dir);
    const entries = [
      { date: '2026-12-02', minutes: 120, customer: '', description: 'Zweiter Tag' },
      { date: '2026-12-01', minutes: 360, customer: 'TGM', description: 'Mike2 <Yii> & "DB"' },
      { date: '2026-12-01', minutes: 90, customer: '', description: 'Danach' },
      { date: '2026-11-30', minutes: 60, description: 'Falscher Monat – wird verworfen' },
    ];
    const saved = await ts.save('2026-12', entries);
    assert.deepStrictEqual(saved.entries.map((e) => e.description), ['Mike2 <Yii> & "DB"', 'Danach', 'Zweiter Tag']);
    assert.strictEqual((await ts.listMonths())[0].minutes, 570);

    // ODS-Export wieder einlesen (Rundlauf)
    const buf = buildOds('2026-12', saved.entries);
    assert.strictEqual(buf.toString('utf8', 30, 38), 'mimetype');
    const rows = parseOdsRows(buf);
    assert.strictEqual(rows.length, 3);
    assert.deepStrictEqual(rows[0], { date: '2026-12-01', minutes: 360, customer: 'TGM', description: 'Mike2 <Yii> & "DB"' });
    assert.ok(readZipEntry(buf, 'content.xml').toString().includes('of:=SUM([.B2:.B4])'));
    fs.writeFileSync(path.join(os.tmpdir(), 'ns-export-test.ods'), buf);

    // Zeitraum über Monatsgrenze (Mi 25.11. – Di 01.12.)
    await ts.save('2026-11', [
      { date: '2026-11-24', minutes: 60, description: 'Davor (Di)' },
      { date: '2026-11-25', minutes: 120, description: 'Meeting-Mittwoch' },
      { date: '2026-11-30', minutes: 30, description: 'Montag' },
    ]);
    const week = await ts.range('2026-11-25', '2026-12-01');
    assert.deepStrictEqual(week.entries.map((e) => e.description), ['Meeting-Mittwoch', 'Montag', 'Mike2 <Yii> & "DB"', 'Danach']);
    // Bearbeiten im Zeitraum: andere Tage der Monate bleiben erhalten
    const edited = week.entries.filter((e) => e.description !== 'Montag').map((e) => (e.description === 'Danach' ? { ...e, minutes: 45 } : e));
    await ts.saveRange('2026-11-25', '2026-12-01', edited);
    const nov = (await ts.read('2026-11')).entries.map((e) => e.description);
    assert.deepStrictEqual(nov, ['Davor (Di)', 'Meeting-Mittwoch']);
    const dec = (await ts.read('2026-12')).entries;
    assert.deepStrictEqual(dec.map((e) => `${e.minutes} ${e.description}`), ['360 Mike2 <Yii> & "DB"', '45 Danach', '120 Zweiter Tag']);
    assert.strictEqual(rangeLabel('2026-11-25', '2026-12-01'), 'Mi 25.11. – Di 01.12.2026');
    assert.strictEqual(rangeLabel('2026-12-30', '2027-01-05'), 'Mi 30.12.2026 – Di 05.01.2027');
    await ts.save('2026-11', []);

    // Leerer Monat löscht die Datei
    await ts.save('2026-12', []);
    assert.strictEqual((await ts.listMonths()).length, 0);

    // Import echter Dateien (optional, nur lesend)
    const src = process.argv[2];
    if (src) {
      const files = fs.readdirSync(src).filter((f) => f.endsWith('.ods')).map((f) => path.join(src, f));
      for (const f of files) {
        const r = parseOdsRows(fs.readFileSync(f));
        const sum = r.reduce((s, e) => s + e.minutes, 0);
        console.log(`${path.basename(f)}: ${r.length} Zeilen, ${Math.floor(sum / 60)}:${String(sum % 60).padStart(2, '0')} Std, erste: ${JSON.stringify(r[0])}`);
      }
      const report = await ts.importOds(files);
      console.log('Import:', JSON.stringify({ added: report.added, skipped: report.skipped, fixed: report.fixed, months: report.months }));
      const again = await ts.importOds(files);
      assert.strictEqual(again.added, 0, 'Zweiter Import darf nichts doppelt anlegen');
    }
    console.log('Alle Stundenzettel-Tests bestanden.');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
