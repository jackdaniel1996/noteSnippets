'use strict';
/**
 * Lokale Sicherungen des Datenordners.
 *
 * Schutz gegen Datenverlust, falls die OneDrive-Synchronisation ausfällt oder
 * etwas überschreibt: Der komplette Datenordner (Notizen, Snippets, Stunden,
 * Tresor) wird als ZIP-Datei in einen Ordner auf diesem Rechner gesichert –
 * standardmäßig %APPDATA%\noteSnippets\Sicherungen, also außerhalb des OneDrive.
 *
 * - Eine neue Sicherung entsteht nur, wenn sich seit der letzten etwas geändert hat.
 * - Aufbewahrung: alles der letzten 48 Stunden, danach eine pro Tag (60 Tage),
 *   danach eine pro Monat.
 * - Geschützte Notizen bleiben in der Sicherung verschlüsselt (inkl. tresor.json).
 */
const crypto = require('crypto');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { createZip, eachZipEntry, readZipEntry } = require('./zip');

const MANIFEST = 'noteSnippets-sicherung.json';
const INDEX = 'sicherungen.json'; // Anlass und Dateianzahl je Sicherung (für die Liste)
const DATA_DIRS = ['Notizen', 'Snippets', 'Stunden'];
const DATA_FILES = ['tresor.json'];
const PREFIX = 'noteSnippets_';
const NAME_RE = /^noteSnippets_(\d{4})-(\d{2})-(\d{2})_(\d{2})-(\d{2})-(\d{2})\.zip$/;
const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

const pad = (n) => String(n).padStart(2, '0');
function stamp(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
}
function dateFromName(name) {
  const m = name.match(NAME_RE);
  return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : null;
}
const dayKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const monthKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;

/** Welche Sicherungen behalten werden (Liste neueste zuerst). */
function selectToKeep(backups, now = new Date()) {
  const keep = new Set();
  const days = new Set();
  const months = new Set();
  for (const b of backups) {
    const age = now - b.date;
    if (age < 2 * DAY) keep.add(b.name);
    else if (age < 60 * DAY) {
      if (!days.has(dayKey(b.date))) keep.add(b.name);
      days.add(dayKey(b.date));
    } else {
      if (!months.has(monthKey(b.date))) keep.add(b.name);
      months.add(monthKey(b.date));
    }
  }
  return keep;
}

class Backups {
  /** @param {{dataDir: string, backupDir: string}} opts */
  constructor({ dataDir, backupDir }) {
    this.dataDir = dataDir;
    this.backupDir = backupDir;
    this.lastHash = undefined;
    this.running = null;
  }

  /**
   * Alle Dateien, die zur App gehören: Notizen, Snippets, Stunden und tresor.json.
   * Anderes im Datenordner (z. B. der Installer) wird nicht gesichert.
   */
  async scan() {
    const files = [];
    const walk = async (dir, depth = 0) => {
      let entries = [];
      try {
        entries = await fsp.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        const full = path.join(dir, e.name);
        if (depth === 0 && !(e.isDirectory() ? DATA_DIRS.includes(e.name) : DATA_FILES.includes(e.name))) continue;
        if (e.isDirectory()) {
          await walk(full, depth + 1);
        } else if (e.isFile() &&!/\.~tmp$/i.test(e.name) && !/^(desktop\.ini|thumbs\.db)$/i.test(e.name) && !e.name.startsWith('~$')) {
          try {
            const st = await fsp.stat(full);
            files.push({ rel: path.relative(this.dataDir, full).split(path.sep).join('/'), abs: full, size: st.size, mtime: Math.round(st.mtimeMs) });
          } catch {
            /* gerade gelöscht */
          }
        }
      }
    };
    await walk(this.dataDir);
    files.sort((a, b) => (a.rel < b.rel ? -1 : 1));
    return files;
  }

  async readIndex() {
    try {
      return JSON.parse(await fsp.readFile(path.join(this.backupDir, INDEX), 'utf8'));
    } catch {
      return {};
    }
  }

  async writeIndex(index) {
    const file = path.join(this.backupDir, INDEX);
    await fsp.writeFile(`${file}.~tmp`, JSON.stringify(index, null, 2));
    await fsp.rename(`${file}.~tmp`, file);
  }

  async list() {
    const index = await this.readIndex();
    let names = [];
    try {
      names = await fsp.readdir(this.backupDir);
    } catch {
      return [];
    }
    const out = [];
    for (const name of names) {
      const date = dateFromName(name);
      if (!date) continue;
      try {
        const st = await fsp.stat(path.join(this.backupDir, name));
        out.push({ name, date, created: date.toISOString(), size: st.size, ...(index[name] || {}) });
      } catch {
        /* egal */
      }
    }
    return out.sort((a, b) => b.date - a.date);
  }

  async manifest(name) {
    const buf = await fsp.readFile(this.file(name));
    const m = readZipEntry(buf, MANIFEST);
    return m ? JSON.parse(m.toString('utf8')) : null;
  }

  file(name) {
    if (!NAME_RE.test(name)) throw new Error('Ungültiger Sicherungsname');
    return path.join(this.backupDir, name);
  }

  /** Inhalts-Prüfsumme über alle Dateien – erkennt, ob sich seit der letzten Sicherung etwas geändert hat. */
  static hashFiles(entries) {
    const h = crypto.createHash('sha256');
    for (const e of entries) {
      h.update(e.rel + '\0');
      h.update(e.data);
      h.update('\0');
    }
    return h.digest('hex');
  }

  /**
   * Erstellt eine Sicherung, wenn sich etwas geändert hat (oder force).
   * @returns {Promise<{skipped?: string, name?: string, files?: number, failed?: string[]}>}
   */
  create(opts = {}) {
    // Nie zwei Sicherungen gleichzeitig
    if (this.running) return this.running.then(() => this.create(opts));
    this.running = this._create(opts).finally(() => {
      this.running = null;
    });
    return this.running;
  }

  async _create({ reason = '', force = false, now = new Date() } = {}) {
    const files = await this.scan();
    const entries = [];
    const failed = [];
    for (const f of files) {
      try {
        entries.push({ rel: f.rel, data: await fsp.readFile(f.abs) });
      } catch {
        // z. B. Datei nur in der Cloud und OneDrive nicht angemeldet
        failed.push(f.rel);
      }
    }
    if (!entries.length) return { skipped: 'Der Datenordner ist leer oder nicht lesbar.' };
    const hash = Backups.hashFiles(entries);
    if (this.lastHash === undefined) {
      const latest = (await this.list())[0];
      this.lastHash = null;
      if (latest) {
        try {
          this.lastHash = (await this.manifest(latest.name)).hash;
        } catch {
          /* defekte Sicherung – neue anlegen */
        }
      }
    }
    if (!force && hash === this.lastHash) return { skipped: 'Keine Änderungen seit der letzten Sicherung.' };

    await fsp.mkdir(this.backupDir, { recursive: true });
    let name = `${PREFIX}${stamp(now)}.zip`;
    for (let s = 1; fs.existsSync(path.join(this.backupDir, name)); s++) name = `${PREFIX}${stamp(new Date(now.getTime() + s * 1000))}.zip`;
    const manifest = {
      app: 'noteSnippets',
      created: now.toISOString(),
      reason,
      dataDir: this.dataDir,
      files: entries.length,
      failed,
      hash,
    };
    const zip = createZip([
      ...entries.map((e) => ({ name: e.rel, data: e.data })),
      { name: MANIFEST, data: JSON.stringify(manifest, null, 2) },
    ]);
    const target = path.join(this.backupDir, name);
    await fsp.writeFile(`${target}.~tmp`, zip);
    await fsp.rename(`${target}.~tmp`, target);
    this.lastHash = hash;
    const index = await this.readIndex();
    index[name] = { reason, files: entries.length, failed: failed.length };
    await this.writeIndex(index);
    await this.prune(now);
    return { name, files: entries.length, failed, size: zip.length };
  }

  async prune(now = new Date()) {
    const all = await this.list();
    const keep = selectToKeep(all, now);
    const index = await this.readIndex();
    for (const b of all) {
      if (!keep.has(b.name)) await fsp.rm(path.join(this.backupDir, b.name), { force: true });
    }
    for (const name of Object.keys(index)) if (!keep.has(name)) delete index[name];
    await this.writeIndex(index);
  }

  /**
   * Stellt eine Sicherung wieder her: Dateien aus der Sicherung werden in den
   * Datenordner zurückgeschrieben. Dateien, die es in der Sicherung nicht gibt
   * (z. B. neuere Notizen), bleiben erhalten. Vorher wird der aktuelle Stand gesichert.
   */
  async restore(name) {
    const buf = await fsp.readFile(this.file(name));
    const before = await this.create({ reason: `Vor Wiederherstellung von ${name}`, force: true });
    let written = 0;
    let unchanged = 0;
    const jobs = [];
    eachZipEntry(buf, (rel, read) => {
      if (rel === MANIFEST || rel.endsWith('/')) return true;
      const target = path.resolve(this.dataDir, ...rel.split('/'));
      if (!target.startsWith(path.resolve(this.dataDir) + path.sep)) return true; // Pfad außerhalb – ignorieren
      jobs.push({ target, data: read() });
      return true;
    });
    for (const j of jobs) {
      let current = null;
      try {
        current = await fsp.readFile(j.target);
      } catch {
        /* fehlt */
      }
      if (current && current.equals(j.data)) {
        unchanged++;
        continue;
      }
      await fsp.mkdir(path.dirname(j.target), { recursive: true });
      await fsp.writeFile(`${j.target}.~tmp`, j.data);
      await fsp.rename(`${j.target}.~tmp`, j.target);
      written++;
    }
    return { written, unchanged, safety: before.name || null };
  }
}

module.exports = { Backups, selectToKeep, MANIFEST };
