// Bereinigt eingefügtes HTML (z. B. aus Browser, Outlook, Word), damit nur
// die Formatierungen übrig bleiben, die der Editor selbst kennt.

const KEEP = new Set([
  'P', 'BR', 'B', 'STRONG', 'I', 'EM', 'U', 'S', 'STRIKE', 'DEL', 'CODE', 'PRE',
  'H1', 'H2', 'H3', 'UL', 'OL', 'LI', 'BLOCKQUOTE', 'A', 'HR', 'SUB', 'SUP',
  'TABLE', 'THEAD', 'TBODY', 'TR', 'TD', 'TH', 'MARK',
]);
const RENAME = { H4: 'H3', H5: 'H3', H6: 'H3', DIV: 'P', SECTION: 'P', ARTICLE: 'P', TT: 'CODE', KBD: 'CODE', INS: 'U' };
const DROP_WITH_CONTENT = new Set(['SCRIPT', 'STYLE', 'META', 'LINK', 'TITLE', 'HEAD', 'IFRAME', 'OBJECT', 'EMBED', 'SVG', 'IMG', 'VIDEO', 'AUDIO', 'CANVAS', 'INPUT', 'BUTTON', 'SELECT', 'TEXTAREA', 'NOSCRIPT', 'TEMPLATE']);
const BLOCKS = new Set(['P', 'H1', 'H2', 'H3', 'UL', 'OL', 'PRE', 'BLOCKQUOTE', 'TABLE', 'HR']);

function cleanNode(node, doc) {
  const frag = doc.createDocumentFragment();
  for (const child of Array.from(node.childNodes)) {
    if (child.nodeType === Node.TEXT_NODE) {
      frag.appendChild(doc.createTextNode(child.nodeValue));
      continue;
    }
    if (child.nodeType !== Node.ELEMENT_NODE) continue;
    let tag = child.tagName.toUpperCase();
    if (DROP_WITH_CONTENT.has(tag)) continue;

    // Fett/Kursiv aus Inline-Styles (Google Docs, Word) übernehmen
    const style = child.getAttribute('style') || '';
    if (tag === 'SPAN' || tag === 'FONT') {
      const inner = cleanNode(child, doc);
      let wrapped = inner;
      if (/font-weight\s*:\s*(bold|[6-9]00)/i.test(style)) wrapped = wrap(doc, 'B', wrapped);
      if (/font-style\s*:\s*italic/i.test(style)) wrapped = wrap(doc, 'I', wrapped);
      if (/text-decoration[^;]*underline/i.test(style)) wrapped = wrap(doc, 'U', wrapped);
      if (/text-decoration[^;]*line-through/i.test(style)) wrapped = wrap(doc, 'S', wrapped);
      frag.appendChild(wrapped);
      continue;
    }

    tag = RENAME[tag] || tag;
    if (!KEEP.has(tag)) {
      frag.appendChild(cleanNode(child, doc));
      continue;
    }
    const el = doc.createElement(tag);
    if (tag === 'A') {
      const href = child.getAttribute('href') || '';
      if (/^(https?:|mailto:)/i.test(href)) el.setAttribute('href', href);
    }
    if (tag === 'UL' && child.getAttribute('data-type') === 'checklist') el.setAttribute('data-type', 'checklist');
    if (tag === 'LI' && child.hasAttribute('data-checked')) {
      el.setAttribute('data-checked', child.getAttribute('data-checked') === 'true' ? 'true' : 'false');
    }
    if ((tag === 'TD' || tag === 'TH')) {
      for (const a of ['colspan', 'rowspan']) {
        const v = child.getAttribute(a);
        if (v && /^\d+$/.test(v)) el.setAttribute(a, v);
      }
    }
    el.appendChild(cleanNode(child, doc));
    frag.appendChild(el);
  }
  return frag;
}

function wrap(doc, tag, content) {
  const el = doc.createElement(tag);
  el.appendChild(content);
  return el;
}

export function sanitizeHtml(html) {
  // Word/Outlook liefern Fragmente zwischen StartFragment/EndFragment
  const m = html.match(/<!--StartFragment-->([\s\S]*?)<!--EndFragment-->/);
  if (m) html = m[1];
  const parsed = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');
  const out = document.implementation.createHTMLDocument('');
  const frag = cleanNode(parsed.body, out);
  const container = out.createElement('div');
  container.appendChild(frag);
  // Leere Inline-Elemente entfernen
  container.querySelectorAll('b,strong,i,em,u,s,code,a,span').forEach((el) => {
    if (!el.textContent && !el.querySelector('br')) el.remove();
  });
  return container.innerHTML;
}

/** Entfernt überflüssige Reste vor dem Speichern. */
export function normalizeEditorHtml(root) {
  root.querySelectorAll('span:not([style])').forEach((s) => s.replaceWith(...s.childNodes));
  root.querySelectorAll('font').forEach((f) => f.replaceWith(...f.childNodes));
  return root.innerHTML;
}

export { BLOCKS };
