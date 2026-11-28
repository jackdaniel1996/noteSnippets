'use strict';
// Einfacher Test des Dateispeichers ohne Electron: node test/store.test.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Store, sanitizeName } = require('../src/main/store');

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notesnippets-test-'));
  const store = new Store(path.join(dir, 'data'));
  try {
    assert.strictEqual(await store.ensure(), true);
    assert.strictEqual(await store.ensure(), false);

    // Anlegen + Lesen
    const a = await store.create('notes', '', { title: 'Meeting <Montag>', content: '<p>Hallo &amp; <b>Welt</b></p>' });
    assert.strictEqual(a.path, 'Meeting Montag.html');
    const read = await store.read('notes', a.path);
    assert.strictEqual(read.title, 'Meeting <Montag>');
    assert.strictEqual(read.content, '<p>Hallo &amp; <b>Welt</b></p>');

    // Doppelte Titel bekommen eindeutige Dateinamen
    const b = await store.create('notes', '', { title: 'Meeting <Montag>', content: '' });
    assert.strictEqual(b.path, 'Meeting Montag (2).html');

    // Speichern mit neuem Titel benennt Datei um
    const saved = await store.save('notes', a.path, { ...read, title: 'Retro' });
    assert.strictEqual(saved.path, 'Retro.html');
    assert.ok(!fs.existsSync(store.abs('notes', a.path)));

    // Speichern ohne Titeländerung behält "(2)"
    const saved2 = await store.save('notes', b.path, { title: 'Meeting <Montag>', content: '<p>x</p>' });
    assert.strictEqual(saved2.path, b.path);

    // Ordner, Verschieben, Baum
    const f = await store.createFolder('notes', '', 'Projekte');
    const sub = await store.createFolder('notes', f.path, 'Alpha');
    const moved = await store.move('notes', saved.path, sub.path);
    assert.strictEqual(moved.path, 'Projekte/Alpha/Retro.html');
    await assert.rejects(() => store.move('notes', f.path, sub.path));
    const renamed = await store.renameFolder('notes', f.path, 'Projekte 2026');
    assert.strictEqual(renamed.path, 'Projekte 2026');

    const tree = await store.tree('notes');
    assert.strictEqual(tree[0].type, 'folder');
    assert.strictEqual(tree[0].children[0].children[0].title, 'Retro');
    assert.ok(tree[0].children[0].children[0].text.includes('Hallo & Welt'));

    // Pfade außerhalb des Datenordners werden abgelehnt
    assert.throws(() => store.abs('notes', '../../etc'));

    // Snippets
    const s = await store.create('snippets', '', { title: 'SQL', language: 'sql', tags: ['db'], code: 'SELECT 1;' });
    const sr = await store.read('snippets', s.path);
    assert.strictEqual(sr.code, 'SELECT 1;');
    assert.deepStrictEqual(sr.tags, ['db']);

    // Löschen
    await store.remove('notes', 'Projekte 2026');
    assert.strictEqual((await store.tree('notes')).length, 1);

    assert.strictEqual(sanitizeName('CON'), 'CON_');
    assert.strictEqual(sanitizeName('  a/b:c.  '), 'a b c');
    console.log('Alle Store-Tests bestanden.');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
