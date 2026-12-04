'use strict';
// Tests für geschützte Notizen (ohne Electron): node test/vault.test.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Vault } = require('../src/main/vault');
const { Store } = require('../src/main/store');

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ns-vault-'));
  try {
    const vault = new Vault(dir);
    const store = new Store(dir, { vault });
    await store.ensure();
    assert.deepStrictEqual(vault.status(), { exists: false, unlocked: false });
    await assert.rejects(vault.setup('kurz'), /mindestens 8/);
    await vault.setup('richtig-geheim');
    assert.ok(vault.unlocked && vault.exists());
    await assert.rejects(vault.setup('nochmal-anlegen'), /bereits einen Tresor/);

    // Bestehende Notiz schützen: Klartext verschwindet, Datei verrät nichts
    const plain = await store.create('notes', 'Kunden', { title: 'Zugangsdaten Kunde X', content: '<p>VPN: geheim123</p>' });
    const prot = await store.protect(plain.path);
    assert.ok(/^Kunden\/geschuetzt-[0-9a-f]{10}\.nsenc$/.test(prot.path), prot.path);
    assert.ok(!fs.existsSync(path.join(dir, 'Notizen', plain.path)), 'Klartext muss gelöscht sein');
    const raw = fs.readFileSync(path.join(dir, 'Notizen', prot.path), 'utf8');
    assert.ok(!raw.includes('geheim123') && !raw.includes('Kunde X'), 'Inhalt und Titel müssen verschlüsselt sein');

    // Entsperrt: lesen, durchsuchen, speichern (ohne Umbenennen der Datei)
    let doc = await store.read('notes', prot.path);
    assert.strictEqual(doc.title, 'Zugangsdaten Kunde X');
    assert.strictEqual(doc.protected, true);
    assert.ok(doc.content.includes('geheim123'));
    let tree = await store.tree('notes');
    let item = tree[0].children[0];
    assert.strictEqual(item.title, 'Zugangsdaten Kunde X');
    assert.ok(item.text.includes('geheim123'));
    const saved = await store.save('notes', prot.path, { ...doc, title: 'Neuer Titel', content: '<p>VPN: anders456</p>' });
    assert.strictEqual(saved.path, prot.path);

    // Neue geschützte Notiz direkt anlegen
    const created = await store.create('notes', '', { title: 'Direkt geschützt', content: '<p>x</p>' }, { protected: true });
    assert.ok(created.path.endsWith('.nsenc'));

    // Gesperrt: nur Platzhalter, Speichern schlägt fehl
    vault.lock();
    doc = await store.read('notes', prot.path);
    assert.strictEqual(doc.locked, true);
    assert.strictEqual(doc.content, '');
    tree = await store.tree('notes');
    item = tree[0].children[0];
    assert.strictEqual(item.title, 'Geschützte Notiz');
    assert.strictEqual(item.text, '');
    await assert.rejects(store.save('notes', prot.path, { title: 'x', content: 'y' }), /gesperrt/);
    await assert.rejects(store.create('notes', '', { title: 't' }, { protected: true }), /gesperrt/);

    // Falsches / richtiges Passwort (neuer Vault wie auf einem zweiten Rechner)
    const vault2 = new Vault(dir);
    assert.strictEqual(await vault2.unlock('falsch-falsch'), false);
    assert.strictEqual(await vault2.unlock('richtig-geheim'), true);
    const store2 = new Store(dir, { vault: vault2 });
    assert.ok((await store2.read('notes', prot.path)).content.includes('anders456'));

    // Passwort ändern: Notizen bleiben lesbar
    await assert.rejects(vault2.changePassword('falsch-falsch', 'neues-passwort'), /bisherige Passwort/);
    await vault2.changePassword('richtig-geheim', 'neues-passwort');
    const vault3 = new Vault(dir);
    assert.strictEqual(await vault3.unlock('richtig-geheim'), false);
    assert.strictEqual(await vault3.unlock('neues-passwort'), true);
    const store3 = new Store(dir, { vault: vault3 });
    assert.strictEqual((await store3.read('notes', created.path)).title, 'Direkt geschützt');

    // Verschieben behält den neutralen Dateinamen
    await store3.createFolder('notes', '', 'Privat');
    const moved = await store3.move('notes', prot.path, 'Privat');
    assert.strictEqual(path.basename(moved.path), path.basename(prot.path));

    // Schutz aufheben: wieder lesbare HTML-Datei mit Titel als Dateiname
    const un = await store3.unprotect(moved.path);
    assert.strictEqual(un.path, 'Privat/Neuer Titel.html');
    assert.ok(fs.readFileSync(path.join(dir, 'Notizen', un.path), 'utf8').includes('anders456'));
    assert.ok(!fs.existsSync(path.join(dir, 'Notizen', moved.path)));

    console.log('Alle Tresor-Tests bestanden.');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
