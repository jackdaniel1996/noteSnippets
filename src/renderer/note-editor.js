// Rich-Text-Editor auf Basis von contenteditable.
import { icon } from './icons.js';
import { sanitizeHtml } from './sanitize.js';

const TEXT_COLORS = [
  ['Standard', null],
  ['Rot', '#e5534b'],
  ['Orange', '#e0823d'],
  ['Gelb', '#d4a72c'],
  ['Grün', '#3fb950'],
  ['Blau', '#4c9aff'],
  ['Lila', '#a371f7'],
  ['Grau', '#8b949e'],
];
const HIGHLIGHTS = [
  ['Keine', null],
  ['Gelb', 'rgba(250, 204, 21, 0.35)'],
  ['Grün', 'rgba(63, 185, 80, 0.32)'],
  ['Blau', 'rgba(76, 154, 255, 0.32)'],
  ['Rot', 'rgba(229, 83, 75, 0.32)'],
  ['Lila', 'rgba(163, 113, 247, 0.32)'],
];
// Hilfsfarben, um "Standard"/"Keine" zu erkennen und danach zu entfernen
const RESET_COLOR = 'rgb(1, 2, 3)';

const BLOCK_TAGS = new Set(['P', 'DIV', 'H1', 'H2', 'H3', 'PRE', 'BLOCKQUOTE', 'LI', 'TD', 'TH']);
const ZWSP = '​';

const esc = (s) =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export class NoteEditor {
  /**
   * @param {object} o
   * @param {HTMLElement} o.host        Container, in den das contenteditable-Element kommt
   * @param {HTMLElement} o.toolbar
   * @param {() => void} o.onChange
   * @param {(opts) => Promise<string|null>} o.prompt
   * @param {(x, y, items) => void} o.showMenu
   * @param {(anchor, html, onClick) => void} o.showPopover
   */
  constructor(o) {
    Object.assign(this, o);
    this.el = null;
    this.savedRange = null;
    this.plainPaste = false;
    document.execCommand('defaultParagraphSeparator', false, 'p');
    this.buildToolbar();
    this.bindHost();
    document.addEventListener('selectionchange', () => this.onSelectionChange());
    this.setContent('');
  }

  // ---------- Inhalt ----------

  /** Erzeugt jeweils ein neues Editor-Element – dadurch beginnt der Rückgängig-Verlauf je Notiz neu. */
  setContent(html) {
    const el = document.createElement('div');
    el.className = 'rich-editor';
    el.id = 'note-editor';
    el.contentEditable = 'true';
    el.spellcheck = true;
    el.innerHTML = html && html.trim() ? html : '<p><br></p>';
    if (this.el) this.el.replaceWith(el);
    else this.host.appendChild(el);
    this.el = el;
    this.savedRange = null;
    this.ensureTrailingParagraph();
  }

  getHtml() {
    const clone = this.el.cloneNode(true);
    clone.querySelectorAll('span').forEach((s) => {
      if (!s.getAttribute('style')) s.replaceWith(...s.childNodes);
    });
    let html = clone.innerHTML.replace(/​/g, '');
    if (html === '<p><br></p>') html = '';
    return html;
  }

  getText() {
    return this.el.innerText || '';
  }

  focus(atEnd = false) {
    this.el.focus();
    if (atEnd) {
      const r = document.createRange();
      r.selectNodeContents(this.el);
      r.collapse(false);
      const sel = getSelection();
      sel.removeAllRanges();
      sel.addRange(r);
    }
  }

  // ---------- Toolbar ----------

  buildToolbar() {
    const t = this.toolbar;
    const btn = (cmd, ic, title) =>
      `<button type="button" class="tb" data-cmd="${cmd}" title="${title}" aria-label="${title}">${icon(ic)}</button>`;
    const sep = '<span class="tb-sep"></span>';
    t.innerHTML = `
      <select class="tb-select" data-cmd="block" title="Absatzformat">
        <option value="p">Text</option>
        <option value="h1">Überschrift 1</option>
        <option value="h2">Überschrift 2</option>
        <option value="h3">Überschrift 3</option>
        <option value="pre">Codeblock</option>
      </select>
      ${sep}
      ${btn('bold', 'bold', 'Fett (Strg+B)')}
      ${btn('italic', 'italic', 'Kursiv (Strg+I)')}
      ${btn('underline', 'underline', 'Unterstrichen (Strg+U)')}
      ${btn('strikeThrough', 'strike', 'Durchgestrichen (Strg+Umschalt+X)')}
      ${btn('inlineCode', 'inlineCode', 'Inline-Code (Strg+E)')}
      ${sep}
      ${btn('foreColor', 'color', 'Textfarbe')}
      ${btn('hiliteColor', 'highlight', 'Hervorheben')}
      ${sep}
      ${btn('insertUnorderedList', 'ul', 'Aufzählung (Strg+Umschalt+8)')}
      ${btn('insertOrderedList', 'ol', 'Nummerierte Liste (Strg+Umschalt+7)')}
      ${btn('checklist', 'checklist', 'Checkliste (Strg+Umschalt+9)')}
      ${btn('outdent', 'outdent', 'Ausrücken (Umschalt+Tab)')}
      ${btn('indent', 'indent', 'Einrücken (Tab)')}
      ${sep}
      ${btn('quote', 'quote', 'Zitat')}
      ${btn('codeBlock', 'codeBlock', 'Codeblock')}
      ${btn('link', 'link', 'Link (Strg+K)')}
      ${btn('table', 'table', 'Tabelle einfügen')}
      ${btn('insertHorizontalRule', 'hr', 'Trennlinie')}
      ${sep}
      ${btn('removeFormat', 'clear', 'Formatierung entfernen')}
      <span class="tb-spacer"></span>
      ${btn('undo', 'undo', 'Rückgängig (Strg+Z)')}
      ${btn('redo', 'redo', 'Wiederholen (Strg+Y)')}
    `;
    // Fokus im Editor behalten, wenn auf Buttons geklickt wird
    t.addEventListener('mousedown', (e) => {
      if (e.target.closest('button.tb')) e.preventDefault();
    });
    t.addEventListener('click', (e) => {
      const b = e.target.closest('button.tb');
      if (b) this.command(b.dataset.cmd, b);
    });
    t.querySelector('select').addEventListener('change', (e) => {
      this.setBlock(e.target.value, true);
    });
  }

  updateToolbar() {
    if (!this.el) return;
    const q = (c) => {
      try {
        return document.queryCommandState(c);
      } catch {
        return false;
      }
    };
    const node = this.anchorElement();
    const list = node && node.closest('ul,ol');
    const isChecklist = !!(list && list.matches('ul[data-type="checklist"]'));
    const state = {
      bold: q('bold'),
      italic: q('italic'),
      underline: q('underline'),
      strikeThrough: q('strikeThrough'),
      inlineCode: !!(node && node.closest('code') && !node.closest('pre')),
      insertUnorderedList: !!(list && list.tagName === 'UL' && !isChecklist),
      insertOrderedList: !!(list && list.tagName === 'OL'),
      checklist: isChecklist,
      quote: !!(node && node.closest('blockquote')),
      codeBlock: !!(node && node.closest('pre')),
      link: !!(node && node.closest('a')),
    };
    this.toolbar.querySelectorAll('button.tb').forEach((b) => {
      b.classList.toggle('active', !!state[b.dataset.cmd]);
    });
    const block = node && node.closest('h1,h2,h3,pre');
    this.toolbar.querySelector('select').value = block ? block.tagName.toLowerCase() : 'p';
  }

  // ---------- Auswahl ----------

  inEditor(node) {
    return !!(node && this.el && (node === this.el || this.el.contains(node)));
  }

  anchorElement() {
    const sel = getSelection();
    if (!sel.rangeCount || !this.inEditor(sel.anchorNode)) return null;
    const n = sel.anchorNode;
    return n.nodeType === Node.ELEMENT_NODE ? n : n.parentElement;
  }

  onSelectionChange() {
    const sel = getSelection();
    if (sel.rangeCount && this.inEditor(sel.anchorNode)) {
      this.savedRange = sel.getRangeAt(0).cloneRange();
      this.updateToolbar();
    }
  }

  restoreSelection() {
    this.el.focus();
    const sel = getSelection();
    if (this.savedRange && this.inEditor(this.savedRange.startContainer)) {
      sel.removeAllRanges();
      sel.addRange(this.savedRange);
    } else if (!sel.rangeCount || !this.inEditor(sel.anchorNode)) {
      this.focus(true);
    }
  }

  blockOf(node) {
    while (node && node !== this.el) {
      if (node.nodeType === Node.ELEMENT_NODE && BLOCK_TAGS.has(node.tagName)) return node;
      node = node.parentNode;
    }
    return null;
  }

  /** Chromium erzeugt gelegentlich Blöcke innerhalb von <p> (ungültiges HTML) – auflösen. */
  fixNesting() {
    const BLOCK = /^(UL|OL|PRE|BLOCKQUOTE|H1|H2|H3|TABLE|P|HR|DIV)$/;
    this.el.querySelectorAll('p').forEach((p) => {
      if (!Array.from(p.children).some((c) => BLOCK.test(c.tagName))) return;
      const parts = [];
      let inline = null;
      for (const c of Array.from(p.childNodes)) {
        if (c.nodeType === Node.ELEMENT_NODE && BLOCK.test(c.tagName)) {
          inline = null;
          parts.push(c);
        } else {
          if (!inline && (c.nodeName === 'BR' || (c.nodeType === Node.TEXT_NODE && !c.nodeValue.trim()))) continue;
          if (!inline) parts.push((inline = document.createElement('p')));
          inline.appendChild(c);
        }
      }
      p.replaceWith(...parts);
    });
  }

  changed() {
    this.fixNesting();
    this.ensureTrailingParagraph();
    this.onChange();
    this.updateToolbar();
  }

  /** Damit man unter einem Codeblock/Tabelle/Linie am Ende weiterschreiben kann. */
  ensureTrailingParagraph() {
    const last = this.el.lastElementChild;
    if (!last || /^(PRE|TABLE|HR|BLOCKQUOTE)$/.test(last.tagName)) {
      const p = document.createElement('p');
      p.innerHTML = '<br>';
      this.el.appendChild(p);
    }
  }

  exec(cmd, value = null) {
    document.execCommand(cmd, false, value);
  }

  // ---------- Befehle ----------

  async command(cmd, button) {
    this.restoreSelection();
    switch (cmd) {
      case 'bold':
      case 'italic':
      case 'underline':
      case 'strikeThrough':
      case 'insertUnorderedList':
      case 'insertOrderedList':
      case 'indent':
      case 'outdent':
      case 'undo':
      case 'redo':
        if (cmd === 'insertUnorderedList' || cmd === 'insertOrderedList') this.leaveChecklist(cmd);
        else this.exec(cmd);
        break;
      case 'insertHorizontalRule':
        this.exec('insertHorizontalRule');
        break;
      case 'removeFormat':
        this.exec('removeFormat');
        this.exec('unlink');
        break;
      case 'inlineCode':
        this.toggleInlineCode();
        break;
      case 'checklist':
        this.toggleChecklist();
        break;
      case 'quote':
        this.toggleBlockquote();
        break;
      case 'codeBlock':
        this.setBlock('pre', true);
        return;
      case 'link':
        await this.editLink();
        return;
      case 'table':
        this.insertTable();
        break;
      case 'foreColor':
      case 'hiliteColor':
        this.colorPicker(cmd, button);
        return;
    }
    this.changed();
  }

  setBlock(tag, toggle) {
    this.restoreSelection();
    const node = this.anchorElement();
    const current = node && node.closest('h1,h2,h3,pre');
    if (toggle && current && current.tagName.toLowerCase() === tag && tag !== 'p') tag = 'p';
    this.exec('formatBlock', tag);
    if (tag === 'pre') this.ensureTrailingParagraph();
    this.changed();
  }

  leaveChecklist(cmd) {
    const node = this.anchorElement();
    const cl = node && node.closest('ul[data-type="checklist"]');
    if (cl && cmd === 'insertUnorderedList') {
      // Checkliste -> normale Aufzählung
      cl.removeAttribute('data-type');
      cl.querySelectorAll(':scope > li').forEach((li) => li.removeAttribute('data-checked'));
      return;
    }
    const inList = node && node.closest('ul,ol');
    this.makeList(cmd === 'insertOrderedList' ? 'ol' : 'ul', !!inList);
  }

  /**
   * Erzeugt eine Liste. Chromium verschmilzt neue Listen mit direkt angrenzenden –
   * dadurch würde z. B. eine Checkliste direkt nach einer Aufzählung mit ihr zusammenfallen.
   * Deshalb werden die betroffenen Einträge bei Bedarf wieder in eine eigene Liste getrennt.
   */
  makeList(kind, wasInList = false) {
    this.exec(kind === 'ol' ? 'insertOrderedList' : 'insertUnorderedList');
    const node = this.anchorElement();
    const list = node && node.closest('ul,ol');
    if (!list) return;
    if (list.tagName === 'OL') {
      list.querySelectorAll(':scope > li').forEach((li) => li.removeAttribute('data-checked'));
      return;
    }
    const isChecklist = list.matches('[data-type="checklist"]');
    if (kind === 'checklist' && !isChecklist) this.splitSelectedItems(list, true);
    else if (kind === 'ul' && isChecklist && !wasInList) this.splitSelectedItems(list, false);
  }

  splitSelectedItems(list, checklist) {
    const sel = getSelection();
    const items = Array.from(list.children).filter((li) => li.tagName === 'LI' && sel.containsNode(li, true));
    const mark = (li) => {
      if (checklist) {
        if (!li.hasAttribute('data-checked')) li.setAttribute('data-checked', 'false');
      } else li.removeAttribute('data-checked');
    };
    const setType = (l) => (checklist ? l.setAttribute('data-type', 'checklist') : l.removeAttribute('data-type'));
    if (!items.length || items.length === list.children.length) {
      setType(list);
      Array.from(list.children).forEach(mark);
      return;
    }
    const r = sel.rangeCount ? sel.getRangeAt(0) : null;
    const saved = r && [r.startContainer, r.startOffset, r.endContainer, r.endOffset];
    const after = [];
    for (let n = items[items.length - 1].nextElementSibling; n; n = n.nextElementSibling) after.push(n);
    const mid = list.cloneNode(false);
    setType(mid);
    items.forEach((li) => {
      mark(li);
      mid.appendChild(li);
    });
    list.after(mid);
    if (after.length) {
      const tail = list.cloneNode(false);
      after.forEach((li) => tail.appendChild(li));
      mid.after(tail);
    }
    if (!list.children.length) list.remove();
    if (saved) {
      try {
        const nr = document.createRange();
        nr.setStart(saved[0], saved[1]);
        nr.setEnd(saved[2], saved[3]);
        sel.removeAllRanges();
        sel.addRange(nr);
      } catch {
        /* Auswahl konnte nicht wiederhergestellt werden */
      }
    }
  }

  toggleChecklist() {
    const node = this.anchorElement();
    const list = node && node.closest('ul,ol');
    if (list && list.matches('ul[data-type="checklist"]')) {
      this.exec('insertUnorderedList'); // Liste aufheben
      return;
    }
    if (list && list.tagName === 'UL') {
      list.setAttribute('data-type', 'checklist');
      list.querySelectorAll(':scope > li').forEach((li) => li.hasAttribute('data-checked') || li.setAttribute('data-checked', 'false'));
      return;
    }
    this.makeList('checklist');
  }

  toggleBlockquote() {
    const node = this.anchorElement();
    if (node && node.closest('blockquote')) {
      this.exec('formatBlock', 'p');
      if (node.closest && node.isConnected && node.closest('blockquote')) this.exec('outdent');
    } else {
      this.exec('formatBlock', 'blockquote');
    }
  }

  toggleInlineCode() {
    const sel = getSelection();
    const node = this.anchorElement();
    const code = node && node.closest('code');
    if (code && !code.closest('pre')) {
      const r = document.createRange();
      r.selectNode(code);
      sel.removeAllRanges();
      sel.addRange(r);
      this.exec('insertText', code.textContent.replace(/​/g, ''));
      return;
    }
    const text = sel.toString();
    if (text) {
      this.exec('insertHTML', `<code>${esc(text)}</code>${ZWSP}`);
    } else {
      this.exec('insertHTML', `<code>code</code>${ZWSP}`);
      // "code" markieren, damit man direkt drüberschreiben kann
      const n = this.anchorElement();
      const prev = n && (n.closest('code') || this.findPrevCode());
      if (prev) {
        const r = document.createRange();
        r.selectNodeContents(prev);
        sel.removeAllRanges();
        sel.addRange(r);
      }
    }
  }

  findPrevCode() {
    const sel = getSelection();
    if (!sel.rangeCount) return null;
    const { startContainer, startOffset } = sel.getRangeAt(0);
    let n = startContainer.nodeType === Node.TEXT_NODE ? startContainer.previousSibling : startContainer.childNodes[startOffset - 1];
    while (n && n.nodeType === Node.TEXT_NODE && !n.nodeValue.replace(/​/g, '')) n = n.previousSibling;
    return n && n.nodeName === 'CODE' ? n : null;
  }

  async editLink() {
    const range = this.savedRange && this.savedRange.cloneRange();
    const node = this.anchorElement();
    const existing = node && node.closest('a');
    const selectedText = getSelection().toString();
    const url = await this.prompt({
      title: existing ? 'Link bearbeiten' : 'Link einfügen',
      text: 'Adresse (leer lassen, um den Link zu entfernen):',
      value: existing ? existing.getAttribute('href') : /^https?:\/\//.test(selectedText) ? selectedText : 'https://',
      okLabel: 'Übernehmen',
    });
    if (url === null) return;
    this.el.focus();
    const sel = getSelection();
    if (existing) {
      const r = document.createRange();
      r.selectNodeContents(existing);
      sel.removeAllRanges();
      sel.addRange(r);
    } else if (range) {
      sel.removeAllRanges();
      sel.addRange(range);
    }
    let href = url.trim();
    if (!href || href === 'https://') {
      this.exec('unlink');
    } else {
      if (!/^(https?:|mailto:)/i.test(href)) href = (href.includes('@') && !href.includes('/') ? 'mailto:' : 'https://') + href;
      if (sel.toString()) this.exec('createLink', href);
      else this.exec('insertHTML', `<a href="${esc(href)}">${esc(href)}</a>${ZWSP}`);
    }
    this.changed();
  }

  insertTable(rows = 3, cols = 3) {
    const head = `<tr>${'<th><br></th>'.repeat(cols)}</tr>`;
    const body = `<tr>${'<td><br></td>'.repeat(cols)}</tr>`.repeat(rows - 1);
    this.exec('insertHTML', `<table><thead>${head}</thead><tbody>${body}</tbody></table><p><br></p>`);
  }

  colorPicker(cmd, button) {
    const list = cmd === 'foreColor' ? TEXT_COLORS : HIGHLIGHTS;
    const html = list
      .map(
        ([name, c]) =>
          `<button type="button" class="swatch ${c ? '' : 'none'}" data-color="${c || ''}" title="${name}" style="${
            c ? (cmd === 'foreColor' ? `color:${c}` : `background:${c}`) : ''
          }">${cmd === 'foreColor' ? 'A' : c ? '' : '⨯'}</button>`
      )
      .join('');
    this.showPopover(button, `<div class="swatches">${html}</div>`, (target) => {
      const sw = target.closest('.swatch');
      if (!sw) return false;
      this.restoreSelection();
      const color = sw.dataset.color;
      this.exec('styleWithCSS', true);
      this.exec(cmd, color || RESET_COLOR);
      this.exec('styleWithCSS', false);
      if (!color) this.cleanupResetColor(cmd === 'foreColor' ? 'color' : 'backgroundColor');
      this.changed();
      return true;
    });
  }

  cleanupResetColor(prop) {
    this.el.querySelectorAll('[style]').forEach((n) => {
      if (n.style[prop] === RESET_COLOR) {
        n.style[prop] = '';
        if (!n.getAttribute('style').trim()) {
          n.removeAttribute('style');
          if (n.tagName === 'SPAN' || n.tagName === 'FONT') n.replaceWith(...n.childNodes);
        }
      }
    });
    this.el.querySelectorAll('font[color]').forEach((f) => {
      if (/^#010203$/i.test(f.getAttribute('color'))) f.replaceWith(...f.childNodes);
    });
  }

  // ---------- Tabellen ----------

  tableMenu(cell) {
    const row = cell.parentElement;
    const table = cell.closest('table');
    const idx = Array.from(row.children).indexOf(cell);
    const rows = () => Array.from(table.querySelectorAll('tr'));
    const newCell = (tag) => {
      const c = document.createElement(tag);
      c.innerHTML = '<br>';
      return c;
    };
    const done = () => this.changed();
    return [
      {
        label: 'Zeile darüber einfügen',
        action: () => {
          if (row.parentElement.tagName === 'THEAD') return;
          const r = document.createElement('tr');
          for (let i = 0; i < row.children.length; i++) r.appendChild(newCell('td'));
          row.before(r);
          done();
        },
      },
      {
        label: 'Zeile darunter einfügen',
        action: () => {
          const r = document.createElement('tr');
          for (let i = 0; i < row.children.length; i++) r.appendChild(newCell('td'));
          if (row.parentElement.tagName === 'THEAD') {
            let tbody = table.querySelector('tbody');
            if (!tbody) table.appendChild((tbody = document.createElement('tbody')));
            tbody.prepend(r);
          } else row.after(r);
          done();
        },
      },
      {
        label: 'Spalte links einfügen',
        action: () => {
          rows().forEach((r) => r.children[idx] && r.children[idx].before(newCell(r.parentElement.tagName === 'THEAD' ? 'th' : 'td')));
          done();
        },
      },
      {
        label: 'Spalte rechts einfügen',
        action: () => {
          rows().forEach((r) => r.children[idx] && r.children[idx].after(newCell(r.parentElement.tagName === 'THEAD' ? 'th' : 'td')));
          done();
        },
      },
      { separator: true },
      {
        label: 'Zeile löschen',
        action: () => {
          if (rows().length <= 1) table.remove();
          else row.remove();
          done();
        },
      },
      {
        label: 'Spalte löschen',
        action: () => {
          if (row.children.length <= 1) table.remove();
          else rows().forEach((r) => r.children[idx] && r.children[idx].remove());
          done();
        },
      },
      {
        label: 'Tabelle löschen',
        danger: true,
        action: () => {
          table.remove();
          done();
        },
      },
    ];
  }

  moveToCell(cell) {
    const r = document.createRange();
    r.selectNodeContents(cell);
    r.collapse(false);
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
  }

  // ---------- Ereignisse ----------

  bindHost() {
    const h = this.host;
    h.addEventListener('input', (e) => this.onInput(e));
    h.addEventListener('keydown', (e) => this.onKeyDown(e));
    h.addEventListener('paste', (e) => this.onPaste(e));
    h.addEventListener('drop', (e) => {
      const types = Array.from(e.dataTransfer.types);
      if (types.includes('application/x-notesnippets') || types.includes('Files')) e.preventDefault();
    });
    h.addEventListener('mousedown', (e) => {
      // Klick auf das Kästchen einer Checkliste
      const li = e.target.closest && e.target.closest('ul[data-type="checklist"] > li');
      if (li && e.target === li && e.clientX - li.getBoundingClientRect().left < 24) {
        e.preventDefault();
        li.setAttribute('data-checked', li.getAttribute('data-checked') === 'true' ? 'false' : 'true');
        this.changed();
      }
    });
    h.addEventListener('click', (e) => {
      const a = e.target.closest && e.target.closest('a[href]');
      if (a && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        window.api.openExternal(a.getAttribute('href'));
      }
    });
    h.addEventListener('mouseover', (e) => {
      const a = e.target.closest && e.target.closest('a[href]');
      if (a && !a.title) a.title = `${a.getAttribute('href')}\nStrg+Klick zum Öffnen`;
    });
    h.addEventListener('mouseout', (e) => {
      const a = e.target.closest && e.target.closest('a[title]');
      if (a) a.removeAttribute('title');
    });
    h.addEventListener('contextmenu', (e) => {
      const cell = e.target.closest && e.target.closest('td,th');
      if (cell && this.inEditor(cell)) {
        e.preventDefault();
        this.showMenu(e.clientX, e.clientY, this.tableMenu(cell));
      }
    });
  }

  onInput(e) {
    if (!this.el.firstChild || this.el.innerHTML === '<br>') {
      this.el.innerHTML = '<p><br></p>';
      this.focus(true);
    }
    if (e.inputType === 'insertParagraph') this.fixNewChecklistItem();
    if (e.inputType === 'insertText' && (e.data === ' ' || e.data === '`')) {
      // Verzögert, da execCommand nicht innerhalb eines anderen execCommand laufen darf
      const ch = e.data;
      queueMicrotask(() => {
        this.autoFormat(ch);
        this.changed();
      });
    }
    this.changed();
  }

  fixNewChecklistItem() {
    const node = this.anchorElement();
    const li = node && node.closest('ul[data-type="checklist"] > li');
    if (li && !li.textContent.trim()) li.setAttribute('data-checked', 'false');
  }

  /** Markdown-ähnliche Kürzel am Zeilenanfang. */
  autoFormat(ch) {
    const sel = getSelection();
    if (!sel.rangeCount || !sel.isCollapsed) return;
    const node = sel.anchorNode;
    const block = this.blockOf(node);
    if (!block || block.closest('pre,td,th')) return;
    const r = document.createRange();
    r.setStart(block, 0);
    r.setEnd(sel.anchorNode, sel.anchorOffset);
    const before = r.toString().replace(/ /g, ' ');

    const clear = () => {
      sel.removeAllRanges();
      sel.addRange(r);
      this.exec('delete');
    };

    if (ch === '`') {
      if (before === '```' && block.tagName !== 'LI') {
        clear();
        this.exec('formatBlock', 'pre');
        this.ensureTrailingParagraph();
      }
      return;
    }

    if (block.tagName === 'LI') {
      if (/^\[( |x)?\] $/i.test(before) && block.parentElement.tagName === 'UL') {
        const checked = /x/i.test(before);
        clear();
        const ul = block.parentElement;
        ul.setAttribute('data-type', 'checklist');
        ul.querySelectorAll(':scope > li').forEach((li) => li.hasAttribute('data-checked') || li.setAttribute('data-checked', 'false'));
        block.setAttribute('data-checked', checked ? 'true' : 'false');
      }
      return;
    }

    const rules = [
      [/^# $/, () => this.exec('formatBlock', 'h1')],
      [/^## $/, () => this.exec('formatBlock', 'h2')],
      [/^### $/, () => this.exec('formatBlock', 'h3')],
      [/^[-*] $/, () => this.makeList('ul')],
      [/^1[.)] $/, () => this.makeList('ol')],
      [/^\[( |x)?\] $/i, () => this.toggleChecklist()],
      [/^> $/, () => this.exec('formatBlock', 'blockquote')],
      [/^(---|\*\*\*) $/, () => this.exec('insertHorizontalRule')],
    ];
    for (const [re, fn] of rules) {
      if (re.test(before)) {
        const checked = /^\[x\] $/i.test(before);
        clear();
        fn();
        if (checked) {
          const li = this.anchorElement() && this.anchorElement().closest('li');
          if (li) li.setAttribute('data-checked', 'true');
        }
        return;
      }
    }
  }

  onKeyDown(e) {
    const ctrl = e.ctrlKey && !e.altKey;
    const key = e.key.toLowerCase();
    const node = this.anchorElement();

    if (ctrl && !e.shiftKey && key === 'k') {
      e.preventDefault();
      return this.command('link');
    }
    if (ctrl && !e.shiftKey && key === 'e') {
      e.preventDefault();
      return this.command('inlineCode');
    }
    if (ctrl && e.shiftKey) {
      const map = {
        Digit1: () => this.setBlock('h1', true),
        Digit2: () => this.setBlock('h2', true),
        Digit3: () => this.setBlock('h3', true),
        Digit0: () => this.setBlock('p', false),
        Digit7: () => this.command('insertOrderedList'),
        Digit8: () => this.command('insertUnorderedList'),
        Digit9: () => this.command('checklist'),
        KeyX: () => this.command('strikeThrough'),
      };
      if (map[e.code]) {
        e.preventDefault();
        map[e.code]();
        return;
      }
      if (e.code === 'KeyV') this.plainPaste = true;
    }

    if (!node) return;
    const pre = node.closest('pre');
    const li = node.closest('li');
    const cell = node.closest('td,th');

    if (e.key === 'Tab' && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      if (cell) {
        const cells = Array.from(cell.closest('table').querySelectorAll('th,td'));
        let i = cells.indexOf(cell) + (e.shiftKey ? -1 : 1);
        if (i >= cells.length) {
          const row = cell.parentElement;
          const r = document.createElement('tr');
          for (let k = 0; k < row.children.length; k++) {
            const c = document.createElement('td');
            c.innerHTML = '<br>';
            r.appendChild(c);
          }
          const tbody = cell.closest('table').querySelector('tbody') || row.parentElement;
          tbody.appendChild(r);
          this.moveToCell(r.firstChild);
          this.changed();
        } else if (i >= 0) this.moveToCell(cells[i]);
        return;
      }
      if (li) {
        this.exec(e.shiftKey ? 'outdent' : 'indent');
        this.changed();
        return;
      }
      if (pre) {
        if (!e.shiftKey) this.exec('insertText', '    ');
        return;
      }
      if (!e.shiftKey) this.exec('insertText', '    ');
      return;
    }

    if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey) {
      if (pre) {
        e.preventDefault();
        const range = getSelection().getRangeAt(0);
        // Text vor/nach dem Cursor (Chromium nutzt im Codeblock <br> für Zeilenumbrüche)
        const textOf = (r) => {
          const d = document.createElement('div');
          d.appendChild(r.cloneContents());
          d.querySelectorAll('br').forEach((b) => b.replaceWith('\n'));
          return d.textContent;
        };
        const rb = document.createRange();
        rb.selectNodeContents(pre);
        rb.setEnd(range.startContainer, range.startOffset);
        const ra = document.createRange();
        ra.selectNodeContents(pre);
        ra.setStart(range.endContainer, range.endOffset);
        const before = textOf(rb);
        const after = textOf(ra);
        const line = before.split('\n').pop();
        // Enter in einer leeren letzten Zeile verlässt den Codeblock
        if (before.includes('\n') && !line.trim() && !after.replace(/\n$/, '')) {
          for (;;) {
            const last = pre.lastChild;
            if (!last) break;
            if (last.nodeName === 'BR' || (last.nodeType === Node.TEXT_NODE && !/\S/.test(last.nodeValue))) {
              last.remove();
              continue;
            }
            if (last.nodeType === Node.TEXT_NODE && /\n[ \t]*$/.test(last.nodeValue)) {
              last.nodeValue = last.nodeValue.replace(/\n[ \t]*$/, '');
              continue;
            }
            break;
          }
          const p = document.createElement('p');
          p.innerHTML = '<br>';
          pre.after(p);
          this.moveToCell(p);
          this.changed();
          return;
        }
        // Einrückung der aktuellen Zeile übernehmen
        const indent = (line.match(/^[ \t]*/) || [''])[0];
        this.exec('insertText', '\n' + indent);
        return;
      }
      const quote = node.closest('blockquote');
      const block = this.blockOf(node);
      if (quote && block && !block.textContent.trim() && !li) {
        e.preventDefault();
        this.exec('formatBlock', 'p');
        if (this.anchorElement() && this.anchorElement().closest('blockquote')) this.exec('outdent');
        this.changed();
        return;
      }
    }
  }

  onPaste(e) {
    const cd = e.clipboardData;
    if (!cd) return;
    const html = cd.getData('text/html');
    const text = cd.getData('text/plain');
    const plain = this.plainPaste;
    this.plainPaste = false;
    e.preventDefault();
    const node = this.anchorElement();
    if (!html && !text) {
      if (cd.files && cd.files.length) this.onToast && this.onToast('Bilder und Dateien können nicht eingefügt werden.');
      return;
    }
    if (plain || !html || (node && node.closest('pre'))) {
      this.exec('insertText', text);
    } else {
      const clean = sanitizeHtml(html);
      if (clean.trim()) this.exec('insertHTML', clean);
      else this.exec('insertText', text);
    }
    this.changed();
  }
}
