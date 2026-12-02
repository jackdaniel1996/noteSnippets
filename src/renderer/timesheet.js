// Stundenzettel-Ansicht: Monat anzeigen, Einträge erfassen/bearbeiten, exportieren.
import { icon } from './icons.js';

const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
const WEEKDAYS = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];

const $ = (sel) => document.querySelector(sel);
const esc = (s) =>
  String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const pad = (n) => String(n).padStart(2, '0');

export const fmtMinutes = (min) => `${Math.floor(min / 60)}:${pad(min % 60)}`;
const monthName = (m) => `${MONTHS[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;
const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const shiftMonth = (m, delta) => {
  const d = new Date(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1 + delta, 1);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
};
const daysInMonth = (m) => new Date(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0).getDate();
const fmtDate = (iso) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;
const WD_SHORT = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
const weekday = (iso) => new Date(iso + 'T12:00:00').getDay();
const addDays = (iso, n) => {
  const d = new Date(iso + 'T12:00:00');
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
/** Woche (7 Tage), die am Wochentag `ws` (0 = So … 3 = Mi) beginnt und `iso` enthält. */
const weekOf = (iso, ws) => {
  const from = addDays(iso, -((weekday(iso) - ws + 7) % 7));
  return { from, to: addDays(from, 6) };
};
/** "Mi 25.11. – Di 01.12.2026" */
const rangeLabel = (from, to) => {
  const short = (iso) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.`;
  const sameYear = from.slice(0, 4) === to.slice(0, 4);
  return `${WD_SHORT[weekday(from)]} ${short(from)}${sameYear ? '' : from.slice(0, 4)} – ${WD_SHORT[weekday(to)]} ${short(to)}${to.slice(0, 4)}`;
};

/** "1:30", "1,5", "1.5", "90m", "8h", "2h15" -> Minuten (NaN bei ungültiger Eingabe) */
export function parseDuration(text) {
  const t = String(text).trim().toLowerCase().replace(/\s+/g, '');
  if (!t) return NaN;
  let m = t.match(/^(\d{1,3}):(\d{1,2})$/);
  if (m) return Number(m[2]) < 60 ? Number(m[1]) * 60 + Number(m[2]) : NaN;
  m = t.match(/^(\d+)h(\d{1,2})(?:m(?:in)?)?$/);
  if (m) return Number(m[1]) * 60 + Number(m[2]);
  m = t.match(/^(\d+)(?:m|min)$/);
  if (m) return Number(m[1]);
  m = t.match(/^(\d+(?:[.,]\d+)?)(?:h|std)?$/);
  if (m) return Math.round(Number(m[1].replace(',', '.')) * 60);
  return NaN;
}

export class TimesheetView {
  constructor({ api, toast, sidebar }) {
    this.api = api;
    this.toast = toast;
    this.sidebar = sidebar;
    this.month = todayIso().slice(0, 7);
    this.mode = 'month'; // 'month' | 'week'
    try {
      if (localStorage.getItem('ns.tsMode') === 'week') this.mode = 'week';
    } catch {
      /* egal */
    }
    this.weekStart = 3; // Mittwoch
    this.from = null;
    this.to = null;
    this.entries = [];
    this.months = [];
    this.visible = false;
    this.dirty = false;
    this.saving = 0;
    this.lastSaveAt = 0;
    this.saveTimer = null;
    this.saveChain = Promise.resolve();
    this.bind();
  }

  // ---------------------------------------------------------------------------
  // Anzeigen / Laden
  // ---------------------------------------------------------------------------
  async show() {
    this.visible = true;
    $('#timesheet-view').hidden = false;
    await this.loadSettings();
    if (this.mode === 'week') await this.loadWeek(this.from || this.defaultWeek().from);
    else await this.load(this.month);
    this.loadSuggestions();
  }

  /** Am Meeting-Tag selbst die gerade abgeschlossene Woche zeigen, sonst die laufende. */
  defaultWeek() {
    const today = todayIso();
    return weekday(today) === this.weekStart ? weekOf(addDays(today, -1), this.weekStart) : weekOf(today, this.weekStart);
  }

  viewKey() {
    return this.mode === 'week' ? `w:${this.from}` : `m:${this.month}`;
  }

  async restoreView(key) {
    if (key === this.viewKey()) return;
    if (key.startsWith('w:')) await this.loadWeek(key.slice(2));
    else await this.load(key.slice(2));
  }

  inView(date) {
    return this.mode === 'week' ? date >= this.from && date <= this.to : date.startsWith(this.month);
  }

  setMode(mode) {
    this.mode = mode;
    try {
      localStorage.setItem('ns.tsMode', mode);
    } catch {
      /* egal */
    }
  }

  async loadWeek(from) {
    await this.flush();
    this.setMode('week');
    const w = weekOf(from, this.weekStart);
    this.from = w.from;
    this.to = w.to;
    this.month = w.from.slice(0, 7);
    try {
      const [doc, months] = await Promise.all([this.api.ts.range(this.from, this.to), this.api.ts.months()]);
      this.entries = doc.entries;
      this.months = months;
    } catch (err) {
      this.toast('Woche konnte nicht geladen werden: ' + err.message, 'error');
      this.entries = [];
    }
    this.resetFormDate();
    this.updateHeader();
    this.render();
    this.renderSidebar();
  }

  updateHeader() {
    const week = this.mode === 'week';
    document.querySelectorAll('#ts-mode button').forEach((b) => b.classList.toggle('active', b.dataset.mode === this.mode));
    $('#ts-today').textContent = week ? 'Aktuelle Woche' : 'Aktueller Monat';
    $('#ts-prev').title = week ? 'Vorherige Woche (Alt+←)' : 'Vorheriger Monat (Alt+←)';
    $('#ts-next').title = week ? 'Nächste Woche (Alt+→)' : 'Nächster Monat (Alt+→)';
    $('#ts-import').hidden = week;
    $('#ts-export-ods').hidden = week;
    $('#ts-copy-text').hidden = !week;
    $('#ts-title').classList.toggle('week', week);
  }

  hide() {
    this.visible = false;
    $('#timesheet-view').hidden = true;
  }

  async load(month) {
    await this.flush();
    this.setMode('month');
    this.month = month;
    try {
      const [doc, months] = await Promise.all([this.api.ts.read(month), this.api.ts.months()]);
      this.entries = doc.entries;
      this.months = months;
    } catch (err) {
      this.toast('Stundenzettel konnte nicht geladen werden: ' + err.message, 'error');
      this.entries = [];
    }
    this.resetFormDate();
    this.updateHeader();
    this.render();
    this.renderSidebar();
  }

  resetFormDate() {
    const today = todayIso();
    const date = $('#ts-date');
    if (this.mode === 'week') {
      // Kein min/max: am Meeting-Tag zeigt die Ansicht die Vorwoche, eingetragen wird aber oft für heute.
      date.value = this.inView(today) ? today : this.entries.length ? this.entries[this.entries.length - 1].date : this.from;
      date.removeAttribute('min');
      date.removeAttribute('max');
      return;
    }
    if (today.startsWith(this.month)) date.value = today;
    else if (this.entries.length) date.value = this.entries[this.entries.length - 1].date;
    else date.value = `${this.month}-01`;
    date.min = `${this.month}-01`;
    date.max = `${this.month}-${pad(daysInMonth(this.month))}`;
  }

  async loadSuggestions() {
    try {
      const s = await this.api.ts.suggestions();
      $('#ts-customers').innerHTML = s.customers.map((c) => `<option value="${esc(c)}">`).join('');
      $('#ts-descs').innerHTML = s.descriptions.map((d) => `<option value="${esc(d)}">`).join('');
    } catch {
      /* nicht kritisch */
    }
  }

  /** Name (für PDF) und Wochenbeginn – liegen im Datenordner und werden synchronisiert. */
  async loadSettings() {
    try {
      const s = await this.api.ts.getSettings();
      $('#ts-name').value = s.name || '';
      this.weekStart = Number.isInteger(s.weekStart) ? s.weekStart : 3;
      $('#ts-weekstart').value = String(this.weekStart);
    } catch {
      /* egal */
    }
  }

  loadName() {
    return this.loadSettings();
  }

  focusForm() {
    const d = $('#ts-duration');
    d.focus();
    d.select();
  }

  // ---------------------------------------------------------------------------
  // Darstellung
  // ---------------------------------------------------------------------------
  totals() {
    const total = this.entries.reduce((s, e) => s + e.minutes, 0);
    const days = new Set(this.entries.map((e) => e.date)).size;
    return { total, days, count: this.entries.length };
  }

  renderSummary() {
    const { total, days, count } = this.totals();
    const avg = days ? Math.round(total / days) : 0;
    $('#ts-summary').innerHTML = `
      <div class="ts-card main"><div class="ts-card-label">Gesamt</div><div class="ts-card-value">${fmtMinutes(total)} <small>Std</small></div></div>
      <div class="ts-card"><div class="ts-card-label">Arbeitstage</div><div class="ts-card-value">${days}</div></div>
      <div class="ts-card"><div class="ts-card-label">Ø pro Tag</div><div class="ts-card-value">${fmtMinutes(avg)} <small>Std</small></div></div>
      <div class="ts-card"><div class="ts-card-label">Einträge</div><div class="ts-card-value">${count}</div></div>`;
    $('#ts-title').textContent = this.mode === 'week' ? rangeLabel(this.from, this.to) : monthName(this.month);
  }

  render() {
    this.renderSummary();
    const list = $('#ts-list');
    if (!this.entries.length) {
      const what = this.mode === 'week' ? `die Woche ${rangeLabel(this.from, this.to)}` : monthName(this.month);
      list.innerHTML = `<div class="ts-empty">${icon('clock', 34)}<p>Noch keine Einträge für ${esc(what)}.</p>
        <p class="muted small">Trage oben deine Stunden ein.${this.mode === 'month' ? ' Bisherige Tabellen kannst du über <b>Importieren</b> übernehmen.' : ''}</p></div>`;
      return;
    }
    // Monat: neueste Tage oben; Woche: chronologisch (wie ein Bericht)
    const asc = this.mode === 'week';
    const byDay = new Map();
    for (const e of this.entries) {
      if (!byDay.has(e.date)) byDay.set(e.date, []);
      byDay.get(e.date).push(e);
    }
    const today = todayIso();
    const html = [...byDay.entries()]
      .sort((a, b) => ((a[0] < b[0]) === asc ? -1 : 1))
      .map(([date, items]) => {
        const wd = WEEKDAYS[new Date(date + 'T12:00:00').getDay()];
        const sum = items.reduce((s, e) => s + e.minutes, 0);
        return `<div class="ts-day ${date === today ? 'today' : ''}" data-date="${date}">
          <div class="ts-day-head">
            <span class="ts-wd">${wd}</span><span class="ts-date">${fmtDate(date)}</span>
            ${date === today ? '<span class="ts-badge">Heute</span>' : ''}
            <span class="ts-day-total" title="Summe des Tages">${fmtMinutes(sum)} Std</span>
          </div>
          ${items.map((e) => this.rowHtml(e)).join('')}
        </div>`;
      })
      .join('');
    list.innerHTML = html;
    list.querySelectorAll('textarea').forEach((t) => this.autoGrow(t));
  }

  rowHtml(e) {
    return `<div class="ts-row" data-id="${e.id}">
      <input class="ts-in ts-dur" value="${fmtMinutes(e.minutes)}" title="Stunden, z. B. 1:30 oder 1,5" spellcheck="false">
      <input class="ts-in ts-cust" value="${esc(e.customer)}" placeholder="Kunde" list="ts-customers" spellcheck="false">
      <textarea class="ts-in ts-text" rows="1" placeholder="Tätigkeit" spellcheck="true">${esc(e.description)}</textarea>
      <div class="ts-row-actions">
        <button type="button" class="ts-act" data-act="date" title="Datum ändern">${icon('calendar', 15)}</button>
        <button type="button" class="ts-act" data-act="reuse" title="Als Vorlage für einen neuen Eintrag verwenden">${icon('repeat', 15)}</button>
        <button type="button" class="ts-act danger" data-act="delete" title="Eintrag löschen">${icon('trash', 15)}</button>
      </div>
    </div>`;
  }

  updateDayTotal(date) {
    const day = $(`#ts-list .ts-day[data-date="${date}"] .ts-day-total`);
    if (day) day.textContent = `${fmtMinutes(this.entries.filter((e) => e.date === date).reduce((s, e) => s + e.minutes, 0))} Std`;
  }

  renderSidebar() {
    if (!this.visible) return;
    const el = this.sidebar;
    const list = [...this.months];
    const current = todayIso().slice(0, 7);
    for (const m of [current, this.month]) {
      if (!list.some((x) => x.month === m)) list.push({ month: m, minutes: 0, count: 0 });
    }
    // Aktuellen Stand des geöffneten Monats verwenden
    if (this.mode === 'month') {
      const open = list.find((x) => x.month === this.month);
      const t = this.totals();
      open.minutes = t.total;
      open.count = t.count;
    }
    list.sort((a, b) => (a.month < b.month ? 1 : -1));
    let year = null;
    const rows = [];
    for (const m of list) {
      const y = m.month.slice(0, 4);
      if (y !== year) {
        year = y;
        rows.push(`<div class="ts-year">${y}</div>`);
      }
      rows.push(`<div class="row item ts-month ${this.mode === 'month' && m.month === this.month ? 'active' : ''}" data-month="${m.month}">
        <span class="row-icon">${icon('calendar')}</span>
        <span class="label-wrap"><span class="label">${MONTHS[Number(m.month.slice(5, 7)) - 1]}${m.month === current ? ' <span class="ts-now">aktuell</span>' : ''}</span></span>
        <span class="ts-month-hours">${m.count ? fmtMinutes(m.minutes) : '–'}</span>
      </div>`);
    }
    el.innerHTML = rows.join('');
  }

  autoGrow(t) {
    t.style.height = 'auto';
    t.style.height = t.scrollHeight + 'px';
  }

  setStatus(text, kind = '') {
    const s = $('#ts-status');
    s.textContent = text;
    s.className = `status ${kind}`;
  }

  // ---------------------------------------------------------------------------
  // Speichern
  // ---------------------------------------------------------------------------
  markDirty() {
    this.dirty = true;
    this.setStatus('Ungespeichert', 'pending');
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.flush(), 500);
  }

  flush() {
    clearTimeout(this.saveTimer);
    this.saveChain = this.saveChain.then(
      () => this.doSave(),
      () => this.doSave()
    );
    return this.saveChain;
  }

  async doSave() {
    if (!this.dirty) return;
    const { mode, month, from, to } = this;
    const entries = this.entries.map((e) => ({ ...e }));
    this.dirty = false;
    this.saving++;
    this.setStatus('Speichert…', 'pending');
    try {
      if (mode === 'week') await this.api.ts.saveRange(from, to, entries);
      else await this.api.ts.save(month, entries);
      this.lastSaveAt = Date.now();
      if (!this.dirty) this.setStatus('Gespeichert', 'ok');
      this.months = await this.api.ts.months();
      this.renderSidebar();
    } catch (err) {
      this.dirty = true;
      this.setStatus('Fehler beim Speichern', 'error');
      this.toast('Speichern fehlgeschlagen: ' + err.message, 'error');
    } finally {
      this.saving--;
    }
  }

  /** Speichert Einträge in einen anderen Monat (z. B. beim Datumswechsel). */
  async addToOtherMonth(entry) {
    const month = entry.date.slice(0, 7);
    const doc = await this.api.ts.read(month);
    await this.api.ts.save(month, [...doc.entries, entry]);
    this.months = await this.api.ts.months();
  }

  sortEntries() {
    this.entries = this.entries
      .map((e, i) => [e, i])
      .sort((a, b) => (a[0].date < b[0].date ? -1 : a[0].date > b[0].date ? 1 : a[1] - b[1]))
      .map(([e]) => e);
  }

  // ---------------------------------------------------------------------------
  // Aktionen
  // ---------------------------------------------------------------------------
  async addFromForm() {
    const date = $('#ts-date').value;
    const durInput = $('#ts-duration');
    const minutes = parseDuration(durInput.value);
    const description = $('#ts-desc').value.trim();
    const customer = $('#ts-customer').value.trim();
    if (!date) {
      this.toast('Bitte ein Datum wählen.', 'error');
      return;
    }
    if (!Number.isFinite(minutes) || minutes <= 0) {
      durInput.classList.add('invalid');
      durInput.focus();
      this.toast('Stunden bitte z. B. als 1:30, 1,5 oder 90m eingeben.', 'error');
      return;
    }
    if (minutes > 24 * 60) {
      this.toast('Mehr als 24 Stunden an einem Tag?', 'error');
      return;
    }
    const entry = { id: Math.random().toString(16).slice(2, 14), date, minutes, customer, description };
    if (this.inView(date)) {
      this.entries.push(entry);
      this.sortEntries();
      this.render();
      this.markDirty();
      await this.flush();
    } else {
      await this.flush();
      await this.addToOtherMonth(entry);
      if (this.mode === 'week') await this.loadWeek(date);
      else await this.load(date.slice(0, 7));
      this.toast(`Eingetragen am ${fmtDate(date)}`, 'ok');
    }
    $('#ts-date').value = date;
    durInput.value = '';
    $('#ts-desc').value = '';
    durInput.classList.remove('invalid');
    durInput.focus();
    this.loadSuggestions();
    const row = $(`#ts-list .ts-row[data-id="${entry.id}"]`);
    if (row) {
      row.classList.add('flash');
      row.scrollIntoView({ block: 'nearest' });
    }
  }

  entryOf(el) {
    const row = el.closest('.ts-row');
    return row ? this.entries.find((e) => e.id === row.dataset.id) : null;
  }

  commitField(input) {
    const e = this.entryOf(input);
    if (!e) return;
    if (input.classList.contains('ts-dur')) {
      const min = parseDuration(input.value);
      if (!Number.isFinite(min) || min <= 0 || min > 1440) {
        input.classList.add('invalid');
        this.toast('Ungültige Stundenangabe – z. B. 1:30, 1,5 oder 90m.', 'error');
        input.value = fmtMinutes(e.minutes);
        setTimeout(() => input.classList.remove('invalid'), 1500);
        return;
      }
      input.classList.remove('invalid');
      input.value = fmtMinutes(min);
      if (min === e.minutes) return;
      e.minutes = min;
      this.updateDayTotal(e.date);
      this.renderSummary();
      this.renderSidebar();
    } else if (input.classList.contains('ts-cust')) {
      if (e.customer === input.value.trim()) return;
      e.customer = input.value.trim();
    } else {
      if (e.description === input.value.trim()) return;
      e.description = input.value.trim();
    }
    this.markDirty();
  }

  async deleteEntry(e) {
    const idx = this.entries.indexOf(e);
    if (idx < 0) return;
    this.entries.splice(idx, 1);
    this.render();
    this.renderSidebar();
    this.markDirty();
    const view = this.viewKey();
    this.toast('Eintrag gelöscht', '', {
      label: 'Rückgängig',
      onClick: async () => {
        await this.restoreView(view);
        this.entries.splice(Math.min(idx, this.entries.length), 0, e);
        this.sortEntries();
        this.render();
        this.renderSidebar();
        this.markDirty();
      },
    });
  }

  changeDate(e, button) {
    const input = document.createElement('input');
    input.type = 'date';
    input.className = 'ts-hidden-date';
    input.value = e.date;
    const r = button.getBoundingClientRect();
    input.style.left = r.left - 120 + 'px';
    input.style.top = r.bottom + 'px';
    document.body.appendChild(input);
    const cleanup = () => setTimeout(() => input.remove(), 0);
    input.addEventListener('change', async () => {
      const date = input.value;
      cleanup();
      if (!date || date === e.date) return;
      if (this.inView(date)) {
        e.date = date;
        this.sortEntries();
        this.render();
        this.markDirty();
        return;
      }
      // Aus der aktuellen Ansicht heraus verschieben
      this.entries.splice(this.entries.indexOf(e), 1);
      this.markDirty();
      await this.flush();
      await this.addToOtherMonth({ ...e, date });
      this.render();
      this.renderSidebar();
      this.toast(`Auf den ${fmtDate(date)} verschoben`, 'ok');
    });
    input.addEventListener('blur', cleanup);
    try {
      input.showPicker();
    } catch {
      input.focus();
    }
  }

  reuse(e) {
    $('#ts-duration').value = fmtMinutes(e.minutes);
    $('#ts-customer').value = e.customer;
    $('#ts-desc').value = e.description;
    const today = todayIso();
    $('#ts-date').value = this.inView(today) ? today : e.date;
    const d = $('#ts-desc');
    d.focus();
    d.setSelectionRange(d.value.length, d.value.length);
    $('#ts-form').scrollIntoView({ block: 'nearest' });
  }

  async exportAs(kind) {
    await this.flush();
    if (!this.entries.length) {
      this.toast(this.mode === 'week' ? 'Diese Woche hat noch keine Einträge.' : 'Dieser Monat hat noch keine Einträge.', 'error');
      return;
    }
    try {
      const file = await (this.mode === 'week'
        ? this.api.ts.exportPdfRange(this.from, this.to)
        : kind === 'pdf'
          ? this.api.ts.exportPdf(this.month)
          : this.api.ts.exportOds(this.month));
      if (!file) return;
      this.toast(`Exportiert: ${file.split(/[\\/]/).pop()}`, 'ok', { label: 'Öffnen', onClick: () => this.api.ts.openExport('file') });
    } catch (err) {
      this.toast('Export fehlgeschlagen: ' + err.message, 'error');
    }
  }

  /** Wochenbericht als Text, z. B. zum Einfügen in eine Mail oder ins Meeting-Protokoll. */
  reportText() {
    const { total, days } = this.totals();
    const lines = [`Wochenbericht ${rangeLabel(this.from, this.to)}`, `Gesamt: ${fmtMinutes(total)} Std · ${days} Arbeitstage`, ''];
    let current = null;
    for (const e of this.entries) {
      if (e.date !== current) {
        current = e.date;
        const sum = this.entries.filter((x) => x.date === e.date).reduce((s, x) => s + x.minutes, 0);
        if (lines[lines.length - 1] !== '') lines.push('');
        lines.push(`${WEEKDAYS[weekday(e.date)]}, ${fmtDate(e.date)} (${fmtMinutes(sum)} Std)`);
      }
      lines.push(`- ${fmtMinutes(e.minutes).padStart(5)}  ${e.customer ? `[${e.customer}] ` : ''}${e.description}`);
    }
    return lines.join('\n') + '\n';
  }

  async copyReport() {
    await this.flush();
    if (!this.entries.length) {
      this.toast('Diese Woche hat noch keine Einträge.', 'error');
      return;
    }
    await this.api.copy(this.reportText());
    this.toast('Wochenbericht in die Zwischenablage kopiert', 'ok');
  }

  async importOds() {
    await this.flush();
    try {
      const report = await this.api.ts.import();
      if (!report) return;
      const parts = report.months.filter((m) => m.added).map((m) => `${m.name}: ${m.added}`);
      let msg = report.added ? `${report.added} Einträge importiert (${parts.join(', ')})` : 'Keine neuen Einträge gefunden';
      if (report.skipped) msg += ` · ${report.skipped} bereits vorhanden`;
      if (report.fixed.length) msg += ` · Jahr korrigiert: ${report.fixed.map((f) => f.split(': ')[1]).join(', ')}`;
      this.toast(msg, 'ok', null, 7000);
      const target = report.months.filter((m) => m.added).pop();
      await this.load(target ? target.month : this.month);
      this.loadSuggestions();
    } catch (err) {
      this.toast('Import fehlgeschlagen: ' + err.message, 'error');
    }
  }

  /** Von außen geänderte Daten (OneDrive) neu laden, wenn gerade nichts bearbeitet wird. */
  async onExternalChange() {
    if (!this.visible || this.dirty || this.saving || Date.now() - this.lastSaveAt < 2000) return;
    if (document.activeElement && document.activeElement.closest('#ts-list')) return;
    const [doc, months] = await Promise.all([
      this.mode === 'week' ? this.api.ts.range(this.from, this.to) : this.api.ts.read(this.month),
      this.api.ts.months(),
    ]);
    this.months = months;
    if (JSON.stringify(doc.entries) !== JSON.stringify(this.entries)) {
      this.entries = doc.entries;
      this.render();
    }
    this.renderSidebar();
  }

  // ---------------------------------------------------------------------------
  // Ereignisse
  // ---------------------------------------------------------------------------
  bind() {
    $('#ts-form').addEventListener('submit', (ev) => {
      ev.preventDefault();
      this.addFromForm();
    });
    $('#ts-duration').addEventListener('input', (ev) => ev.target.classList.remove('invalid'));
    $('#ts-prev').addEventListener('click', () => this.step(-1));
    $('#ts-next').addEventListener('click', () => this.step(1));
    $('#ts-today').addEventListener('click', () =>
      this.mode === 'week' ? this.loadWeek(weekOf(todayIso(), this.weekStart).from) : this.load(todayIso().slice(0, 7))
    );
    document.querySelectorAll('#ts-mode button').forEach((b) =>
      b.addEventListener('click', () => {
        if (b.dataset.mode === this.mode) return;
        if (b.dataset.mode === 'week') {
          // Woche zum angezeigten Monat wählen: aktuelle, sonst die erste des Monats
          const today = todayIso();
          this.loadWeek(today.startsWith(this.month) ? this.defaultWeek().from : `${this.month}-01`);
        } else this.load(this.from ? this.from.slice(0, 7) : this.month);
      })
    );
    $('#ts-export-ods').addEventListener('click', () => this.exportAs('ods'));
    $('#ts-export-pdf').addEventListener('click', () => this.exportAs('pdf'));
    $('#ts-copy-text').addEventListener('click', () => this.copyReport());
    $('#ts-import').addEventListener('click', () => this.importOds());
    $('#ts-name').addEventListener('change', (ev) => this.api.ts.setSettings({ name: ev.target.value.trim() }));
    $('#ts-weekstart').addEventListener('change', async (ev) => {
      this.weekStart = Number(ev.target.value);
      await this.api.ts.setSettings({ weekStart: this.weekStart });
      if (this.visible && this.mode === 'week') await this.loadWeek(this.defaultWeek().from);
    });

    const list = $('#ts-list');
    list.addEventListener('change', (ev) => {
      if (ev.target.classList.contains('ts-in')) this.commitField(ev.target);
    });
    list.addEventListener('input', (ev) => {
      if (ev.target.tagName === 'TEXTAREA') this.autoGrow(ev.target);
    });
    list.addEventListener('keydown', (ev) => {
      const t = ev.target;
      if (!t.classList.contains('ts-in')) return;
      if (ev.key === 'Enter' && !ev.shiftKey) {
        ev.preventDefault();
        t.blur();
      } else if (ev.key === 'Escape') {
        const e = this.entryOf(t);
        if (e) {
          t.value = t.classList.contains('ts-dur') ? fmtMinutes(e.minutes) : t.classList.contains('ts-cust') ? e.customer : e.description;
          if (t.tagName === 'TEXTAREA') this.autoGrow(t);
        }
        t.blur();
      }
    });
    list.addEventListener('click', (ev) => {
      const b = ev.target.closest('.ts-act');
      if (!b) return;
      const e = this.entryOf(b);
      if (!e) return;
      if (b.dataset.act === 'delete') this.deleteEntry(e);
      else if (b.dataset.act === 'reuse') this.reuse(e);
      else if (b.dataset.act === 'date') this.changeDate(e, b);
    });

    this.sidebar.addEventListener('click', (ev) => {
      if (!this.visible) return;
      const row = ev.target.closest('.ts-month');
      if (row) this.load(row.dataset.month);
    });

    document.addEventListener('keydown', (ev) => {
      if (!this.visible || !ev.altKey || ev.ctrlKey) return;
      if (ev.key === 'ArrowLeft') {
        ev.preventDefault();
        this.step(-1);
      } else if (ev.key === 'ArrowRight') {
        ev.preventDefault();
        this.step(1);
      }
    });
  }

  /** Vor/zurück: in der Wochenansicht um 7 Tage, sonst um einen Monat. */
  step(dir) {
    if (this.mode === 'week') return this.loadWeek(addDays(this.from, 7 * dir));
    return this.load(shiftMonth(this.month, dir));
  }
}
