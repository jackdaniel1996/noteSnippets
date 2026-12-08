import { icon, hydrateIcons } from './icons.js';
import { NoteEditor } from './note-editor.js';
import { CodeEditor, LANGUAGES, languageLabel } from './code-editor.js';
import { TimesheetView } from './timesheet.js';

const api = window.api;
const $ = (sel) => document.querySelector(sel);
const esc = (s) =>
  String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const SECTION_LABEL = { notes: 'Notizen', snippets: 'Snippets' };
const DRAG_TYPE = 'application/x-notesnippets';

// ---------------------------------------------------------------------------
// Zustand
// ---------------------------------------------------------------------------
const store = {
  get(key, fallback) {
    try {
      const v = localStorage.getItem('ns.' + key);
      return v === null ? fallback : JSON.parse(v);
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem('ns.' + key, JSON.stringify(value));
    } catch {
      /* egal */
    }
  },
};

const state = {
  section: store.get('section', 'notes'),
  trees: { notes: [], snippets: [] },
  active: null, // { section, path, updated, created }
  dirty: false,
  saving: 0,
  lastSaveAt: 0,
  selectedFolder: { notes: '', snippets: '' },
  expanded: new Set(store.get('expanded', [])),
  lastOpen: store.get('lastOpen', { notes: null, snippets: null }),
  search: '',
  settings: null,
};

// ---------------------------------------------------------------------------
// Kleine UI-Bausteine: Toast, Kontextmenü, Popover, Dialoge
// ---------------------------------------------------------------------------
let toastTimer;
/** Kurze Meldung unten; optional mit Button (z. B. "Rückgängig"). */
function toast(msg, kind = '', action = null, duration = 0) {
  const t = $('#toast');
  t.innerHTML = `<span>${esc(msg)}</span>${action ? `<button type="button" class="toast-action">${esc(action.label)}</button>` : ''}`;
  t.className = `toast ${kind}`;
  t.hidden = false;
  if (action) {
    t.querySelector('.toast-action').onclick = () => {
      t.hidden = true;
      action.onClick();
    };
  }
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), duration || (action ? 6000 : 2600));
}

function showMenu(x, y, items) {
  const m = $('#context-menu');
  m.innerHTML = items
    .map((it, i) =>
      it.separator
        ? '<div class="menu-sep"></div>'
        : `<button type="button" class="menu-item ${it.danger ? 'danger' : ''}" data-i="${i}" ${it.disabled ? 'disabled' : ''}>
             <span class="menu-icon">${it.icon ? icon(it.icon) : ''}</span>${esc(it.label)}
             ${it.hint ? `<span class="menu-hint">${esc(it.hint)}</span>` : ''}
           </button>`
    )
    .join('');
  m.hidden = false;
  const r = m.getBoundingClientRect();
  m.style.left = Math.min(x, window.innerWidth - r.width - 8) + 'px';
  m.style.top = Math.min(y, window.innerHeight - r.height - 8) + 'px';
  m.onclick = (e) => {
    const b = e.target.closest('.menu-item');
    if (!b) return;
    hideMenu();
    items[Number(b.dataset.i)].action();
  };
}
function hideMenu() {
  $('#context-menu').hidden = true;
}

let popoverHandler = null;
function showPopover(anchor, html, onClick) {
  const p = $('#popover');
  p.innerHTML = html;
  p.hidden = false;
  const a = anchor.getBoundingClientRect();
  const r = p.getBoundingClientRect();
  p.style.left = Math.min(a.left, window.innerWidth - r.width - 8) + 'px';
  p.style.top = a.bottom + 6 + 'px';
  popoverHandler = onClick;
}
function hidePopover() {
  $('#popover').hidden = true;
  popoverHandler = null;
}
$('#popover').addEventListener('mousedown', (e) => e.preventDefault());
$('#popover').addEventListener('click', (e) => {
  if (popoverHandler && popoverHandler(e.target)) hidePopover();
});

document.addEventListener('mousedown', (e) => {
  if (!e.target.closest('#context-menu')) hideMenu();
  if (!e.target.closest('#popover') && !e.target.closest('[data-cmd="foreColor"],[data-cmd="hiliteColor"]')) hidePopover();
});
window.addEventListener('blur', () => {
  hideMenu();
  hidePopover();
});
window.addEventListener('resize', () => {
  hideMenu();
  hidePopover();
});

/** Eingabedialog. Ohne `value` (undefined) wird nur eine Bestätigung angezeigt. */
function prompt({ title, text = '', value, okLabel = 'OK', danger = false }) {
  const dlg = $('#prompt-dialog');
  const input = $('#prompt-input');
  const ok = $('#prompt-ok');
  $('#prompt-title').textContent = title;
  $('#prompt-text').textContent = text;
  $('#prompt-text').hidden = !text;
  const confirmOnly = value === undefined;
  input.hidden = confirmOnly;
  input.value = confirmOnly ? '' : value;
  ok.textContent = okLabel;
  ok.classList.toggle('danger', danger);
  ok.classList.toggle('primary', !danger);
  dlg.returnValue = '';
  dlg.showModal();
  if (confirmOnly) ok.focus();
  else {
    input.focus();
    input.select();
  }
  return new Promise((resolve) => {
    dlg.addEventListener(
      'close',
      () => {
        if (dlg.returnValue !== 'ok') return resolve(confirmOnly ? false : null);
        resolve(confirmOnly ? true : input.value);
      },
      { once: true }
    );
  });
}
const confirmDialog = (o) => prompt({ ...o, value: undefined });
$('#prompt-cancel').addEventListener('click', () => $('#prompt-dialog').close('cancel'));

// ---------------------------------------------------------------------------
// Editoren
// ---------------------------------------------------------------------------
const noteEditor = new NoteEditor({
  host: document.querySelector('#note-view .editor-scroll'),
  toolbar: $('#toolbar'),
  onChange: () => markDirty(),
  prompt,
  showMenu,
  showPopover,
  onToast: toast,
});
const codeEditor = new CodeEditor($('#code-editor'), { onChange: () => markDirty() });

const timesheet = new TimesheetView({ api, toast, sidebar: $('#tree') });
const isTimesheet = () => state.section === 'timesheet';

const langSelect = $('#snippet-language');
langSelect.innerHTML = LANGUAGES.map(([id, label]) => `<option value="${id}">${esc(label)}</option>`).join('');

// ---------------------------------------------------------------------------
// Speichern
// ---------------------------------------------------------------------------
let saveTimer = null;
let saveChain = Promise.resolve();

function setStatus(text, kind = '') {
  const el = state.active && state.active.section === 'snippets' ? $('#snippet-status') : $('#note-status');
  el.textContent = text;
  el.className = `status ${kind}`;
}

function markDirty() {
  if (!state.active || state.active.locked) return;
  state.dirty = true;
  setStatus('Ungespeichert', 'pending');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 700);
}

function saveNow() {
  clearTimeout(saveTimer);
  saveChain = saveChain.then(doSave, doSave);
  return saveChain;
}

function collectDoc() {
  const a = state.active;
  if (a.section === 'notes') {
    return { title: $('#note-title').value.trim() || 'Unbenannt', content: noteEditor.getHtml(), created: a.created };
  }
  return {
    title: $('#snippet-title').value.trim() || 'Unbenannt',
    language: langSelect.value,
    tags: parseTags($('#snippet-tags').value),
    description: $('#snippet-description').value,
    code: codeEditor.value,
    created: a.created,
  };
}

async function doSave() {
  const a = state.active;
  if (!a || a.locked || !state.dirty) return;
  const doc = collectDoc();
  state.dirty = false;
  state.saving++;
  setStatus('Speichert…', 'pending');
  try {
    const res = await api.save(a.section, a.path, doc);
    const oldPath = a.path;
    a.path = res.path;
    a.updated = res.updated;
    state.lastSaveAt = Date.now();
    if (oldPath !== res.path) rememberLastOpen();
    if (state.active === a) {
      if (!state.dirty) setStatus('Gespeichert', 'ok');
      updateMeta();
    }
    scheduleTreeRefresh(a.section);
  } catch (err) {
    state.dirty = true;
    setStatus('Fehler beim Speichern', 'error');
    toast('Speichern fehlgeschlagen: ' + err.message, 'error');
  } finally {
    state.saving--;
  }
}

let treeRefreshTimer;
function scheduleTreeRefresh(section) {
  clearTimeout(treeRefreshTimer);
  treeRefreshTimer = setTimeout(() => refreshTree(section), 150);
}

function parseTags(str) {
  return [...new Set(String(str).split(/[,;]/).map((t) => t.trim().replace(/^#/, '')).filter(Boolean))];
}

// ---------------------------------------------------------------------------
// Baum (Seitenleiste)
// ---------------------------------------------------------------------------
async function refreshTree(section = state.section) {
  if (section === 'timesheet') return timesheet.renderSidebar();
  try {
    state.trees[section] = await api.tree(section);
  } catch (err) {
    toast('Ordner konnte nicht gelesen werden: ' + err.message, 'error');
  }
  if (section === state.section) renderTree();
}

function flatten(nodes, out = []) {
  for (const n of nodes) {
    if (n.type === 'folder') flatten(n.children, out);
    else out.push(n);
  }
  return out;
}

function findNode(nodes, path) {
  for (const n of nodes) {
    if (n.path === path) return n;
    if (n.type === 'folder') {
      const f = findNode(n.children, path);
      if (f) return f;
    }
  }
  return null;
}

function countItems(nodes) {
  return nodes.reduce((sum, n) => sum + (n.type === 'folder' ? countItems(n.children) : 1), 0);
}

const dirname = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
const expKey = (section, path) => `${section}:${path}`;

function expandTo(section, folderPath) {
  const parts = folderPath.split('/').filter(Boolean);
  for (let i = 1; i <= parts.length; i++) state.expanded.add(expKey(section, parts.slice(0, i).join('/')));
  store.set('expanded', [...state.expanded]);
}

function renderTree() {
  if (isTimesheet()) return timesheet.renderSidebar();
  const el = $('#tree');
  const section = state.section;
  const nodes = state.trees[section];
  const activePath = state.active && state.active.section === section ? state.active.path : null;

  if (state.search.trim()) {
    renderSearch(el, nodes, activePath);
    return;
  }

  const rows = [];
  const walk = (list, depth) => {
    for (const n of list) {
      const pad = 8 + depth * 14;
      if (n.type === 'folder') {
        const open = state.expanded.has(expKey(section, n.path));
        const selected = state.selectedFolder[section] === n.path;
        rows.push(`
          <div class="row folder ${open ? 'open' : ''} ${selected ? 'selected' : ''}" data-type="folder" data-path="${esc(n.path)}" draggable="true" style="padding-left:${pad}px">
            <span class="twisty">${icon('chevron', 14)}</span>
            <span class="row-icon">${icon(open ? 'folderOpen' : 'folder')}</span>
            <span class="label">${esc(n.name)}</span>
            <span class="count">${countItems(n.children) || ''}</span>
          </div>`);
        if (open) walk(n.children, depth + 1);
      } else {
        rows.push(itemRow(n, pad + 16, n.path === activePath));
      }
    }
  };
  walk(nodes, 0);
  const label = section === 'notes' ? 'Noch keine Notizen' : 'Noch keine Snippets';
  el.innerHTML = rows.length ? rows.join('') : `<div class="tree-empty">${label}.<br>Lege oben eine neue an.</div>`;
  el.classList.toggle('root-selected', state.selectedFolder[section] === '');
}

function itemRow(n, pad, active, extra = '') {
  const isSnippet = state.section === 'snippets';
  const cls = `${active ? 'active' : ''} ${n.protected ? 'protected' : ''} ${n.locked ? 'locked' : ''}`;
  return `
    <div class="row item ${cls}" data-type="item" data-path="${esc(n.path)}" draggable="true" style="padding-left:${pad}px"${
      n.protected ? ' title="Geschützte Notiz (verschlüsselt)"' : ''
    }>
      <span class="row-icon">${icon(isSnippet ? 'code' : n.protected ? 'lock' : 'note')}</span>
      <span class="label-wrap">
        <span class="label">${esc(n.title)}</span>
        ${extra}
      </span>
      ${n.conflict ? `<span class="badge conflict" title="OneDrive-Konfliktkopie: Diese Datei wurde auf zwei Rechnern unterschiedlich geändert. Inhalte vergleichen, Fehlendes übernehmen, dann die Kopie löschen.">Konflikt</span>` : ''}
      ${isSnippet && n.language && n.language !== 'auto' ? `<span class="badge">${esc(shortLang(n.language))}</span>` : ''}
      ${isSnippet ? `<button class="row-action" data-action="copy" title="Code kopieren">${icon('copy', 14)}</button>` : ''}
    </div>`;
}

function shortLang(id) {
  const map = { javascript: 'JS', typescript: 'TS', powershell: 'PS', python: 'PY', csharp: 'C#', xml: 'HTML', plaintext: 'TXT', markdown: 'MD', dockerfile: 'Docker', dos: 'CMD' };
  return map[id] || id.toUpperCase();
}

function renderSearch(el, nodes, activePath) {
  const terms = state.search.toLowerCase().split(/\s+/).filter(Boolean);
  const items = flatten(nodes).filter((n) => {
    const hay = (n.title + '\n' + n.path + '\n' + (n.text || '')).toLowerCase();
    return terms.every((t) => hay.includes(t));
  });
  // Titel-Treffer zuerst
  items.sort((a, b) => {
    const at = terms.every((t) => a.title.toLowerCase().includes(t)) ? 0 : 1;
    const bt = terms.every((t) => b.title.toLowerCase().includes(t)) ? 0 : 1;
    return at - bt || b.updated - a.updated;
  });
  if (!items.length) {
    el.innerHTML = `<div class="tree-empty">Keine Treffer für „${esc(state.search)}“.</div>`;
    return;
  }
  el.innerHTML =
    `<div class="search-count">${items.length} Treffer</div>` +
    items
      .map((n) => {
        const folder = dirname(n.path);
        const excerpt = makeExcerpt(n.text || '', terms);
        const extra = `${folder ? `<span class="sub">${esc(folder.replace(/\//g, ' › '))}</span>` : ''}${
          excerpt ? `<span class="excerpt">${excerpt}</span>` : ''
        }`;
        return itemRow(n, 10, n.path === activePath, extra);
      })
      .join('');
}

function makeExcerpt(text, terms) {
  const lower = text.toLowerCase();
  let idx = -1;
  for (const t of terms) {
    idx = lower.indexOf(t);
    if (idx >= 0) break;
  }
  if (idx < 0) return '';
  const start = Math.max(0, idx - 30);
  let snippet = text.slice(start, idx + 70).replace(/\s+/g, ' ');
  snippet = esc((start > 0 ? '…' : '') + snippet);
  for (const t of terms) {
    snippet = snippet.replace(new RegExp(`(${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi'), '<mark>$1</mark>');
  }
  return snippet;
}

// Klicks im Baum
$('#tree').addEventListener('click', async (e) => {
  if (isTimesheet()) return; // Monatsliste wird in timesheet.js behandelt
  const action = e.target.closest('.row-action');
  const row = e.target.closest('.row');
  if (action && row) {
    e.stopPropagation();
    if (action.dataset.action === 'copy') copySnippet(row.dataset.path);
    return;
  }
  if (!row) {
    state.selectedFolder[state.section] = '';
    renderTree();
    return;
  }
  const path = row.dataset.path;
  if (row.dataset.type === 'folder') {
    const key = expKey(state.section, path);
    const wasSelected = state.selectedFolder[state.section] === path;
    // Klick auf den Pfeil oder ein bereits ausgewählter Ordner klappt auf/zu
    if (e.target.closest('.twisty') || wasSelected || !state.expanded.has(key)) {
      if (state.expanded.has(key) && (e.target.closest('.twisty') || wasSelected)) state.expanded.delete(key);
      else state.expanded.add(key);
      store.set('expanded', [...state.expanded]);
    }
    state.selectedFolder[state.section] = path;
    renderTree();
  } else {
    await openItem(state.section, path);
  }
});

$('#tree').addEventListener('contextmenu', (e) => {
  e.preventDefault();
  if (isTimesheet()) return;
  const row = e.target.closest('.row');
  const section = state.section;
  const noun = section === 'notes' ? 'Notiz' : 'Snippet';
  if (!row) {
    showMenu(e.clientX, e.clientY, [
      { label: `Neue${section === 'notes' ? '' : 's'} ${noun}`, icon: 'plus', action: () => createItem('') },
      ...(section === 'notes' ? [{ label: 'Neue geschützte Notiz', icon: 'lock', action: () => createItem('', { protected: true }) }] : []),
      { label: 'Neuer Ordner', icon: 'folderPlus', action: () => createFolder('') },
      { separator: true },
      { label: 'Im Explorer öffnen', icon: 'external', action: () => api.reveal(section, '') },
    ]);
    return;
  }
  const path = row.dataset.path;
  if (row.dataset.type === 'folder') {
    showMenu(e.clientX, e.clientY, [
      { label: `Neue${section === 'notes' ? '' : 's'} ${noun} hier`, icon: 'plus', action: () => createItem(path) },
      ...(section === 'notes' ? [{ label: 'Neue geschützte Notiz hier', icon: 'lock', action: () => createItem(path, { protected: true }) }] : []),
      { label: 'Neuer Unterordner', icon: 'folderPlus', action: () => createFolder(path) },
      { separator: true },
      { label: 'Umbenennen', icon: 'edit', hint: 'F2', action: () => renameFolder(path) },
      { label: 'Im Explorer öffnen', icon: 'external', action: () => api.reveal(section, path) },
      { separator: true },
      { label: 'Ordner löschen', icon: 'trash', danger: true, action: () => deleteNode(path, 'folder') },
    ]);
  } else {
    const items = [
      { label: 'Öffnen', icon: section === 'notes' ? 'note' : 'code', action: () => openItem(section, path) },
      { label: 'Umbenennen', icon: 'edit', hint: 'F2', action: () => renameItem(path) },
      { label: 'Duplizieren', icon: 'copyDoc', action: () => duplicateItem(path) },
    ];
    if (section === 'snippets') items.push({ label: 'Code kopieren', icon: 'copy', action: () => copySnippet(path) });
    if (section === 'notes') {
      const node = findNode(state.trees.notes, path);
      if (node && node.protected) items.push({ label: 'Schutz aufheben…', icon: 'unlock', action: () => unprotectItem(path) });
      else items.push({ label: 'Mit Passwort schützen…', icon: 'lock', action: () => protectItem(path) });
    }
    items.push(
      { label: 'Im Explorer zeigen', icon: 'external', action: () => api.reveal(section, path) },
      { separator: true },
      { label: `${noun} löschen`, icon: 'trash', danger: true, hint: 'Entf', action: () => deleteNode(path, 'item') }
    );
    showMenu(e.clientX, e.clientY, items);
  }
});

$('#tree').addEventListener('keydown', (e) => {
  if (isTimesheet()) return;
  const section = state.section;
  const activeHere = state.active && state.active.section === section ? state.active.path : null;
  const folder = state.selectedFolder[section];
  if (e.key === 'F2') {
    e.preventDefault();
    if (activeHere) renameItem(activeHere);
    else if (folder) renameFolder(folder);
  } else if (e.key === 'Delete') {
    e.preventDefault();
    if (activeHere) deleteNode(activeHere, 'item');
    else if (folder) deleteNode(folder, 'folder');
  }
});

// Drag & Drop: Notizen und Ordner verschieben
let dragData = null;
$('#tree').addEventListener('dragstart', (e) => {
  const row = e.target.closest('.row');
  if (!row) return;
  dragData = { section: state.section, path: row.dataset.path, type: row.dataset.type };
  e.dataTransfer.setData(DRAG_TYPE, JSON.stringify(dragData));
  e.dataTransfer.effectAllowed = 'move';
  row.classList.add('dragging');
});
$('#tree').addEventListener('dragend', () => {
  dragData = null;
  document.querySelectorAll('.drop-target,.dragging').forEach((el) => el.classList.remove('drop-target', 'dragging'));
});
function dropTargetFor(e) {
  const row = e.target.closest('.row');
  if (row && row.dataset.type === 'folder') return { el: row, path: row.dataset.path };
  if (row && row.dataset.type === 'item') {
    // Auf eine Notiz gezogen: in deren Ordner
    const p = dirname(row.dataset.path);
    const folderRow = p ? $(`#tree .row.folder[data-path="${CSS.escape(p)}"]`) : null;
    return { el: folderRow || $('#tree'), path: p };
  }
  return { el: $('#tree'), path: '' };
}
$('#tree').addEventListener('dragover', (e) => {
  if (!dragData || state.search.trim()) return;
  const t = dropTargetFor(e);
  if (dragData.type === 'folder' && (t.path === dragData.path || t.path.startsWith(dragData.path + '/'))) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
  document.querySelectorAll('.drop-target').forEach((el) => el !== t.el && el.classList.remove('drop-target'));
  t.el.classList.add('drop-target');
});
$('#tree').addEventListener('dragleave', (e) => {
  if (!e.relatedTarget || !$('#tree').contains(e.relatedTarget)) {
    document.querySelectorAll('.drop-target').forEach((el) => el.classList.remove('drop-target'));
  }
});
$('#tree').addEventListener('drop', async (e) => {
  if (!dragData) return;
  e.preventDefault();
  const t = dropTargetFor(e);
  const src = dragData;
  dragData = null;
  document.querySelectorAll('.drop-target').forEach((el) => el.classList.remove('drop-target'));
  if (dirname(src.path) === t.path) return;
  await moveNode(src.path, t.path);
});

// ---------------------------------------------------------------------------
// Aktionen
// ---------------------------------------------------------------------------
function defaultDoc(section, title) {
  return section === 'notes'
    ? { title, content: '' }
    : { title, language: 'auto', tags: [], description: '', code: '' };
}

async function createItem(folder = state.selectedFolder[state.section] || '', opts = {}) {
  const section = state.section;
  await saveNow();
  if (opts.protected && !(await ensureUnlocked())) return;
  try {
    const title = section === 'notes' ? (opts.protected ? 'Neue geschützte Notiz' : 'Neue Notiz') : 'Neues Snippet';
    const res = await api.create(section, folder, defaultDoc(section, title), opts.protected ? { protected: true } : undefined);
    if (state.search) clearSearch();
    if (folder) expandTo(section, folder);
    await refreshTree(section);
    await openItem(section, res.path);
    const input = section === 'notes' ? $('#note-title') : $('#snippet-title');
    input.focus();
    input.select();
  } catch (err) {
    toast('Anlegen fehlgeschlagen: ' + err.message, 'error');
  }
}

async function createFolder(parent = state.selectedFolder[state.section] || '') {
  const name = await prompt({
    title: 'Neuer Ordner',
    text: parent ? `In: ${parent.replace(/\//g, ' › ')}` : '',
    value: 'Neuer Ordner',
    okLabel: 'Anlegen',
  });
  if (!name || !name.trim()) return;
  try {
    const res = await api.createFolder(state.section, parent, name.trim());
    if (parent) expandTo(state.section, parent);
    state.selectedFolder[state.section] = res.path;
    if (state.search) clearSearch();
    await refreshTree();
  } catch (err) {
    toast('Ordner konnte nicht angelegt werden: ' + err.message, 'error');
  }
}

async function renameFolder(path) {
  const old = path.split('/').pop();
  const name = await prompt({ title: 'Ordner umbenennen', value: old, okLabel: 'Umbenennen' });
  if (!name || !name.trim() || name.trim() === old) return;
  await saveNow();
  try {
    const res = await api.renameFolder(state.section, path, name.trim());
    afterPathChange(path, res.path);
    await refreshTree();
  } catch (err) {
    toast('Umbenennen fehlgeschlagen: ' + err.message, 'error');
  }
}

async function renameItem(path) {
  const section = state.section;
  let node = findNode(state.trees[section], path);
  if (node && node.locked) {
    if (!(await ensureUnlocked())) return;
    node = findNode(state.trees[section], path);
  }
  const name = await prompt({ title: 'Umbenennen', value: node ? node.title : '', okLabel: 'Umbenennen' });
  if (!name || !name.trim()) return;
  if (state.active && state.active.section === section && state.active.path === path) {
    const input = section === 'notes' ? $('#note-title') : $('#snippet-title');
    input.value = name.trim();
    markDirty();
    await saveNow();
    return;
  }
  try {
    const doc = await api.read(section, path);
    await api.save(section, path, { ...doc, title: name.trim() });
    await refreshTree();
  } catch (err) {
    toast('Umbenennen fehlgeschlagen: ' + err.message, 'error');
  }
}

async function duplicateItem(path) {
  const section = state.section;
  await saveNow();
  try {
    let doc = await api.read(section, path);
    if (doc.locked) {
      if (!(await ensureUnlocked())) return;
      doc = await api.read(section, path);
    }
    const res = await api.create(section, dirname(path), { ...doc, title: doc.title + ' (Kopie)' }, doc.protected ? { protected: true } : undefined);
    await refreshTree();
    await openItem(section, res.path);
  } catch (err) {
    toast('Duplizieren fehlgeschlagen: ' + err.message, 'error');
  }
}

async function moveNode(path, targetFolder) {
  await saveNow();
  try {
    const res = await api.move(state.section, path, targetFolder);
    if (targetFolder) expandTo(state.section, targetFolder);
    afterPathChange(path, res.path);
    await refreshTree();
  } catch (err) {
    toast('Verschieben fehlgeschlagen: ' + err.message, 'error');
  }
}

/** Aktualisiert den Pfad der geöffneten Notiz, wenn sie (oder ihr Ordner) verschoben wurde. */
function afterPathChange(oldPath, newPath) {
  const section = state.section;
  const a = state.active;
  if (a && a.section === section) {
    if (a.path === oldPath) a.path = newPath;
    else if (a.path.startsWith(oldPath + '/')) a.path = newPath + a.path.slice(oldPath.length);
    rememberLastOpen();
    updateBreadcrumb();
  }
  const sel = state.selectedFolder[section];
  if (sel === oldPath) state.selectedFolder[section] = newPath;
  else if (sel.startsWith(oldPath + '/')) state.selectedFolder[section] = newPath + sel.slice(oldPath.length);
  for (const k of [...state.expanded]) {
    const prefix = expKey(section, oldPath);
    if (k === prefix || k.startsWith(prefix + '/')) {
      state.expanded.delete(k);
      state.expanded.add(expKey(section, newPath) + k.slice(prefix.length));
    }
  }
  store.set('expanded', [...state.expanded]);
}

async function deleteNode(path, type) {
  const section = state.section;
  const node = findNode(state.trees[section], path);
  const name = type === 'folder' ? path.split('/').pop() : node ? node.title : path;
  const count = type === 'folder' && node ? countItems(node.children) : 0;
  const ok = await confirmDialog({
    title: type === 'folder' ? `Ordner „${name}“ löschen?` : `„${name}“ löschen?`,
    text:
      (type === 'folder' && count ? `Der Ordner enthält ${count} Einträge. ` : '') +
      'Wird in den Windows-Papierkorb verschoben und kann von dort wiederhergestellt werden.',
    okLabel: 'Löschen',
    danger: true,
  });
  if (!ok) return;
  const a = state.active;
  const affectsActive = a && a.section === section && (a.path === path || a.path.startsWith(path + '/'));
  if (affectsActive) {
    clearTimeout(saveTimer);
    state.dirty = false;
    await saveChain;
  }
  try {
    await api.remove(section, path);
    if (affectsActive) closeEditor();
    if (state.selectedFolder[section] === path || state.selectedFolder[section].startsWith(path + '/')) {
      state.selectedFolder[section] = dirname(path);
    }
    await refreshTree();
    toast('In den Papierkorb verschoben');
  } catch (err) {
    toast('Löschen fehlgeschlagen: ' + err.message, 'error');
  }
}

async function copySnippet(path) {
  try {
    let code;
    if (state.active && state.active.section === 'snippets' && state.active.path === path) code = codeEditor.value;
    else code = (await api.read('snippets', path)).code;
    await api.copy(code);
    toast('Code in die Zwischenablage kopiert', 'ok');
  } catch (err) {
    toast('Kopieren fehlgeschlagen: ' + err.message, 'error');
  }
}

// ---------------------------------------------------------------------------
// Öffnen / Anzeigen
// ---------------------------------------------------------------------------
async function openItem(section, path, { keepScroll = false } = {}) {
  if (!(state.active && state.active.section === section && state.active.path === path && keepScroll)) await saveNow();
  let doc;
  try {
    doc = await api.read(section, path);
  } catch (err) {
    toast('Konnte nicht geöffnet werden: ' + err.message, 'error');
    await refreshTree(section);
    return;
  }
  state.active = { section, path, updated: doc.updated, created: doc.created, protected: !!doc.protected, locked: !!doc.locked };
  state.dirty = false;
  state.selectedFolder[section] = dirname(path);
  if (dirname(path)) expandTo(section, dirname(path));
  rememberLastOpen();

  $('#empty-state').hidden = true;
  if (doc.locked) {
    showLockedView(doc);
    renderTree();
    return;
  }
  $('#locked-view').hidden = true;
  $('#note-view').hidden = section !== 'notes';
  $('#snippet-view').hidden = section !== 'snippets';

  if (section === 'notes') {
    const scroll = noteEditor.host.scrollTop;
    $('#note-title').value = doc.title;
    noteEditor.setContent(doc.content);
    updateProtectButton();
    noteEditor.host.scrollTop = keepScroll ? scroll : 0;
  } else {
    $('#snippet-title').value = doc.title;
    langSelect.value = LANGUAGES.some(([id]) => id === doc.language) ? doc.language : 'auto';
    $('#snippet-tags').value = doc.tags.join(', ');
    $('#snippet-description').value = doc.description;
    autoGrow($('#snippet-description'));
    codeEditor.setLanguage(langSelect.value);
    codeEditor.value = doc.code;
  }
  setStatus('');
  updateMeta();
  updateBreadcrumb();
  renderTree();
  const row = $(`#tree .row.item[data-path="${CSS.escape(path)}"]`);
  if (row) row.scrollIntoView({ block: 'nearest' });
}

function closeEditor() {
  state.active = null;
  state.dirty = false;
  $('#locked-view').hidden = true;
  $('#note-view').hidden = true;
  $('#snippet-view').hidden = true;
  showEmptyState();
}

function showEmptyState() {
  const e = $('#empty-state');
  e.hidden = false;
  const notes = state.section === 'notes';
  e.querySelector('.empty-icon').innerHTML = icon(notes ? 'note' : 'code', 40);
  e.querySelector('h2').textContent = notes ? 'Keine Notiz geöffnet' : 'Kein Snippet geöffnet';
  e.querySelector('p').innerHTML = `Wähle links ${notes ? 'eine Notiz' : 'ein Snippet'} aus oder lege mit <kbd>Strg</kbd> + <kbd>N</kbd> ${
    notes ? 'eine neue' : 'ein neues'
  } an.`;
}

function rememberLastOpen() {
  if (state.active) state.lastOpen[state.active.section] = state.active.path;
  store.set('lastOpen', state.lastOpen);
}

const fmtDate = (ms) =>
  new Date(ms).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });

function updateMeta() {
  const a = state.active;
  if (!a) return;
  const parts = [];
  if (a.created) parts.push(`Erstellt ${fmtDate(Date.parse(a.created))}`);
  if (a.updated) parts.push(`Geändert ${fmtDate(a.updated)}`);
  if (a.section === 'notes') {
    const words = (noteEditor.getText().match(/\S+/g) || []).length;
    parts.push(`${words} ${words === 1 ? 'Wort' : 'Wörter'}`);
    $('#note-meta').textContent = parts.join(' · ');
  } else {
    const lines = codeEditor.value ? codeEditor.value.split('\n').length : 0;
    parts.push(`${lines} Zeilen`);
    if (langSelect.value === 'auto' && codeEditor.detected) parts.push(`erkannt: ${languageLabel(codeEditor.detected)}`);
    $('#snippet-meta').textContent = parts.join(' · ');
  }
}

function updateBreadcrumb() {
  const a = state.active;
  if (!a) return;
  const folder = dirname(a.path);
  const html = [SECTION_LABEL[a.section], ...folder.split('/').filter(Boolean)]
    .map((p) => `<span>${esc(p)}</span>`)
    .join(`<span class="sep">›</span>`);
  $(a.section === 'notes' ? '#note-breadcrumb' : '#snippet-breadcrumb').innerHTML = html;
}

// ---------------------------------------------------------------------------
// Bereiche & Suche
// ---------------------------------------------------------------------------
async function switchSection(section) {
  if (section === state.section) return;
  await saveNow();
  if (state.section === 'timesheet') await timesheet.flush();
  state.section = section;
  store.set('section', section);
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.section === section));
  $('#sidebar').classList.toggle('ts-mode', section === 'timesheet');
  if (section === 'timesheet') {
    state.active = null;
    $('#locked-view').hidden = true;
    $('#note-view').hidden = true;
    $('#snippet-view').hidden = true;
    $('#empty-state').hidden = true;
    await timesheet.show();
    return;
  }
  timesheet.hide();
  $('#btn-new-item-label').textContent = section === 'notes' ? 'Neue Notiz' : 'Neues Snippet';
  $('#btn-new-item').title = (section === 'notes' ? 'Neue Notiz' : 'Neues Snippet') + ' (Strg+N)';
  if (!state.trees[section].length) await refreshTree(section);
  renderTree();
  const last = state.lastOpen[section];
  if (last && findNode(state.trees[section], last)) await openItem(section, last);
  else {
    state.active = null;
    $('#locked-view').hidden = true;
    $('#note-view').hidden = true;
    $('#snippet-view').hidden = true;
    showEmptyState();
  }
}

document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => switchSection(t.dataset.section)));

const searchInput = $('#search');
searchInput.addEventListener('input', () => {
  state.search = searchInput.value;
  renderTree();
});
searchInput.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    clearSearch();
  } else if (e.key === 'Enter' || e.key === 'ArrowDown') {
    const first = $('#tree .row.item');
    if (first && e.key === 'Enter') openItem(state.section, first.dataset.path);
  }
});
function clearSearch() {
  searchInput.value = '';
  state.search = '';
  renderTree();
}

// ---------------------------------------------------------------------------
// Felder der Editoren
// ---------------------------------------------------------------------------
for (const sel of ['#note-title', '#snippet-title', '#snippet-tags', '#snippet-description']) {
  $(sel).addEventListener('input', () => markDirty());
}
$('#note-title').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === 'ArrowDown') {
    e.preventDefault();
    noteEditor.focus(false);
  }
});
$('#snippet-title').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    codeEditor.focus();
  }
});
langSelect.addEventListener('change', () => {
  codeEditor.setLanguage(langSelect.value);
  markDirty();
  updateMeta();
});
$('#snippet-description').addEventListener('input', (e) => autoGrow(e.target));
function autoGrow(ta) {
  ta.style.height = 'auto';
  ta.style.height = Math.min(ta.scrollHeight + 2, 200) + 'px';
}
$('#snippet-copy').addEventListener('click', async () => {
  await api.copy(codeEditor.value);
  const b = $('#snippet-copy');
  b.classList.add('copied');
  b.querySelector('.ico').innerHTML = icon('check');
  b.querySelector('span:last-child').textContent = 'Kopiert';
  setTimeout(() => {
    b.classList.remove('copied');
    b.querySelector('.ico').innerHTML = icon('copy');
    b.querySelector('span:last-child').textContent = 'Kopieren';
  }, 1500);
});

// Meta (Wortzahl) gelegentlich aktualisieren
let metaTimer;
document.addEventListener('input', () => {
  clearTimeout(metaTimer);
  metaTimer = setTimeout(updateMeta, 500);
});

// ---------------------------------------------------------------------------
// Buttons, Tastenkürzel, Fensterereignisse
// ---------------------------------------------------------------------------
$('#btn-new-item').addEventListener('click', () => createItem());
$('#btn-new-folder').addEventListener('click', () => createFolder());

document.addEventListener('keydown', (e) => {
  if (document.querySelector('dialog[open]')) return;
  const ctrl = e.ctrlKey && !e.altKey;
  if (!ctrl) {
    if (e.key === 'Escape') {
      hideMenu();
      hidePopover();
    }
    return;
  }
  const k = e.key.toLowerCase();
  if (e.code === 'Digit1' && !e.shiftKey) {
    e.preventDefault();
    switchSection('notes');
  } else if (e.code === 'Digit2' && !e.shiftKey) {
    e.preventDefault();
    switchSection('snippets');
  } else if (e.code === 'Digit3' && !e.shiftKey) {
    e.preventDefault();
    switchSection('timesheet');
  } else if (isTimesheet()) {
    // Im Stundenzettel: Strg+N springt in die Eingabezeile, Strg+S speichert
    if (k === 'n' && !e.shiftKey) {
      e.preventDefault();
      timesheet.focusForm();
    } else if (k === 's') {
      e.preventDefault();
      timesheet.flush();
    }
  } else if (k === 'n' && !e.shiftKey) {
    e.preventDefault();
    createItem();
  } else if (k === 'n' && e.shiftKey) {
    e.preventDefault();
    createFolder();
  } else if (k === 'f' && !e.shiftKey) {
    e.preventDefault();
    searchInput.focus();
    searchInput.select();
  } else if (k === 's') {
    e.preventDefault();
    if (state.active) {
      state.dirty = true;
      saveNow();
    }
  } else if (k === 'c' && e.shiftKey && state.active && state.active.section === 'snippets') {
    e.preventDefault();
    $('#snippet-copy').click();
  }
});

// Änderungen von außen (OneDrive-Sync, anderer Rechner)
let externalTimer;
async function onExternalChange() {
  clearTimeout(externalTimer);
  externalTimer = setTimeout(async () => {
    await Promise.all([refreshTree('notes'), refreshTree('snippets'), refreshVaultStatus()]);
    checkOneDrive();
    if (isTimesheet()) await timesheet.onExternalChange().catch(() => {});
    const a = state.active;
    if (!a || a.locked || state.dirty || state.saving || Date.now() - state.lastSaveAt < 2000) return;
    const node = findNode(state.trees[a.section], a.path);
    if (!node) {
      // Datei existiert nicht mehr (z. B. auf anderem Rechner gelöscht/umbenannt)
      try {
        await api.read(a.section, a.path);
      } catch {
        closeEditor();
        toast('Die geöffnete Datei wurde außerhalb der App verschoben oder gelöscht.');
      }
      return;
    }
    if (Math.abs(node.updated - a.updated) > 1) {
      const focused = document.activeElement;
      const hadFocus = focused && (noteEditor.el.contains(focused) || focused.closest('#snippet-view'));
      await openItem(a.section, a.path, { keepScroll: true });
      if (!hadFocus) toast('Aktualisiert – Änderungen wurden synchronisiert');
    }
  }, 300);
}
api.onDataChanged(onExternalChange);
window.addEventListener('focus', onExternalChange);

api.onClosing(async () => {
  try {
    await Promise.all([saveNow(), timesheet.flush()]);
  } finally {
    api.readyToClose();
  }
});

// Seitenleiste in der Breite ändern
(() => {
  const sidebar = $('#sidebar');
  const w = store.get('sidebarWidth', 290);
  sidebar.style.width = w + 'px';
  const resizer = $('#resizer');
  resizer.addEventListener('mousedown', (e) => {
    e.preventDefault();
    document.body.classList.add('resizing');
    const move = (ev) => {
      const nw = Math.max(200, Math.min(560, ev.clientX));
      sidebar.style.width = nw + 'px';
    };
    const up = () => {
      document.body.classList.remove('resizing');
      store.set('sidebarWidth', parseInt(sidebar.style.width, 10));
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  });
})();

// ---------------------------------------------------------------------------
// Einstellungen & Design
// ---------------------------------------------------------------------------
const media = window.matchMedia('(prefers-color-scheme: dark)');
function applyTheme(theme) {
  const resolved = theme === 'system' ? (media.matches ? 'dark' : 'light') : theme;
  document.documentElement.dataset.theme = resolved;
  document.querySelectorAll('#theme-switch button').forEach((b) => b.classList.toggle('active', b.dataset.themeValue === theme));
}
media.addEventListener('change', () => state.settings && applyTheme(state.settings.theme));

function updateDataDirHint() {
  const dir = state.settings.dataDir;
  $('#data-dir').textContent = dir;
  const hint = $('#sync-hint');
  const od = state.onedrive;
  const inOneDrive = od ? od.inOneDrive : /onedrive/i.test(dir);
  const problem = od && od.problems.some((p) => p.kind !== 'conflicts');
  hint.innerHTML = !inOneDrive ? 'Lokal' : problem ? '⚠ OneDrive' : '☁ OneDrive';
  hint.title = !inOneDrive
    ? 'Nicht im OneDrive – keine Synchronisation:\n' + dir
    : problem
      ? 'OneDrive synchronisiert gerade nicht – Klicken für Details\n' + dir
      : 'Wird über OneDrive synchronisiert:\n' + dir;
  hint.classList.toggle('warn', !inOneDrive || !!problem);
}

// ---------------------------------------------------------------------------
// OneDrive-Zustand: Warnung, wenn nicht angemeldet/gestartet oder bei Konfliktkopien
// ---------------------------------------------------------------------------
let oneDriveChecking = null;
let oneDriveLastCheck = 0;
function checkOneDrive(force = false) {
  if (oneDriveChecking) return oneDriveChecking;
  if (!force && Date.now() - oneDriveLastCheck < 20000) return Promise.resolve(state.onedrive);
  oneDriveChecking = api.onedrive
    .status()
    .then((s) => {
      state.onedrive = s;
      oneDriveLastCheck = Date.now();
      renderSyncWarning();
      updateDataDirHint();
      return s;
    })
    .catch(() => null)
    .finally(() => {
      oneDriveChecking = null;
    });
  return oneDriveChecking;
}

function renderSyncWarning() {
  const s = state.onedrive;
  const box = $('#sync-warning');
  if (!s || !s.problems.length) {
    box.hidden = true;
    if ($('#sync-dialog').open) renderSyncDialog();
    return;
  }
  const kinds = s.problems.map((p) => p.kind);
  let text;
  if (kinds.includes('signedOut')) text = 'OneDrive ist nicht angemeldet – keine Synchronisation.';
  else if (kinds.includes('notRunning')) text = 'OneDrive läuft nicht – keine Synchronisation.';
  else text = s.conflicts.length === 1 ? 'Eine OneDrive-Konfliktkopie gefunden.' : `${s.conflicts.length} OneDrive-Konfliktkopien gefunden.`;
  $('#sync-warning-text').textContent = text;
  box.classList.toggle('severe', kinds.includes('signedOut') || kinds.includes('notRunning'));
  box.hidden = false;
  if ($('#sync-dialog').open) renderSyncDialog();
}

function conflictTarget(rel) {
  const [top, ...rest] = rel.split('/');
  const section = top === 'Notizen' ? 'notes' : top === 'Snippets' ? 'snippets' : null;
  return section ? { section, path: rest.join('/') } : null;
}

function renderSyncDialog() {
  const s = state.onedrive;
  const body = $('#sync-dialog-body');
  if (!s || !s.problems.length) {
    body.innerHTML = `<p class="ok-text">Alles in Ordnung: OneDrive läuft, ist angemeldet und es gibt keine Konfliktkopien.</p>`;
    return;
  }
  const parts = [];
  for (const p of s.problems.filter((x) => x.kind !== 'conflicts')) {
    parts.push(`<p class="sync-problem">${icon('alert', 16)}<span>${esc(p.text)}</span></p>`);
  }
  if (s.problems.some((p) => p.kind !== 'conflicts')) {
    parts.push(`<p class="muted small">So behebst du es: OneDrive über das Startmenü öffnen und dich anmelden. Danach gleicht OneDrive die Änderungen von selbst ab.
      Bis dahin geht nichts verloren – die App speichert lokal und legt zusätzlich lokale Sicherungen an (Einstellungen → Lokale Sicherung).
      Bearbeite in der Zwischenzeit möglichst nicht dieselben Notizen auf einem anderen Rechner, sonst entstehen Konfliktkopien.</p>`);
  }
  if (s.conflicts.length) {
    const c = s.problems.find((p) => p.kind === 'conflicts');
    parts.push(`<p class="sync-problem">${icon('alert', 16)}<span>${esc(c.text)}</span></p>
      <p class="muted small">OneDrive hängt dabei den Rechnernamen an den Dateinamen. Vergleiche die Kopie mit dem Original, übernimm, was fehlt, und lösche danach die Kopie.
      Konfliktkopien von Stundenzetteln zeigt die App nicht an – deren Einträge bitte von Hand übernehmen.</p>
      <div class="conflict-list">${s.conflicts
        .map((rel) => {
          const t = conflictTarget(rel);
          return `<div class="conflict-row"><span class="conflict-path">${esc(rel.replace(/\//g, ' › '))}</span>
            ${t ? `<button type="button" class="btn small" data-open="${esc(rel)}">Öffnen</button>` : ''}
            <button type="button" class="btn ghost small" data-reveal="${esc(rel)}">Im Explorer zeigen</button></div>`;
        })
        .join('')}</div>`);
  }
  body.innerHTML = parts.join('');
}

function showSyncDialog() {
  renderSyncDialog();
  $('#sync-dialog').showModal();
}
$('#sync-warning-details').addEventListener('click', showSyncDialog);
$('#sync-hint').addEventListener('click', () => {
  if (state.onedrive && state.onedrive.inOneDrive) showSyncDialog();
});
$('#sync-recheck').addEventListener('click', () => checkOneDrive(true));
$('#sync-dialog-body').addEventListener('click', async (e) => {
  const open = e.target.closest('[data-open]');
  const reveal = e.target.closest('[data-reveal]');
  if (reveal) api.onedrive.reveal(reveal.dataset.reveal);
  if (open) {
    const t = conflictTarget(open.dataset.open);
    $('#sync-dialog').close();
    if (state.section !== t.section) await switchSection(t.section);
    await openItem(t.section, t.path);
  }
});
// Regelmäßig prüfen (OneDrive kann sich jederzeit abmelden oder beendet werden)
setInterval(() => checkOneDrive(true), 2 * 60 * 1000);

$('#btn-settings').addEventListener('click', () => {
  timesheet.loadName();
  refreshVaultStatus();
  refreshBackupInfo();
  $('#settings-dialog').showModal();
});
document.querySelectorAll('#theme-switch button').forEach((b) =>
  b.addEventListener('click', async () => {
    state.settings.theme = b.dataset.themeValue;
    applyTheme(state.settings.theme);
    await api.setTheme(state.settings.theme);
  })
);
$('#btn-choose-dir').addEventListener('click', async () => {
  await saveNow();
  const dir = await api.chooseDataDir().catch((err) => toast(err.message, 'error'));
  if (!dir) return;
  state.settings.dataDir = dir;
  updateDataDirHint();
  closeEditor();
  await refreshVaultStatus();
  checkOneDrive(true);
  state.lastOpen = { notes: null, snippets: null };
  rememberLastOpen();
  state.selectedFolder = { notes: '', snippets: '' };
  await Promise.all([refreshTree('notes'), refreshTree('snippets')]);
  if (isTimesheet()) {
    $('#empty-state').hidden = true;
    await timesheet.load(timesheet.month);
  }
  timesheet.loadName();
  toast('Datenordner gewechselt');
});
$('#btn-open-dir').addEventListener('click', () => api.openDataDir());

// ---------------------------------------------------------------------------
// Geschützte Notizen (Tresor). Der Schlüssel liegt nur im Hauptprozess.
// ---------------------------------------------------------------------------
const vaultState = { exists: false, unlocked: false };

async function refreshVaultStatus() {
  try {
    Object.assign(vaultState, await api.vault.status());
  } catch {
    /* egal */
  }
  $('#btn-lock').hidden = !vaultState.unlocked;
  $('#vault-status').textContent = !vaultState.exists
    ? 'Noch nicht eingerichtet. Das Passwort legst du fest, wenn du die erste Notiz schützt. Es gilt auf allen Rechnern (wird über OneDrive mit abgeglichen).'
    : vaultState.unlocked
      ? 'Entsperrt – geschützte Notizen sind gerade lesbar.'
      : 'Gesperrt.';
  $('#btn-vault-setup').hidden = vaultState.exists;
  $('#btn-vault-change').hidden = !vaultState.exists;
  $('#vault-autolock').value = String(store.get('autoLockMinutes', 10));
  updateProtectButton();
}

function updateProtectButton() {
  const b = $('#note-protect');
  const a = state.active;
  const on = !!(a && a.protected);
  b.classList.toggle('on', on);
  b.innerHTML = on ? `${icon('lock', 13)}<span>Geschützt · Sperren</span>` : `${icon('unlock', 13)}<span>Schützen</span>`;
  b.title = on ? 'Verschlüsselt gespeichert. Klicken, um geschützte Notizen jetzt zu sperren.' : 'Notiz mit Passwort schützen (verschlüsseln)';
}

/** Passwort-Dialog: mode = 'setup' | 'unlock' | 'change'. Ergebnis: true bei Erfolg. */
function vaultDialog(mode) {
  const dlg = $('#vault-dialog');
  const err = $('#vault-error');
  const old = $('#vault-old');
  const pw = $('#vault-pw');
  const pw2 = $('#vault-pw2');
  const ok = $('#vault-ok');
  const texts = {
    setup: [
      'Passwort für geschützte Notizen',
      'Mit diesem Passwort werden alle geschützten Notizen verschlüsselt – auf allen deinen Rechnern dasselbe. ' +
        'Wenn du es vergisst, lassen sich die Notizen nicht wiederherstellen. Speichere es am besten zusätzlich in einem Passwort-Manager.',
      'Festlegen',
    ],
    unlock: ['Geschützte Notizen entsperren', '', 'Entsperren'],
    change: ['Passwort ändern', 'Die Notizen bleiben dabei erhalten. Das neue Passwort gilt danach auf allen Rechnern.', 'Ändern'],
  }[mode];
  $('#vault-title').textContent = texts[0];
  $('#vault-text').textContent = texts[1];
  $('#vault-text').hidden = !texts[1];
  ok.textContent = texts[2];
  $('#vault-old-field').hidden = mode !== 'change';
  $('#vault-pw2-field').hidden = mode === 'unlock';
  $('#vault-pw-label').textContent = mode === 'change' ? 'Neues Passwort' : 'Passwort';
  for (const i of [old, pw, pw2]) i.value = '';
  err.hidden = true;
  dlg.showModal();
  (mode === 'change' ? old : pw).focus();

  return new Promise((resolve) => {
    const fail = (msg) => {
      err.textContent = msg;
      err.hidden = false;
      dlg.querySelector('form').classList.remove('shake');
      void dlg.offsetWidth;
      dlg.querySelector('form').classList.add('shake');
    };
    const onSubmit = async (e) => {
      e.preventDefault();
      if (ok.disabled) return;
      if (mode !== 'unlock') {
        if (pw.value.length < 8) return fail('Das Passwort muss mindestens 8 Zeichen haben.');
        if (pw.value !== pw2.value) return fail('Die beiden Passwörter stimmen nicht überein.');
      }
      ok.disabled = true;
      try {
        if (mode === 'setup') await api.vault.setup(pw.value);
        else if (mode === 'change') await api.vault.changePassword(old.value, pw.value);
        else if (!(await api.vault.unlock(pw.value))) {
          pw.select();
          return fail('Falsches Passwort.');
        }
        finish(true);
      } catch (ex) {
        fail(ex.message);
      } finally {
        ok.disabled = false;
      }
    };
    const onCancel = () => finish(false);
    const finish = (result) => {
      dlg.querySelector('form').removeEventListener('submit', onSubmit);
      $('#vault-cancel').removeEventListener('click', onCancel);
      dlg.removeEventListener('cancel', onCancel);
      for (const i of [old, pw, pw2]) i.value = '';
      if (dlg.open) dlg.close();
      resolve(result);
    };
    dlg.querySelector('form').addEventListener('submit', onSubmit);
    $('#vault-cancel').addEventListener('click', onCancel);
    dlg.addEventListener('cancel', onCancel);
  });
}

/** Stellt sicher, dass der Tresor entsperrt ist (legt ihn beim ersten Mal an). */
async function ensureUnlocked() {
  await refreshVaultStatus();
  if (vaultState.unlocked) return true;
  const ok = await vaultDialog(vaultState.exists ? 'unlock' : 'setup');
  if (ok) await afterUnlock();
  return ok;
}

async function afterUnlock() {
  lastActivity = Date.now();
  await refreshVaultStatus();
  await refreshTree('notes');
  const a = state.active;
  if (a && a.locked) await openItem(a.section, a.path);
}

function showLockedView(doc) {
  $('#note-view').hidden = true;
  $('#snippet-view').hidden = true;
  $('#empty-state').hidden = true;
  $('#locked-view').hidden = false;
  $('#locked-view .empty-icon').innerHTML = icon('lock', 40);
  noteEditor.setContent('');
  $('#note-title').value = '';
  const form = $('#unlock-form');
  const text = $('#locked-text');
  $('#unlock-error').hidden = true;
  if (!vaultState.exists) {
    form.hidden = true;
    text.textContent =
      'Diese Notiz ist verschlüsselt, aber die Tresor-Datei (tresor.json) fehlt in diesem Datenordner noch. Warte, bis OneDrive alles synchronisiert hat.';
  } else if (doc.unreadable) {
    form.hidden = true;
    text.textContent = 'Diese Notiz wurde mit einem anderen Tresor verschlüsselt und lässt sich mit deinem Passwort nicht öffnen.';
  } else {
    form.hidden = false;
    text.textContent = 'Gib dein Passwort ein, um geschützte Notizen zu öffnen.';
    setTimeout(() => $('#unlock-password').focus(), 0);
  }
}

$('#unlock-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = $('#unlock-password');
  const err = $('#unlock-error');
  if (!input.value) return input.focus();
  const ok = await api.vault.unlock(input.value).catch((ex) => {
    err.textContent = ex.message;
    return null;
  });
  if (ok) {
    input.value = '';
    await afterUnlock();
    return;
  }
  if (ok === false) err.textContent = 'Falsches Passwort.';
  err.hidden = false;
  input.select();
  const form = $('#unlock-form');
  form.classList.remove('shake');
  void form.offsetWidth;
  form.classList.add('shake');
});

/** Sperrt den Tresor: speichert vorher, entfernt Klartext aus der Anzeige. */
async function lockVault(message = '') {
  if (!vaultState.unlocked) return;
  await saveNow();
  await api.vault.lock();
  await refreshVaultStatus();
  const a = state.active;
  if (a && a.protected) {
    a.locked = true;
    state.dirty = false;
    showLockedView({});
  }
  await refreshTree('notes');
  if (message) toast(message);
}

async function protectItem(path) {
  const node = findNode(state.trees.notes, path);
  if (!node || node.protected) return;
  if (!(await ensureUnlocked())) return;
  const ok = await confirmDialog({
    title: `„${node.title}“ schützen?`,
    text:
      'Die Notiz wird verschlüsselt gespeichert; die bisherige lesbare Datei wird endgültig gelöscht (nicht in den Papierkorb). ' +
      'Hinweis: OneDrive kann ältere Versionen noch eine Zeit lang im Online-Papierkorb bzw. Versionsverlauf aufheben – ' +
      'für sehr vertrauliche Inhalte am besten gleich „Neue geschützte Notiz“ verwenden.',
    okLabel: 'Schützen',
  });
  if (!ok) return;
  await saveNow();
  try {
    const res = await api.protect(path);
    const wasActive = state.active && state.active.section === 'notes' && state.active.path === path;
    afterPathChange(path, res.path);
    await refreshTree('notes');
    if (wasActive) await openItem('notes', res.path, { keepScroll: true });
    toast('Die Notiz ist jetzt geschützt', 'ok');
  } catch (err) {
    toast('Schützen fehlgeschlagen: ' + err.message, 'error');
  }
}

async function unprotectItem(path) {
  if (!(await ensureUnlocked())) return;
  const node = findNode(state.trees.notes, path);
  const ok = await confirmDialog({
    title: `Schutz für „${node ? node.title : 'Notiz'}“ aufheben?`,
    text: 'Die Notiz wird wieder als normale, lesbare Datei gespeichert.',
    okLabel: 'Schutz aufheben',
  });
  if (!ok) return;
  await saveNow();
  try {
    const res = await api.unprotect(path);
    const wasActive = state.active && state.active.section === 'notes' && state.active.path === path;
    afterPathChange(path, res.path);
    await refreshTree('notes');
    if (wasActive) await openItem('notes', res.path, { keepScroll: true });
    toast('Schutz aufgehoben');
  } catch (err) {
    toast('Fehlgeschlagen: ' + err.message, 'error');
  }
}

$('#note-protect').addEventListener('click', () => {
  const a = state.active;
  if (!a) return;
  if (a.protected) lockVault('Geschützte Notizen gesperrt');
  else protectItem(a.path);
});
$('#btn-lock').addEventListener('click', () => lockVault('Geschützte Notizen gesperrt'));
$('#btn-vault-setup').addEventListener('click', async () => {
  if (await vaultDialog('setup')) {
    await afterUnlock();
    toast('Passwort festgelegt', 'ok');
  }
});
$('#btn-vault-change').addEventListener('click', async () => {
  if (await vaultDialog('change')) {
    await afterUnlock();
    toast('Passwort geändert', 'ok');
  }
});
$('#vault-autolock').addEventListener('change', (e) => store.set('autoLockMinutes', Number(e.target.value)));

// Automatisch sperren: nach Inaktivität und wenn Windows gesperrt wird
let lastActivity = Date.now();
for (const ev of ['mousedown', 'keydown', 'wheel', 'mousemove']) {
  window.addEventListener(ev, () => (lastActivity = Date.now()), { passive: true, capture: true });
}
setInterval(() => {
  const min = store.get('autoLockMinutes', 10);
  if (vaultState.unlocked && min > 0 && Date.now() - lastActivity > min * 60000) {
    lockVault('Geschützte Notizen wurden automatisch gesperrt');
  }
}, 20000);
api.vault.onAutoLock(() => lockVault('Geschützte Notizen wurden gesperrt'));

// ---------------------------------------------------------------------------
// Lokale Sicherungen
// ---------------------------------------------------------------------------
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const fmtSize = (b) => (b < 1024 * 1024 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${(b / 1024 / 1024).toFixed(1).replace('.', ',')} MB`);
function fmtAgo(iso) {
  const min = Math.round((Date.now() - Date.parse(iso)) / 60000);
  if (min < 1) return 'gerade eben';
  if (min < 60) return `vor ${min} Min.`;
  const h = Math.round(min / 60);
  if (h < 24) return `vor ${h} Std.`;
  const d = Math.round(h / 24);
  return d === 1 ? 'vor 1 Tag' : `vor ${d} Tagen`;
}

async function refreshBackupInfo() {
  try {
    const s = await api.backup.status();
    $('#backup-dir').textContent = s.dir;
    const last = s.list[0];
    $('#backup-info').textContent = s.error
      ? `Letzte Sicherung fehlgeschlagen: ${s.error}`
      : last
        ? `Letzte Sicherung: ${fmtDate(Date.parse(last.created))} (${fmtAgo(last.created)}) · ${plural(s.list.length, 'Sicherung', 'Sicherungen')} vorhanden`
        : 'Noch keine Sicherung vorhanden.';
    $('#backup-info').classList.toggle('error-text', !!s.error);
    $('#btn-backup-restore').disabled = !s.list.length;
    return s;
  } catch (err) {
    $('#backup-info').textContent = err.message;
    return null;
  }
}

$('#btn-backup-now').addEventListener('click', async () => {
  const b = $('#btn-backup-now');
  b.disabled = true;
  try {
    await saveNow();
    await timesheet.flush();
    const res = await api.backup.now();
    if (res.error) toast('Sicherung fehlgeschlagen: ' + res.error, 'error');
    else if (res.skipped) toast(res.skipped + ' Die letzte Sicherung ist aktuell.', 'ok');
    else toast(`Gesichert: ${plural(res.files, 'Datei', 'Dateien')}${res.failed && res.failed.length ? `, ${res.failed.length} nicht lesbar` : ''}`, 'ok');
  } finally {
    b.disabled = false;
    refreshBackupInfo();
  }
});
$('#btn-backup-open').addEventListener('click', () => api.backup.openDir());
$('#btn-backup-choose').addEventListener('click', async () => {
  try {
    const dir = await api.backup.chooseDir();
    if (dir) toast('Sicherungsordner geändert', 'ok');
  } catch (err) {
    toast(err.message, 'error');
  }
  setTimeout(refreshBackupInfo, 1500);
});

$('#btn-backup-restore').addEventListener('click', async () => {
  const s = await refreshBackupInfo();
  if (!s || !s.list.length) return;
  $('#backup-list').innerHTML = s.list
    .map(
      (b, i) => `
      <label class="backup-row">
        <input type="radio" name="backup" value="${esc(b.name)}" ${i === 0 ? 'checked' : ''}>
        <span class="backup-date">${esc(new Date(b.created).toLocaleString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' }))}
          <span class="backup-reason">${esc([b.reason, b.files ? plural(b.files, 'Datei', 'Dateien') : ''].filter(Boolean).join(' · '))}</span></span>
        <span class="backup-ago">${esc(fmtAgo(b.created))}</span>
        <span class="backup-size">${esc(fmtSize(b.size))}</span>
      </label>`
    )
    .join('');
  $('#backup-dialog').showModal();
});
$('#backup-cancel').addEventListener('click', () => $('#backup-dialog').close());
$('#backup-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const sel = $('#backup-list input:checked');
  if (!sel) return;
  const ok = $('#backup-ok');
  ok.disabled = true;
  try {
    await saveNow();
    await timesheet.flush();
    const res = await api.backup.restore(sel.value);
    $('#backup-dialog').close();
    toast(
      res.written
        ? `${plural(res.written, 'Datei', 'Dateien')} wiederhergestellt (${res.unchanged} schon aktuell). Der vorherige Stand wurde gesichert.`
        : 'Alles war schon auf dem Stand der Sicherung.',
      'ok'
    );
    state.lastSaveAt = 0;
    onExternalChange();
    refreshBackupInfo();
  } catch (err) {
    toast('Wiederherstellen fehlgeschlagen: ' + err.message, 'error');
  } finally {
    ok.disabled = false;
  }
});
api.backup.onDone(() => {
  if ($('#settings-dialog').open) refreshBackupInfo();
});

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------
async function init() {
  hydrateIcons();
  state.settings = await api.getSettings();
  applyTheme(state.settings.theme);
  updateDataDirHint();
  await refreshVaultStatus();
  checkOneDrive(true);
  const section = ['notes', 'snippets', 'timesheet'].includes(state.section) ? state.section : 'notes';
  state.section = ''; // damit switchSection greift
  await Promise.all([refreshTree('notes'), refreshTree('snippets')]);
  await switchSection(section);
  if (!state.active && section !== 'timesheet') {
    // Beim allerersten Start die erste Notiz öffnen
    const first = flatten(state.trees[section])[0];
    if (first) await openItem(section, first.path);
  }
}

init().catch((err) => {
  console.error(err);
  toast('Fehler beim Start: ' + err.message, 'error');
});

// Für Tests/Debugging
window.__ns = { state, openItem, createItem, createFolder, switchSection, noteEditor, codeEditor, saveNow, timesheet, lockVault, protectItem, unprotectItem, vaultState };
