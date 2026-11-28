'use strict';
/** Beispielinhalte für einen neuen, leeren Datenordner. */

const NOTE = `<h1>Willkommen bei noteSnippets</h1>
<p>Hier kannst du <b>Notizen</b> für die Arbeit schreiben und im Bereich <b>Snippets</b> Code-Schnipsel sammeln.</p>
<h2>Formatierung</h2>
<ul>
<li><b>Fett</b> (Strg+B), <i>kursiv</i> (Strg+I), <u>unterstrichen</u> (Strg+U), <s>durchgestrichen</s></li>
<li>Überschriften, Listen, Zitate, <code>Inline-Code</code> und Codeblöcke über die Werkzeugleiste</li>
<li>Links einfügen mit Strg+K, öffnen mit Strg+Klick</li>
</ul>
<h2>Schnellformatierung beim Tippen</h2>
<ul>
<li><code>#</code>, <code>##</code>, <code>###</code> + Leerzeichen am Zeilenanfang: Überschrift</li>
<li><code>-</code> oder <code>*</code> + Leerzeichen: Aufzählung, <code>1.</code> + Leerzeichen: nummerierte Liste</li>
<li><code>[]</code> + Leerzeichen: Checkliste, <code>&gt;</code> + Leerzeichen: Zitat, <code>\`\`\`</code>: Codeblock</li>
</ul>
<h2>Checkliste</h2>
<ul data-type="checklist">
<li data-checked="true">noteSnippets installieren</li>
<li data-checked="false">Ersten Ordner anlegen (Rechtsklick in der Seitenleiste)</li>
<li data-checked="false">Notizen per Drag &amp; Drop in Ordner ziehen</li>
</ul>
<h2>Synchronisation</h2>
<p>Alle Notizen liegen als einzelne Dateien im Datenordner (standardmäßig in deinem OneDrive). Auf jedem Rechner, auf dem noteSnippets mit demselben Ordner läuft, siehst du denselben Stand. Den Ordner kannst du unten links unter <b>Einstellungen</b> ändern.</p>
<blockquote>Tipp: Diese Notiz kannst du einfach löschen.</blockquote>
<p><br></p>`;

const SNIPPET = {
  title: 'Beispiel: Dateien rekursiv suchen',
  language: 'powershell',
  tags: ['beispiel', 'dateien'],
  description: 'Sucht alle Logdateien unterhalb eines Ordners, die in den letzten 7 Tagen geändert wurden.',
  code: `Get-ChildItem -Path C:\\Logs -Filter *.log -Recurse |
    Where-Object { $_.LastWriteTime -gt (Get-Date).AddDays(-7) } |
    Sort-Object LastWriteTime -Descending |
    Select-Object FullName, Length, LastWriteTime
`,
};

async function seed(store) {
  await store.create('notes', '', { title: 'Willkommen', content: NOTE });
  await store.createFolder('notes', '', 'Arbeit');
  await store.createFolder('snippets', '', 'PowerShell');
  await store.create('snippets', 'PowerShell', SNIPPET);
}

module.exports = { seed };
