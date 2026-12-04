'use strict';
/**
 * Tresor für geschützte Notizen.
 *
 * Ein zufälliger Datenschlüssel (256 Bit) verschlüsselt alle geschützten Notizen
 * mit AES-256-GCM. Der Datenschlüssel selbst liegt verschlüsselt in
 * <dataDir>/tresor.json – geschützt durch einen Schlüssel, der per scrypt aus dem
 * Master-Passwort abgeleitet wird. So kann das Passwort geändert werden, ohne
 * alle Notizen neu zu verschlüsseln, und die Datei wird über OneDrive mit
 * synchronisiert (alle Rechner nutzen dasselbe Passwort).
 *
 * Der entschlüsselte Datenschlüssel existiert nur im Arbeitsspeicher des
 * Hauptprozesses, solange der Tresor entsperrt ist.
 */
const crypto = require('crypto');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

const FILE = 'tresor.json';
const KDF = { name: 'scrypt', N: 2 ** 17, r: 8, p: 1 };
const MIN_PASSWORD = 8;

function scrypt(password, salt, kdf) {
  return new Promise((resolve, reject) =>
    crypto.scrypt(String(password).normalize('NFC'), salt, 32, { N: kdf.N, r: kdf.r, p: kdf.p, maxmem: 256 * kdf.N * kdf.r + 1024 * 1024 }, (err, key) =>
      err ? reject(err) : resolve(key)
    )
  );
}

function seal(key, plain, aad) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  if (aad) c.setAAD(Buffer.from(aad));
  const data = Buffer.concat([c.update(plain), c.final()]);
  return { iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') };
}

function open(key, box, aad) {
  const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(box.iv, 'base64'));
  if (aad) d.setAAD(Buffer.from(aad));
  d.setAuthTag(Buffer.from(box.tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(box.data, 'base64')), d.final()]);
}

class Vault {
  constructor(dataDir) {
    this.file = path.join(dataDir, FILE);
    this.key = null;
  }

  get unlocked() {
    return !!this.key;
  }

  exists() {
    return fs.existsSync(this.file);
  }

  status() {
    return { exists: this.exists(), unlocked: this.unlocked };
  }

  async readFile() {
    const meta = JSON.parse(await fsp.readFile(this.file, 'utf8'));
    if (meta.v !== 1 || !meta.kdf || meta.kdf.name !== 'scrypt') throw new Error('Unbekanntes Tresor-Format');
    return meta;
  }

  async writeMeta(key, password) {
    const salt = crypto.randomBytes(16);
    const kek = await scrypt(password, salt, KDF);
    const meta = { v: 1, kdf: { ...KDF, salt: salt.toString('base64') }, key: seal(kek, key, 'noteSnippets-tresor') };
    const tmp = `${this.file}.~tmp`;
    await fsp.writeFile(tmp, JSON.stringify(meta, null, 2) + '\n', 'utf8');
    await fsp.rename(tmp, this.file);
  }

  /** Legt den Tresor mit einem neuen Master-Passwort an. */
  async setup(password) {
    if (this.exists()) throw new Error('Es gibt bereits einen Tresor. Bitte mit dem vorhandenen Passwort entsperren.');
    if (String(password).length < MIN_PASSWORD) throw new Error(`Das Passwort muss mindestens ${MIN_PASSWORD} Zeichen haben.`);
    const key = crypto.randomBytes(32);
    await this.writeMeta(key, password);
    this.key = key;
  }

  /** Entsperrt den Tresor. Gibt false bei falschem Passwort zurück. */
  async unlock(password) {
    const meta = await this.readFile();
    const kek = await scrypt(password, Buffer.from(meta.kdf.salt, 'base64'), meta.kdf);
    try {
      this.key = open(kek, meta.key, 'noteSnippets-tresor');
      return true;
    } catch {
      return false;
    }
  }

  lock() {
    if (this.key) this.key.fill(0);
    this.key = null;
  }

  async changePassword(oldPassword, newPassword) {
    if (String(newPassword).length < MIN_PASSWORD) throw new Error(`Das neue Passwort muss mindestens ${MIN_PASSWORD} Zeichen haben.`);
    const meta = await this.readFile();
    const kek = await scrypt(oldPassword, Buffer.from(meta.kdf.salt, 'base64'), meta.kdf);
    let key;
    try {
      key = open(kek, meta.key, 'noteSnippets-tresor');
    } catch {
      throw new Error('Das bisherige Passwort ist falsch.');
    }
    await this.writeMeta(key, newPassword);
    if (this.key) this.key.fill(0);
    this.key = key;
  }

  requireKey() {
    if (!this.key) {
      const err = new Error('Der Tresor ist gesperrt.');
      err.code = 'LOCKED';
      throw err;
    }
    return this.key;
  }

  /** Verschlüsselt ein Objekt zu einem Dateiinhalt. */
  encrypt(obj) {
    const box = seal(this.requireKey(), Buffer.from(JSON.stringify(obj), 'utf8'), 'noteSnippets-note');
    return JSON.stringify({ noteSnippets: 'geschuetzte-notiz', v: 1, ...box }) + '\n';
  }

  /** Entschlüsselt einen Dateiinhalt (siehe encrypt). */
  decrypt(raw) {
    const box = JSON.parse(raw);
    if (box.noteSnippets !== 'geschuetzte-notiz' || box.v !== 1) throw new Error('Keine geschützte Notiz');
    try {
      return JSON.parse(open(this.requireKey(), box, 'noteSnippets-note').toString('utf8'));
    } catch (err) {
      if (err.code === 'LOCKED') throw err;
      throw new Error('Die Notiz lässt sich mit diesem Tresor nicht entschlüsseln.');
    }
  }
}

module.exports = { Vault, MIN_PASSWORD };
