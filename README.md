# noteSnippets

Desktop-App (Electron) für Arbeitsnotizen und Code-Snippets, im Darkmode und mit Synchronisation über OneDrive.

## Funktionen

- **Notizen** mit Rich-Text-Editor: Überschriften, fett/kursiv/unterstrichen/durchgestrichen, Text- und Hervorhebungsfarben, Aufzählungen, nummerierte Listen, Checklisten, Zitate, Inline-Code, Codeblöcke, Links, Tabellen, Trennlinien
- Schnellformatierung beim Tippen (`#`, `-`, `1.`, `[]`, `>`, ```` ``` ````)
- **Snippets** mit Syntax-Highlighting (über 25 Sprachen, auch automatische Erkennung), Tags, Beschreibung und Kopieren-Button
- **Ordner** (auch verschachtelt), Notizen per Drag & Drop verschieben, Rechtsklick-Menü
- **Volltextsuche** über Titel und Inhalt
- **Stundenzettel** (Reiter „Stunden“): Einträge pro Tag erfassen (Stunden als `1:30`, `1,5`, `90m` oder `2h15`), Monatsübersicht mit Summen, Export als **ODS** (gleiches Format wie die bisherigen Tabellen, plus Summenzeile) und **PDF**, Import bisheriger `.ods`-Stundenzettel
- **Geschützte Notizen**: Notizen mit einem Master-Passwort verschlüsseln (AES-256-GCM, Schlüssel per scrypt aus dem Passwort). Rechtsklick → „Mit Passwort schützen…“ oder „Neue geschützte Notiz“. Titel und Inhalt liegen nur verschlüsselt im OneDrive, der Dateiname ist neutral (`geschuetzt-….nsenc`). Sperrt automatisch nach Inaktivität (einstellbar) und beim Sperren des Rechners. **Passwort vergessen = Inhalte verloren.**
- **Lokale Sicherung**: Notizen, Snippets, Stundenzettel und `tresor.json` werden als ZIP auf dem jeweiligen Rechner gesichert (Standard: `%APPDATA%\noteSnippets\Sicherungen`, also außerhalb des OneDrive) – beim Start, stündlich und beim Beenden, nur bei Änderungen. Aufbewahrung: alles der letzten 48 Stunden, dann eine pro Tag (60 Tage), danach eine pro Monat. Wiederherstellen unter Einstellungen → „Lokale Sicherung“ (vorher wird der aktuelle Stand gesichert). Die ZIP-Dateien lassen sich auch direkt im Explorer öffnen.
- **OneDrive-Warnung**: Die App prüft regelmäßig, ob OneDrive läuft und angemeldet ist, und zeigt oben in der Seitenleiste eine Warnung, wenn nicht synchronisiert wird. OneDrive-Konfliktkopien (z. B. `Notiz-DESKTOP-XXXX.html`) werden im Baum mit „Konflikt“ markiert und unter „Details“ aufgelistet.
- **Wochenbericht**: Umschalter „Monat / Woche“ im Reiter „Stunden“. Die Woche läuft standardmäßig von Mittwoch bis Dienstag (einstellbar unter Einstellungen → „Woche beginnt am“); am Meeting-Tag selbst wird die gerade abgeschlossene Woche angezeigt. Export als PDF oder „Als Text kopieren“ für Mail/Meeting
- Automatisches Speichern, Rechtschreibprüfung (Deutsch/Englisch), Dunkel/Hell/System-Design

## Synchronisation zwischen mehreren Rechnern

Jede Notiz und jedes Snippet ist eine eigene Datei im **Datenordner**:

```
OneDrive\noteSnippets\
├── Notizen\<Ordner>\<Titel>.html   ← lesbares HTML, öffnet auch im Browser
├── Snippets\<Ordner>\<Titel>.json
└── Stunden\2026-12.json            ← ein Stundenzettel pro Monat
    Stunden\einstellungen.json       ← Name im PDF, Wochenbeginn
    tresor.json                      ← verschlüsselter Schlüssel für geschützte Notizen
```

Standardmäßig liegt der Datenordner in deinem OneDrive (`%OneDrive%\noteSnippets`). Auf jedem Rechner, auf dem noteSnippets installiert ist, wird derselbe Ordner verwendet. OneDrive gleicht die Dateien ab, und die App erkennt Änderungen von anderen Rechnern automatisch.

Den Ordner kannst du unten links unter **Einstellungen → Datenordner** ändern, zum Beispiel auf ein Firmen-OneDrive.

> Hinweis: Wenn dieselbe Notiz auf zwei Rechnern gleichzeitig offline bearbeitet wird, legt OneDrive eine Konfliktkopie an (z. B. `Titel-PCNAME.html`). Sie erscheint in der App als eigene Notiz.

Rechnerspezifische Einstellungen (Fenstergröße, Pfad zum Datenordner) liegen unter `%APPDATA%\noteSnippets` und werden nicht synchronisiert.

## Installation auf einem Rechner

1. Installer bauen (siehe unten) oder `dist\noteSnippets Setup <Version>.exe` verwenden
2. Installer ausführen. Die App wird für den aktuellen Benutzer installiert und bekommt eine Verknüpfung auf dem Desktop und im Startmenü.
3. Da der Installer nicht signiert ist, kann Windows SmartScreen warnen: **Weitere Informationen → Trotzdem ausführen**

Tipp: Wenn du den Installer ins OneDrive legst, hast du ihn auf allen Rechnern griffbereit.

## Entwicklung

```powershell
npm install
npm start          # App starten
npm run dist       # Installer bauen -> dist\
npm test           # Tests für Dateispeicher und Stundenzettel
```

Hinweis: npm blockiert Installationsskripte, bis sie freigegeben sind. `electron` ist in `package.json` unter `allowScripts` freigegeben. Falls `node_modules\electron\dist` trotzdem fehlt: `node node_modules\electron\install.js`.

### Aufbau

| Datei | Inhalt |
|---|---|
| `src/main/main.js` | Hauptprozess: Fenster, IPC, Ordnerüberwachung |
| `src/main/store.js` | Lesen/Schreiben der Notiz- und Snippet-Dateien |
| `src/main/backup.js` | Lokale Sicherungen (ZIP), Aufbewahrung, Wiederherstellen |
| `src/main/onedrive.js` | Prüfung: OneDrive läuft/angemeldet, Konfliktkopien |
| `src/main/vault.js` | Tresor für geschützte Notizen (Verschlüsselung, Master-Passwort) |
| `src/main/settings.js` | Rechnerspezifische Einstellungen |
| `src/preload.js` | Sichere Brücke zwischen Oberfläche und Hauptprozess |
| `src/renderer/app.js` | Oberfläche: Seitenleiste, Baum, Dialoge, Speichern |
| `src/renderer/note-editor.js` | Rich-Text-Editor |
| `src/renderer/code-editor.js` | Code-Editor mit Highlighting |
| `src/renderer/timesheet.js` | Stundenzettel-Ansicht |
| `src/main/timesheet.js` | Stundenzettel: Speicher, ODS-Import/-Export, PDF-Inhalt |
| `src/main/zip.js`, `src/main/pdf.js` | ZIP für .ods-Dateien, PDF-Druck |
| `test/screenshot.ps1` | Startet die App mit Testdaten und erstellt einen Screenshot |
