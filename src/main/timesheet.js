'use strict';
/**
 * Stundenzettel: ein JSON pro Monat im Datenordner (synchronisiert über OneDrive).
 *   <dataDir>/Stunden/2026-12.json
 *   <dataDir>/Stunden/einstellungen.json
 *
 * Export als .ods im Format der bisherigen Tabellen:
 *   Datum | Stunden | (leer) | Kunde | ToDos
 */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { createZip, readZipEntry } = require('./zip');

const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
const WEEKDAYS = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const monthName = (month) => `${MONTHS[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;
const fmtMinutes = (min) => `${Math.floor(min / 60)}:${String(min % 60).padStart(2, '0')}`;
const fmtDate = (iso) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(2, 4)}`;
const newId = () => crypto.randomBytes(6).toString('hex');

const xmlEsc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

function normalizeEntry(e) {
  return {
    id: typeof e.id === 'string' && e.id ? e.id : newId(),
    date: DATE_RE.test(e.date) ? e.date : '',
    minutes: Math.max(0, Math.round(Number(e.minutes) || 0)),
    customer: String(e.customer || '').trim(),
    description: String(e.description || '').trim(),
  };
}

function sortEntries(entries) {
  // Stabil nach Datum sortieren (Reihenfolge innerhalb eines Tages bleibt erhalten)
  return entries
    .map((e, i) => [e, i])
    .sort((a, b) => (a[0].date < b[0].date ? -1 : a[0].date > b[0].date ? 1 : a[1] - b[1]))
    .map(([e]) => e);
}

class Timesheets {
  constructor(dataDir) {
    this.dir = path.join(dataDir, 'Stunden');
  }

  file(month) {
    if (!MONTH_RE.test(month)) throw new Error('Ungültiger Monat');
    return path.join(this.dir, `${month}.json`);
  }

  async ensure() {
    await fsp.mkdir(this.dir, { recursive: true });
  }

  async listMonths() {
    await this.ensure();
    const out = [];
    for (const name of await fsp.readdir(this.dir)) {
      const m = name.match(/^(\d{4}-\d{2})\.json$/);
      if (!m || !MONTH_RE.test(m[1])) continue;
      try {
        const doc = await this.read(m[1]);
        out.push({ month: m[1], minutes: doc.entries.reduce((s, e) => s + e.minutes, 0), count: doc.entries.length });
      } catch {
        /* defekte Datei überspringen */
      }
    }
    return out.sort((a, b) => (a.month < b.month ? 1 : -1));
  }

  async read(month) {
    try {
      const raw = JSON.parse(await fsp.readFile(this.file(month), 'utf8'));
      const stat = await fsp.stat(this.file(month));
      return { month, entries: sortEntries((raw.entries || []).map(normalizeEntry)), updated: stat.mtimeMs };
    } catch (err) {
      if (err.code === 'ENOENT') return { month, entries: [], updated: 0 };
      throw err;
    }
  }

  async save(month, entries) {
    await this.ensure();
    const clean = sortEntries(entries.map(normalizeEntry).filter((e) => e.date && e.date.startsWith(month)));
    const full = this.file(month);
    if (!clean.length) {
      // Leere Monate nicht als Datei behalten
      await fsp.rm(full, { force: true });
      return { month, entries: [], updated: 0 };
    }
    const tmp = `${full}.~tmp`;
    await fsp.writeFile(tmp, JSON.stringify({ month, entries: clean }, null, 2) + '\n', 'utf8');
    await fsp.rename(tmp, full);
    const stat = await fsp.stat(full);
    return { month, entries: clean, updated: stat.mtimeMs };
  }

  /** Alle Einträge im Zeitraum [from, to] (ISO-Daten, inklusive), auch über Monatsgrenzen. */
  async range(from, to) {
    if (!DATE_RE.test(from) || !DATE_RE.test(to) || from > to) throw new Error('Ungültiger Zeitraum');
    const entries = [];
    for (const month of monthsBetween(from, to)) {
      for (const e of (await this.read(month)).entries) if (e.date >= from && e.date <= to) entries.push(e);
    }
    return { from, to, entries: sortEntries(entries) };
  }

  /**
   * Speichert die Einträge eines Zeitraums. Einträge der betroffenen Monate außerhalb
   * des Zeitraums bleiben unverändert.
   */
  async saveRange(from, to, entries) {
    if (!DATE_RE.test(from) || !DATE_RE.test(to) || from > to) throw new Error('Ungültiger Zeitraum');
    const inRange = entries.map(normalizeEntry).filter((e) => e.date >= from && e.date <= to);
    for (const month of monthsBetween(from, to)) {
      const doc = await this.read(month);
      const keep = doc.entries.filter((e) => e.date < from || e.date > to);
      await this.save(month, [...keep, ...inRange.filter((e) => e.date.startsWith(month))]);
    }
    return this.range(from, to);
  }

  async getSettings() {
    let s = {};
    try {
      s = JSON.parse(await fsp.readFile(path.join(this.dir, 'einstellungen.json'), 'utf8'));
    } catch {
      /* noch keine Einstellungen */
    }
    return { name: '', weekStart: 3, ...s };
  }

  async setSettings(patch) {
    await this.ensure();
    const next = { ...(await this.getSettings()), ...patch };
    await fsp.writeFile(path.join(this.dir, 'einstellungen.json'), JSON.stringify(next, null, 2) + '\n', 'utf8');
    return next;
  }

  /** Vorschläge für Kunde und Tätigkeit aus den letzten Monaten. */
  async suggestions() {
    const months = (await this.listMonths()).slice(0, 4);
    const customers = new Map();
    const descriptions = new Map();
    for (const { month } of months) {
      for (const e of (await this.read(month)).entries) {
        if (e.customer) customers.set(e.customer, (customers.get(e.customer) || 0) + 1);
        if (e.description && e.description.length <= 80) descriptions.set(e.description, (descriptions.get(e.description) || 0) + 1);
      }
    }
    const top = (m, n) => [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k]) => k);
    return { customers: top(customers, 50), descriptions: top(descriptions, 80) };
  }

  // -------------------------------------------------------------------------
  // Import bestehender .ods-Stundenzettel
  // -------------------------------------------------------------------------
  async importOds(filePaths) {
    const report = { files: [], added: 0, skipped: 0, fixed: [] };
    const byMonth = new Map();
    for (const fp of filePaths) {
      const rows = parseOdsRows(await fsp.readFile(fp));
      // Häufigsten Monat der Datei bestimmen, um Tippfehler im Jahr zu korrigieren (z. B. 30.10.96)
      const counts = new Map();
      rows.forEach((r) => counts.set(r.date.slice(0, 7), (counts.get(r.date.slice(0, 7)) || 0) + 1));
      const main = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
      for (const r of rows) {
        if (main && r.date.slice(5, 7) === main[0].slice(5, 7) && r.date.slice(0, 4) !== main[0].slice(0, 4)) {
          const fixedDate = main[0].slice(0, 4) + r.date.slice(4);
          report.fixed.push(`${path.basename(fp)}: ${fmtDate(r.date)} → ${fmtDate(fixedDate)}`);
          r.date = fixedDate;
        }
        const m = r.date.slice(0, 7);
        if (!byMonth.has(m)) byMonth.set(m, []);
        byMonth.get(m).push(r);
      }
      report.files.push({ file: path.basename(fp), rows: rows.length });
    }
    const months = [];
    for (const [month, rows] of byMonth) {
      const doc = await this.read(month);
      const key = (e) => `${e.date}|${e.minutes}|${e.description.trim().toLowerCase()}`;
      const existing = new Set(doc.entries.map(key));
      let added = 0;
      for (const r of rows) {
        const e = normalizeEntry(r);
        if (existing.has(key(e))) {
          report.skipped++;
          continue;
        }
        existing.add(key(e));
        doc.entries.push(e);
        added++;
      }
      if (added) await this.save(month, doc.entries);
      report.added += added;
      months.push({ month, name: monthName(month), added });
    }
    report.months = months.sort((a, b) => (a.month < b.month ? -1 : 1));
    return report;
  }

  // -------------------------------------------------------------------------
  // Export
  // -------------------------------------------------------------------------
  async exportOds(month, filePath) {
    const doc = await this.read(month);
    const buf = buildOds(month, doc.entries);
    await fsp.writeFile(filePath, buf);
    return filePath;
  }

  async pdfHtml(month) {
    const doc = await this.read(month);
    const settings = await this.getSettings();
    return buildPdfHtml({ title: 'Stundenzettel', subtitle: monthName(month), entries: doc.entries, name: settings.name || '' });
  }

  async pdfHtmlRange(from, to) {
    const { entries } = await this.range(from, to);
    const settings = await this.getSettings();
    return buildPdfHtml({ title: 'Wochenbericht', subtitle: rangeLabel(from, to), entries, name: settings.name || '' });
  }
}

function monthsBetween(from, to) {
  const out = [];
  let y = Number(from.slice(0, 4));
  let m = Number(from.slice(5, 7));
  const endKey = to.slice(0, 7);
  for (;;) {
    const key = `${y}-${String(m).padStart(2, '0')}`;
    out.push(key);
    if (key >= endKey || out.length > 24) break;
    m++;
    if (m > 12) {
      m = 1;
      y++;
    }
  }
  return out;
}

/** "Mi 25.11. – Di 01.12.2026" */
function rangeLabel(from, to) {
  const wd = (iso) => WEEKDAYS[new Date(iso + 'T12:00:00').getDay()];
  const short = (iso) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.`;
  const sameYear = from.slice(0, 4) === to.slice(0, 4);
  return `${wd(from)} ${short(from)}${sameYear ? '' : from.slice(0, 4)} – ${wd(to)} ${short(to)}${to.slice(0, 4)}`;
}

// ---------------------------------------------------------------------------
// ODS lesen
// ---------------------------------------------------------------------------
function unesc(s) {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function cellText(inner) {
  if (!inner) return '';
  const paras = inner.match(/<text:p[^>]*>[\s\S]*?<\/text:p>|<text:p[^>]*\/>/g) || [];
  return paras
    .map((p) =>
      unesc(
        p
          .replace(/<text:s(?: text:c="(\d+)")?\/>/g, (_, c) => ' '.repeat(Number(c) || 1))
          .replace(/<text:tab\/>/g, ' ')
          .replace(/<text:line-break\/>/g, ' ')
          .replace(/<[^>]+>/g, '')
      )
    )
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function attr(s, n) {
  const m = s.match(new RegExp(`${n}="([^"]*)"`));
  return m ? m[1] : null;
}

/** Wandelt "PT08H30M00S" in Minuten um. */
function durationToMinutes(iso) {
  const m = String(iso).match(/^-?P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?$/);
  if (!m) return 0;
  return (Number(m[1]) || 0) * 1440 + (Number(m[2]) || 0) * 60 + (Number(m[3]) || 0) + Math.round((Number(m[4]) || 0) / 60);
}

/** Liest Zeilen (Datum, Stunden, Kunde, Beschreibung) aus der ersten Tabelle einer .ods-Datei. */
function parseOdsRows(buf) {
  const xml = readZipEntry(buf, 'content.xml');
  if (!xml) throw new Error('content.xml fehlt – keine ODS-Datei?');
  const content = xml.toString('utf8');
  const table = content.match(/<table:table [^>]*>([\s\S]*?)<\/table:table>/);
  if (!table) return [];
  const rows = [];
  for (const rm of table[1].matchAll(/<table:table-row(?: [^>]*)?>([\s\S]*?)<\/table:table-row>/g)) {
    const cells = [];
    for (const cm of rm[1].matchAll(/<table:(?:covered-)?table-cell( [^>]*?)?(?:\/>|>([\s\S]*?)<\/table:(?:covered-)?table-cell>)/g)) {
      const a = cm[1] || '';
      const rep = Math.min(Number(attr(a, 'table:number-columns-repeated') || 1), 10);
      const cell = {
        type: attr(a, 'office:value-type'),
        date: attr(a, 'office:date-value'),
        time: attr(a, 'office:time-value'),
        value: attr(a, 'office:value'),
        text: cellText(cm[2]),
      };
      for (let i = 0; i < rep && cells.length < 8; i++) cells.push(cell);
      if (cells.length >= 8) break;
    }
    const [A, B, , D, E] = cells;
    if (!A || A.type !== 'date' || !A.date) continue; // Kopfzeile oder leer
    let minutes = 0;
    if (B) {
      if (B.type === 'time' && B.time) minutes = durationToMinutes(B.time);
      else if ((B.type === 'float' || B.type === 'percentage') && B.value) minutes = Math.round(Number(B.value) * 60);
      else if (B.text) minutes = parseDurationText(B.text);
    }
    rows.push({
      date: A.date.slice(0, 10),
      minutes,
      customer: D ? D.text : '',
      description: E ? E.text : '',
    });
  }
  return rows;
}

/** "1:30", "1,5", "1.5", "90m", "8h" -> Minuten */
function parseDurationText(text) {
  const t = String(text).trim().toLowerCase().replace(/\s+/g, '');
  if (!t) return NaN;
  let m = t.match(/^(\d{1,3}):(\d{1,2})(?::\d{1,2})?$/);
  if (m) return Number(m[1]) * 60 + Number(m[2]);
  m = t.match(/^(\d+)h(\d{1,2})(?:m(?:in)?)?$/);
  if (m) return Number(m[1]) * 60 + Number(m[2]);
  m = t.match(/^(\d+)(?:m|min)$/);
  if (m) return Number(m[1]);
  m = t.match(/^(\d+(?:[.,]\d+)?)(?:h|std)?$/);
  if (m) return Math.round(Number(m[1].replace(',', '.')) * 60);
  return NaN;
}

// ---------------------------------------------------------------------------
// ODS schreiben
// ---------------------------------------------------------------------------
const NS = [
  'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"',
  'xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0"',
  'xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"',
  'xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"',
  'xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"',
  'xmlns:number="urn:oasis:names:tc:opendocument:xmlns:datastyle:1.0"',
  'xmlns:of="urn:oasis:names:tc:opendocument:xmlns:of:1.2"',
  'xmlns:meta="urn:oasis:names:tc:opendocument:xmlns:meta:1.0"',
  'xmlns:dc="http://purl.org/dc/elements/1.1/"',
].join(' ');

function isoDuration(min) {
  return `PT${String(Math.floor(min / 60)).padStart(2, '0')}H${String(min % 60).padStart(2, '0')}M00S`;
}

function buildOds(month, entries) {
  const sheetName = monthName(month);
  const head = (t) => `<table:table-cell table:style-name="ceHead" office:value-type="string"><text:p>${xmlEsc(t)}</text:p></table:table-cell>`;
  const str = (t, style = 'ceText') =>
    t ? `<table:table-cell table:style-name="${style}" office:value-type="string"><text:p>${xmlEsc(t)}</text:p></table:table-cell>` : `<table:table-cell table:style-name="${style}"/>`;

  const rows = [
    `<table:table-row table:style-name="ro1">${head('Datum')}${head('Stunden')}<table:table-cell table:style-name="ceHead"/>${head('Kunde')}${head('ToDos')}</table:table-row>`,
  ];
  for (const e of entries) {
    rows.push(
      `<table:table-row table:style-name="ro1">` +
        `<table:table-cell table:style-name="ceDate" office:value-type="date" office:date-value="${e.date}"><text:p>${fmtDate(e.date)}</text:p></table:table-cell>` +
        `<table:table-cell table:style-name="ceTime" office:value-type="time" office:time-value="${isoDuration(e.minutes)}"><text:p>${fmtMinutes(e.minutes)}</text:p></table:table-cell>` +
        `<table:table-cell table:style-name="ceText"/>` +
        str(e.customer) +
        str(e.description, 'ceWrap') +
        `</table:table-row>`
    );
  }
  const total = entries.reduce((s, e) => s + e.minutes, 0);
  const last = entries.length + 1;
  rows.push(`<table:table-row table:style-name="ro1"><table:table-cell table:number-columns-repeated="5"/></table:table-row>`);
  rows.push(
    `<table:table-row table:style-name="ro1">` +
      `<table:table-cell table:style-name="ceSumLabel" office:value-type="string"><text:p>Summe</text:p></table:table-cell>` +
      `<table:table-cell table:style-name="ceSumTime" office:value-type="time" office:time-value="${isoDuration(total)}"` +
      (entries.length ? ` table:formula="of:=SUM([.B2:.B${last}])"` : '') +
      `><text:p>${fmtMinutes(total)}</text:p></table:table-cell>` +
      `<table:table-cell table:number-columns-repeated="3"/></table:table-row>`
  );

  const content = `<?xml version="1.0" encoding="UTF-8"?>
<office:document-content ${NS} office:version="1.3">
<office:font-face-decls/>
<office:automatic-styles>
<style:style style:name="coDate" style:family="table-column"><style:table-column-properties fo:break-before="auto" style:column-width="2.3cm"/></style:style>
<style:style style:name="coHours" style:family="table-column"><style:table-column-properties fo:break-before="auto" style:column-width="2.1cm"/></style:style>
<style:style style:name="coC" style:family="table-column"><style:table-column-properties fo:break-before="auto" style:column-width="0.8cm"/></style:style>
<style:style style:name="coCust" style:family="table-column"><style:table-column-properties fo:break-before="auto" style:column-width="3.2cm"/></style:style>
<style:style style:name="coDesc" style:family="table-column"><style:table-column-properties fo:break-before="auto" style:column-width="14cm"/></style:style>
<style:style style:name="ro1" style:family="table-row"><style:table-row-properties style:use-optimal-row-height="true"/></style:style>
<number:date-style style:name="NDate"><number:day number:style="long"/><number:text>.</number:text><number:month number:style="long"/><number:text>.</number:text><number:year/></number:date-style>
<number:time-style style:name="NTime" number:truncate-on-overflow="false"><number:hours number:style="long"/><number:text>:</number:text><number:minutes number:style="long"/></number:time-style>
<style:style style:name="ceHead" style:family="table-cell" style:parent-style-name="Default"><style:text-properties fo:font-size="12pt" fo:font-weight="bold" style:font-weight-asian="bold" style:font-weight-complex="bold"/></style:style>
<style:style style:name="ceText" style:family="table-cell" style:parent-style-name="Default"><style:table-cell-properties style:vertical-align="top"/></style:style>
<style:style style:name="ceWrap" style:family="table-cell" style:parent-style-name="Default"><style:table-cell-properties fo:wrap-option="wrap" style:vertical-align="top"/></style:style>
<style:style style:name="ceDate" style:family="table-cell" style:parent-style-name="Default" style:data-style-name="NDate"><style:table-cell-properties style:vertical-align="top"/></style:style>
<style:style style:name="ceTime" style:family="table-cell" style:parent-style-name="Default" style:data-style-name="NTime"><style:table-cell-properties style:vertical-align="top"/></style:style>
<style:style style:name="ceSumLabel" style:family="table-cell" style:parent-style-name="Default"><style:text-properties fo:font-weight="bold" style:font-weight-asian="bold" style:font-weight-complex="bold"/></style:style>
<style:style style:name="ceSumTime" style:family="table-cell" style:parent-style-name="Default" style:data-style-name="NTime"><style:text-properties fo:font-weight="bold" style:font-weight-asian="bold" style:font-weight-complex="bold"/></style:style>
</office:automatic-styles>
<office:body>
<office:spreadsheet>
<table:table table:name="${xmlEsc(sheetName)}">
<table:table-column table:style-name="coDate" table:default-cell-style-name="Default"/>
<table:table-column table:style-name="coHours" table:default-cell-style-name="Default"/>
<table:table-column table:style-name="coC" table:default-cell-style-name="Default"/>
<table:table-column table:style-name="coCust" table:default-cell-style-name="Default"/>
<table:table-column table:style-name="coDesc" table:default-cell-style-name="Default"/>
${rows.join('\n')}
</table:table>
</office:spreadsheet>
</office:body>
</office:document-content>
`;

  const styles = `<?xml version="1.0" encoding="UTF-8"?>
<office:document-styles ${NS} office:version="1.3">
<office:styles>
<style:default-style style:family="table-cell"><style:text-properties fo:font-size="10pt" style:font-name="Liberation Sans" fo:language="de" fo:country="DE"/></style:default-style>
<style:style style:name="Default" style:family="table-cell"/>
</office:styles>
<office:automatic-styles>
<style:page-layout style:name="pm1"><style:page-layout-properties fo:page-width="29.7cm" fo:page-height="21cm" style:print-orientation="landscape" fo:margin-top="1cm" fo:margin-bottom="1cm" fo:margin-left="1.5cm" fo:margin-right="1.5cm" style:scale-to-X="1" style:scale-to-Y="0"/>
<style:header-style><style:header-footer-properties fo:min-height="0.6cm" fo:margin-bottom="0.3cm"/></style:header-style>
<style:footer-style><style:header-footer-properties fo:min-height="0.6cm" fo:margin-top="0.3cm"/></style:footer-style>
</style:page-layout>
</office:automatic-styles>
<office:master-styles>
<style:master-page style:name="Default" style:page-layout-name="pm1">
<style:header><text:p>Stundenzettel <text:sheet-name>${xmlEsc(sheetName)}</text:sheet-name></text:p></style:header>
<style:footer><text:p>Seite <text:page-number>1</text:page-number> / <text:page-count>1</text:page-count></text:p></style:footer>
</style:master-page>
</office:master-styles>
</office:document-styles>
`;

  const meta = `<?xml version="1.0" encoding="UTF-8"?>
<office:document-meta ${NS} office:version="1.3"><office:meta><meta:generator>noteSnippets</meta:generator><dc:title>Stundenzettel ${xmlEsc(sheetName)}</dc:title></office:meta></office:document-meta>
`;

  const manifest = `<?xml version="1.0" encoding="UTF-8"?>
<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.3">
 <manifest:file-entry manifest:full-path="/" manifest:version="1.3" manifest:media-type="application/vnd.oasis.opendocument.spreadsheet"/>
 <manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/>
 <manifest:file-entry manifest:full-path="styles.xml" manifest:media-type="text/xml"/>
 <manifest:file-entry manifest:full-path="meta.xml" manifest:media-type="text/xml"/>
</manifest:manifest>
`;

  return createZip([
    { name: 'mimetype', data: 'application/vnd.oasis.opendocument.spreadsheet', store: true },
    { name: 'content.xml', data: content },
    { name: 'styles.xml', data: styles },
    { name: 'meta.xml', data: meta },
    { name: 'META-INF/manifest.xml', data: manifest },
  ]);
}

// ---------------------------------------------------------------------------
// PDF (HTML, das im Hauptprozess per printToPDF gedruckt wird)
// ---------------------------------------------------------------------------
function buildPdfHtml({ title, subtitle, entries, name }) {
  const total = entries.reduce((s, e) => s + e.minutes, 0);
  const days = new Set(entries.map((e) => e.date)).size;
  let prevDate = null;
  const rows = entries
    .map((e) => {
      const newDay = e.date !== prevDate;
      prevDate = e.date;
      const wd = WEEKDAYS[new Date(e.date + 'T12:00:00').getDay()];
      return `<tr class="${newDay ? 'day' : ''}">
        <td class="date">${newDay ? `<span class="wd">${wd}</span> ${fmtDate(e.date)}` : ''}</td>
        <td class="num">${fmtMinutes(e.minutes)}</td>
        <td>${xmlEsc(e.customer)}</td>
        <td>${xmlEsc(e.description)}</td>
      </tr>`;
    })
    .join('');
  return `<!DOCTYPE html><html lang="de"><head><meta charset="utf-8"><title>${xmlEsc(title)} ${xmlEsc(subtitle)}</title>
<style>
  @page { size: A4 portrait; }
  * { box-sizing: border-box; }
  body { font-family: "Segoe UI", Arial, sans-serif; font-size: 9.5pt; color: #1f2328; margin: 0; }
  header { display: flex; justify-content: space-between; align-items: flex-end; border-bottom: 2px solid #1f2328; padding-bottom: 6pt; margin-bottom: 10pt; }
  h1 { font-size: 17pt; margin: 0; }
  .sub { color: #555; font-size: 11pt; margin-top: 2pt; }
  .who { text-align: right; font-size: 10.5pt; }
  table { width: 100%; border-collapse: collapse; }
  thead th { text-align: left; font-size: 9pt; text-transform: uppercase; letter-spacing: .03em; color: #555; border-bottom: 1px solid #999; padding: 4pt 6pt; }
  td { padding: 3.5pt 6pt; vertical-align: top; border-bottom: 1px solid #e3e3e3; }
  tr.day td { border-top: 1px solid #bbb; }
  tr { page-break-inside: avoid; }
  .date { white-space: nowrap; width: 72pt; }
  .wd { color: #777; display: inline-block; width: 16pt; }
  .num { text-align: right; white-space: nowrap; width: 46pt; font-variant-numeric: tabular-nums; }
  th.num { text-align: right; }
  .cust { width: 70pt; }
  tfoot td { border-top: 2px solid #1f2328; border-bottom: 0; font-weight: 700; padding-top: 6pt; }
  .summary { margin-top: 10pt; color: #555; }
</style></head><body>
<header>
  <div><h1>${xmlEsc(title)}</h1><div class="sub">${xmlEsc(subtitle)}</div></div>
  <div class="who">${xmlEsc(name)}</div>
</header>
<table>
  <thead><tr><th>Datum</th><th class="num">Stunden</th><th class="cust">Kunde</th><th>Tätigkeit</th></tr></thead>
  <tbody>${rows || '<tr><td colspan="4">Keine Einträge</td></tr>'}</tbody>
  <tfoot><tr><td>Summe</td><td class="num">${fmtMinutes(total)}</td><td colspan="2"></td></tr></tfoot>
</table>
<div class="summary">${days} Arbeitstage · ${entries.length} Einträge · Gesamt ${fmtMinutes(total)} Stunden</div>
</body></html>`;
}

module.exports = { Timesheets, monthName, rangeLabel, parseDurationText, parseOdsRows, buildOds, fmtMinutes, MONTHS };
