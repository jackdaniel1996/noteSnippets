'use strict';
/**
 * Dateibasierter Speicher.
 *
 * Aufbau des Datenordners (z. B. im OneDrive):
 *   <dataDir>/Notizen/<Ordner>/<Titel>.html   – eine Notiz pro Datei (lesbares HTML)
 *   <dataDir>/Snippets/<Ordner>/<Titel>.json  – ein Snippet pro Datei
 *   <dataDir>/Notizen/<Ordner>/geschuetzt-<id>.nsenc – geschützte Notiz (verschlüsselt,
 *     auch der Titel; siehe vault.js). Der Dateiname verrät nichts über den Inhalt.
 *
 * Einträge werden über ihren relativen Pfad (mit "/") innerhalb des Bereichs adressiert.
 * Jede Notiz liegt in einer eigenen Datei, damit OneDrive Änderungen an
 * unterschiedlichen Notizen auf mehreren Rechnern ohne Konflikte abgleichen kann.
 */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { isConflictName } = require('./onedrive');

const SECTIONS = {
  notes: { dir: 'Notizen', ext: '.html' },
  snippets: { dir: 'Snippets', ext: '.json' },
};

/** Endung geschützter (verschlüsselter) Notizen. */
const ENC_EXT = '.nsenc';
const LOCKED_TITLE = 'Geschützte Notiz';
const isEnc = (p) => p.toLowerCase().endsWith(ENC_EXT);

const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i;

function sanitizeName(name, fallback = 'Unbenannt') {
  let n = String(name || '')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '');
  if (n.length > 80) n = n.slice(0, 80).trim();
  if (!n) n = fallback;
  if (RESERVED.test(n)) n += '_';
  return n;
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function unescapeHtml(s) {
  return String(s)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

function htmlToText(html) {
  return unescapeHtml(
    String(html)
      .replace(/<(br|\/p|\/li|\/h\d|\/div|\/pre|\/blockquote)\b[^>]*>/gi, '\n')
      .replace(/<[^>]+>/g, '')
  ).replace(/\n{3,}/g, '\n\n').trim();
}

function serializeNote(doc) {
  const created = doc.created || new Date().toISOString();
  return `<!DOCTYPE html>
<html lang="de">
<head>
<meta charset="utf-8">
<title>${escapeHtml(doc.title || 'Unbenannt')}</title>
<meta name="created" content="${escapeHtml(created)}">
<meta name="generator" content="noteSnippets">
<style>body{font-family:"Segoe UI",sans-serif;max-width:820px;margin:2em auto;padding:0 1em;line-height:1.55}pre{background:#f3f3f3;padding:.8em;border-radius:6px;overflow:auto}code{font-family:Consolas,monospace}blockquote{border-left:3px solid #ccc;margin-left:0;padding-left:1em;color:#555}ul[data-type=checklist]{list-style:none;padding-left:.4em}ul[data-type=checklist] li::before{content:"\\2610  "}ul[data-type=checklist] li[data-checked=true]::before{content:"\\2611  "}</style>
</head>
<body>
${doc.content || ''}
</body>
</html>
`;
}

function parseNote(raw, fallbackTitle) {
  const titleM = raw.match(/<title>([\s\S]*?)<\/title>/i);
  const createdM = raw.match(/<meta\s+name="created"\s+content="([^"]*)"/i);
  const bodyM = raw.match(/<body[^>]*>([\s\S]*)<\/body>/i);
  return {
    title: titleM ? unescapeHtml(titleM[1]).trim() || fallbackTitle : fallbackTitle,
    created: createdM ? unescapeHtml(createdM[1]) : null,
    content: (bodyM ? bodyM[1] : raw).trim(),
  };
}

function serializeSnippet(doc) {
  return JSON.stringify(
    {
      title: doc.title || 'Unbenannt',
      language: doc.language || 'auto',
      tags: Array.isArray(doc.tags) ? doc.tags : [],
      description: doc.description || '',
      code: doc.code || '',
      created: doc.created || new Date().toISOString(),
    },
    null,
    2
  ) + '\n';
}

function parseSnippet(raw, fallbackTitle) {
  let d = {};
  try {
    d = JSON.parse(raw);
  } catch {
    d = { code: raw };
  }
  return {
    title: d.title || fallbackTitle,
    language: d.language || 'auto',
    tags: Array.isArray(d.tags) ? d.tags : [],
    description: d.description || '',
    code: d.code || '',
    created: d.created || null,
  };
}

class Store {
  /**
   * @param {string} dataDir
   * @param {{ trash?: (absPath: string) => Promise<void> }} [opts]
   */
  constructor(dataDir, opts = {}) {
    this.dataDir = dataDir;
    this.trash = opts.trash || ((p) => fsp.rm(p, { recursive: true, force: true }));
    this.vault = opts.vault || null;
  }

  /** Inhalt einer geschützten Notiz – oder nur Platzhalter, solange der Tresor gesperrt ist. */
  readProtected(raw) {
    if (!this.vault || !this.vault.unlocked) return { title: LOCKED_TITLE, content: '', created: null, locked: true };
    try {
      const d = this.vault.decrypt(raw);
      return { title: d.title || 'Unbenannt', content: d.content || '', created: d.created || null, locked: false };
    } catch {
      return { title: `${LOCKED_TITLE} (nicht lesbar)`, content: '', created: null, locked: true, unreadable: true };
    }
  }

  encryptNote(doc) {
    if (!this.vault) throw new Error('Kein Tresor verfügbar');
    return this.vault.encrypt({ title: doc.title || 'Unbenannt', content: doc.content || '', created: doc.created || new Date().toISOString() });
  }

  async newProtectedFile(dirAbs) {
    for (;;) {
      const candidate = path.join(dirAbs, `geschuetzt-${crypto.randomBytes(5).toString('hex')}${ENC_EXT}`);
      if (!fs.existsSync(candidate)) return candidate;
    }
  }

  sectionRoot(section) {
    const s = SECTIONS[section];
    if (!s) throw new Error(`Unbekannter Bereich: ${section}`);
    return path.join(this.dataDir, s.dir);
  }

  /** Wandelt einen relativen Pfad sicher in einen absoluten Pfad um. */
  abs(section, rel = '') {
    const root = this.sectionRoot(section);
    const p = path.resolve(root, ...String(rel || '').split('/').filter(Boolean));
    if (p !== root && !p.startsWith(root + path.sep)) throw new Error('Ungültiger Pfad');
    return p;
  }

  rel(section, absPath) {
    return path.relative(this.sectionRoot(section), absPath).split(path.sep).join('/');
  }

  /** Legt die Ordnerstruktur an. Gibt true zurück, wenn der Datenordner neu ist. */
  async ensure() {
    const isNew = !fs.existsSync(this.dataDir);
    for (const key of Object.keys(SECTIONS)) {
      await fsp.mkdir(this.sectionRoot(key), { recursive: true });
    }
    return isNew;
  }

  async tree(section) {
    const ext = SECTIONS[section].ext;
    const walk = async (dirAbs) => {
      let entries = [];
      try {
        entries = await fsp.readdir(dirAbs, { withFileTypes: true });
      } catch {
        return [];
      }
      const folders = [];
      const items = [];
      for (const e of entries) {
        if (e.name.startsWith('.') || e.name.startsWith('~')) continue;
        const full = path.join(dirAbs, e.name);
        if (e.isDirectory()) {
          folders.push({
            type: 'folder',
            name: e.name,
            path: this.rel(section, full),
            children: await walk(full),
          });
        } else if (e.isFile() && section === 'notes' && isEnc(e.name)) {
          try {
            const [raw, stat] = await Promise.all([fsp.readFile(full, 'utf8'), fsp.stat(full)]);
            const n = this.readProtected(raw);
            items.push({
              type: 'item',
              path: this.rel(section, full),
              updated: stat.mtimeMs,
              title: n.title,
              protected: true,
              locked: n.locked,
              text: n.locked ? '' : htmlToText(n.content).slice(0, 20000),
            });
          } catch {
            /* evtl. gerade gesperrt */
          }
        } else if (e.isFile() && e.name.toLowerCase().endsWith(ext)) {
          try {
            const [raw, stat] = await Promise.all([fsp.readFile(full, 'utf8'), fsp.stat(full)]);
            const base = e.name.slice(0, -ext.length);
            const item = { type: 'item', path: this.rel(section, full), updated: stat.mtimeMs };
            if (isConflictName(e.name)) item.conflict = true;
            if (section === 'notes') {
              const n = parseNote(raw, base);
              item.title = n.title;
              item.text = htmlToText(n.content).slice(0, 20000);
            } else {
              const s = parseSnippet(raw, base);
              item.title = s.title;
              item.language = s.language;
              item.tags = s.tags;
              item.text = [s.tags.join(' '), s.description, s.code].join('\n').slice(0, 20000);
            }
            items.push(item);
          } catch {
            /* Datei evtl. gerade von OneDrive gesperrt – beim nächsten Durchlauf erneut */
          }
        }
      }
      const coll = new Intl.Collator('de', { numeric: true, sensitivity: 'base' });
      folders.sort((a, b) => coll.compare(a.name, b.name));
      items.sort((a, b) => coll.compare(a.title, b.title));
      return [...folders, ...items];
    };
    return walk(this.sectionRoot(section));
  }

  async read(section, rel) {
    const full = this.abs(section, rel);
    const [raw, stat] = await Promise.all([fsp.readFile(full, 'utf8'), fsp.stat(full)]);
    if (section === 'notes' && isEnc(full)) {
      const n = this.readProtected(raw);
      return { ...n, protected: true, path: rel, updated: stat.mtimeMs };
    }
    const base = path.basename(full, SECTIONS[section].ext);
    const doc = section === 'notes' ? parseNote(raw, base) : parseSnippet(raw, base);
    return { ...doc, path: rel, updated: stat.mtimeMs };
  }

  async uniqueFile(section, dirAbs, title, ignoreAbs) {
    const ext = SECTIONS[section].ext;
    const base = sanitizeName(title);
    for (let i = 1; ; i++) {
      const candidate = path.join(dirAbs, (i === 1 ? base : `${base} (${i})`) + ext);
      if (ignoreAbs && candidate.toLowerCase() === ignoreAbs.toLowerCase()) return candidate;
      if (!fs.existsSync(candidate)) return candidate;
    }
  }

  async uniqueDir(dirAbs, name, ignoreAbs) {
    const base = sanitizeName(name, 'Neuer Ordner');
    for (let i = 1; ; i++) {
      const candidate = path.join(dirAbs, i === 1 ? base : `${base} (${i})`);
      if (ignoreAbs && candidate.toLowerCase() === ignoreAbs.toLowerCase()) return candidate;
      if (!fs.existsSync(candidate)) return candidate;
    }
  }

  serialize(section, doc) {
    return section === 'notes' ? serializeNote(doc) : serializeSnippet(doc);
  }

  async writeAtomic(full, data) {
    const tmp = `${full}.~tmp`;
    await fsp.writeFile(tmp, data, 'utf8');
    await fsp.rename(tmp, full);
  }

  async create(section, folderRel, doc, opts = {}) {
    const dir = this.abs(section, folderRel);
    await fsp.mkdir(dir, { recursive: true });
    const created = new Date().toISOString();
    const protect = section === 'notes' && opts.protected;
    if (protect && this.vault) this.vault.requireKey();
    const full = protect ? await this.newProtectedFile(dir) : await this.uniqueFile(section, dir, doc.title);
    await this.writeAtomic(full, protect ? this.encryptNote({ ...doc, created }) : this.serialize(section, { ...doc, created }));
    const stat = await fsp.stat(full);
    return { path: this.rel(section, full), updated: stat.mtimeMs, created };
  }

  /** Speichert und benennt die Datei um, falls sich der Titel geändert hat. */
  async save(section, rel, doc) {
    let full = this.abs(section, rel);
    if (section === 'notes' && isEnc(full)) {
      // Geschützt: Dateiname bleibt neutral, Titel steckt verschlüsselt im Inhalt
      await this.writeAtomic(full, this.encryptNote(doc));
      const stat = await fsp.stat(full);
      return { path: rel, updated: stat.mtimeMs };
    }
    const ext = SECTIONS[section].ext;
    const currentBase = path.basename(full, ext);
    const wanted = sanitizeName(doc.title);
    const strip = (s) => s.replace(/ \(\d+\)$/, '');
    if (strip(currentBase) !== wanted && fs.existsSync(full)) {
      const target = await this.uniqueFile(section, path.dirname(full), doc.title, full);
      if (target !== full) {
        await fsp.rename(full, target);
        full = target;
      }
    }
    await this.writeAtomic(full, this.serialize(section, doc));
    const stat = await fsp.stat(full);
    return { path: this.rel(section, full), updated: stat.mtimeMs };
  }

  async createFolder(section, parentRel, name) {
    const parent = this.abs(section, parentRel);
    const full = await this.uniqueDir(parent, name);
    await fsp.mkdir(full, { recursive: true });
    return { path: this.rel(section, full) };
  }

  async renameFolder(section, rel, name) {
    const full = this.abs(section, rel);
    if (full === this.sectionRoot(section)) throw new Error('Der Hauptordner kann nicht umbenannt werden.');
    const target = await this.uniqueDir(path.dirname(full), name, full);
    if (target !== full) await fsp.rename(full, target);
    return { path: this.rel(section, target) };
  }

  /** Verschiebt eine Notiz oder einen Ordner in einen anderen Ordner. */
  async move(section, rel, targetFolderRel) {
    const src = this.abs(section, rel);
    const destDir = this.abs(section, targetFolderRel);
    if (src === this.sectionRoot(section)) throw new Error('Ungültig');
    if (destDir === src || destDir.startsWith(src + path.sep)) {
      throw new Error('Ein Ordner kann nicht in sich selbst verschoben werden.');
    }
    if (path.dirname(src) === destDir) return { path: rel };
    const stat = await fsp.stat(src);
    let dest;
    if (stat.isDirectory()) {
      dest = await this.uniqueDir(destDir, path.basename(src));
    } else if (isEnc(src)) {
      dest = path.join(destDir, path.basename(src));
      if (fs.existsSync(dest)) dest = await this.newProtectedFile(destDir);
    } else {
      const ext = SECTIONS[section].ext;
      dest = await this.uniqueFile(section, destDir, path.basename(src, ext));
    }
    await fsp.rename(src, dest);
    return { path: this.rel(section, dest) };
  }

  /**
   * Schützt eine Notiz: verschlüsselt sie in eine neue Datei und löscht das
   * unverschlüsselte Original endgültig (nicht in den Papierkorb).
   */
  async protect(rel) {
    const full = this.abs('notes', rel);
    if (isEnc(full)) return { path: rel };
    if (this.vault) this.vault.requireKey();
    const raw = await fsp.readFile(full, 'utf8');
    const doc = parseNote(raw, path.basename(full, SECTIONS.notes.ext));
    const target = await this.newProtectedFile(path.dirname(full));
    await this.writeAtomic(target, this.encryptNote(doc));
    await fsp.rm(full, { force: true });
    return { path: this.rel('notes', target) };
  }

  /** Hebt den Schutz auf: speichert die Notiz wieder als lesbare HTML-Datei. */
  async unprotect(rel) {
    const full = this.abs('notes', rel);
    if (!isEnc(full)) return { path: rel };
    const doc = this.vault.decrypt(await fsp.readFile(full, 'utf8'));
    const target = await this.uniqueFile('notes', path.dirname(full), doc.title);
    await this.writeAtomic(target, serializeNote(doc));
    await fsp.rm(full, { force: true });
    return { path: this.rel('notes', target) };
  }

  async remove(section, rel) {
    const full = this.abs(section, rel);
    if (full === this.sectionRoot(section)) throw new Error('Der Hauptordner kann nicht gelöscht werden.');
    await this.trash(full);
  }
}

module.exports = { Store, SECTIONS, ENC_EXT, sanitizeName, parseNote, serializeNote, htmlToText };
