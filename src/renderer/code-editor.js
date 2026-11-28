// Einfacher Code-Editor: Textarea über einer hervorgehobenen <pre>-Ebene, mit Zeilennummern.
/* global hljs */

export const LANGUAGES = [
  ['auto', 'Automatisch erkennen'],
  ['plaintext', 'Nur Text'],
  ['bash', 'Bash / Shell'],
  ['dos', 'Batch (cmd)'],
  ['c', 'C'],
  ['cpp', 'C++'],
  ['csharp', 'C#'],
  ['css', 'CSS'],
  ['dockerfile', 'Dockerfile'],
  ['go', 'Go'],
  ['xml', 'HTML / XML'],
  ['ini', 'INI / TOML'],
  ['java', 'Java'],
  ['javascript', 'JavaScript'],
  ['json', 'JSON'],
  ['kotlin', 'Kotlin'],
  ['markdown', 'Markdown'],
  ['php', 'PHP'],
  ['powershell', 'PowerShell'],
  ['python', 'Python'],
  ['ruby', 'Ruby'],
  ['rust', 'Rust'],
  ['scss', 'SCSS'],
  ['sql', 'SQL'],
  ['swift', 'Swift'],
  ['typescript', 'TypeScript'],
  ['vbnet', 'VB.NET'],
  ['diff', 'Diff'],
  ['yaml', 'YAML'],
];

export function languageLabel(id) {
  const l = LANGUAGES.find(([k]) => k === id);
  return l ? l[1] : id;
}

const INDENT = '    ';

export class CodeEditor {
  constructor(host, { onChange }) {
    this.onChange = onChange;
    this.language = 'auto';
    this.detected = null;
    host.innerHTML = `
      <div class="ce-gutter" aria-hidden="true"></div>
      <div class="ce-body">
        <pre class="ce-highlight" aria-hidden="true"><code class="hljs"></code></pre>
        <textarea class="ce-input" spellcheck="false" autocapitalize="off" autocomplete="off" wrap="off"
          placeholder="Code hier einfügen…"></textarea>
      </div>`;
    this.gutter = host.querySelector('.ce-gutter');
    this.pre = host.querySelector('.ce-highlight');
    this.code = host.querySelector('code');
    this.ta = host.querySelector('textarea');
    this.raf = 0;

    this.ta.addEventListener('input', () => {
      this.schedule();
      this.onChange();
    });
    this.ta.addEventListener('scroll', () => this.syncScroll());
    this.ta.addEventListener('keydown', (e) => this.onKeyDown(e));
  }

  get value() {
    return this.ta.value;
  }

  set value(v) {
    this.ta.value = v || '';
    this.ta.scrollTop = 0;
    this.ta.scrollLeft = 0;
    this.render();
  }

  setLanguage(lang) {
    this.language = lang || 'auto';
    this.render();
  }

  focus() {
    this.ta.focus();
  }

  schedule() {
    cancelAnimationFrame(this.raf);
    this.raf = requestAnimationFrame(() => this.render());
  }

  render() {
    const text = this.ta.value;
    let html;
    try {
      if (typeof hljs === 'undefined' || this.language === 'plaintext') throw new Error('plain');
      if (this.language === 'auto') {
        const r = hljs.highlightAuto(text);
        this.detected = text.trim() ? r.language : null;
        html = r.value;
      } else if (hljs.getLanguage(this.language)) {
        html = hljs.highlight(text, { language: this.language, ignoreIllegals: true }).value;
      } else throw new Error('unknown');
    } catch {
      html = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }
    // Abschließender Zeilenumbruch, damit die letzte Zeile gleich hoch ist
    this.code.innerHTML = html + '\n';
    const lines = text.split('\n').length;
    if (this.gutter.childElementCount !== lines) {
      let g = '';
      for (let i = 1; i <= lines; i++) g += `<div>${i}</div>`;
      this.gutter.innerHTML = g;
    }
    this.syncScroll();
  }

  syncScroll() {
    this.pre.scrollTop = this.ta.scrollTop;
    this.pre.scrollLeft = this.ta.scrollLeft;
    this.gutter.scrollTop = this.ta.scrollTop;
  }

  insert(text) {
    // execCommand erhält den Rückgängig-Verlauf der Textarea
    document.execCommand('insertText', false, text);
  }

  onKeyDown(e) {
    const ta = this.ta;
    const { selectionStart: s, selectionEnd: end, value } = ta;
    if (e.key === 'Tab' && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      const lineStart = value.lastIndexOf('\n', s - 1) + 1;
      const multiLine = value.slice(s, end).includes('\n');
      if (!e.shiftKey && !multiLine) {
        this.insert(INDENT);
        return;
      }
      // Mehrere Zeilen ein-/ausrücken
      const blockEnd = end > s && value[end - 1] === '\n' ? end - 1 : end;
      const lineEnd = value.indexOf('\n', blockEnd);
      const to = lineEnd === -1 ? value.length : lineEnd;
      const block = value.slice(lineStart, to);
      const lines = block.split('\n');
      const changed = e.shiftKey
        ? lines.map((l) => l.replace(/^( {1,4}|\t)/, ''))
        : lines.map((l) => (l.length ? INDENT + l : l));
      const replacement = changed.join('\n');
      if (replacement === block) return;
      ta.setSelectionRange(lineStart, to);
      this.insert(replacement);
      const firstDelta = changed[0].length - lines[0].length;
      ta.setSelectionRange(
        multiLine ? lineStart : Math.max(lineStart, s + firstDelta),
        multiLine ? lineStart + replacement.length : Math.max(lineStart, end + firstDelta)
      );
      return;
    }
    if (e.key === 'Enter' && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      const lineStart = value.lastIndexOf('\n', s - 1) + 1;
      const line = value.slice(lineStart, s);
      let indent = (line.match(/^[ \t]*/) || [''])[0];
      if (/[{[(:]\s*$/.test(line)) indent += INDENT;
      this.insert('\n' + indent);
      return;
    }
  }
}
