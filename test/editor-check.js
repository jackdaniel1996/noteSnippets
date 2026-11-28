// Wird per test/screenshot.ps1 -Script (Get-Content test/editor-check.js -Raw) im App-Fenster ausgeführt.
// Simuliert Tippen im Notiz-Editor und gibt das erzeugte HTML zurück.
(async () => {
  const ns = __ns;
  const tick = () => new Promise((r) => setTimeout(r, 0));
  await ns.createItem('Arbeit');
  const t = document.querySelector('#note-title');
  t.value = 'Test Notiz';
  t.dispatchEvent(new Event('input', { bubbles: true }));
  const ed = ns.noteEditor;
  ed.focus(true);
  const type = async (s) => {
    for (const ch of s) {
      document.execCommand('insertText', false, ch);
      await tick();
    }
  };
  const enter = async () => {
    const ev = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    ed.el.dispatchEvent(ev);
    if (!ev.defaultPrevented) document.execCommand('insertParagraph');
    await tick();
  };

  await type('# Titel'); await enter();
  await type('Normaler Text mit '); document.execCommand('bold'); await type('fett'); document.execCommand('bold'); await enter();
  await type('- eins'); await enter(); await type('zwei'); await enter(); await enter();
  await type('[] aufgabe'); await enter(); await type('zweite'); await enter(); await enter();
  await type('1. erster'); await enter(); await enter();
  await type('> zitat'); await enter(); await enter();
  await type('```'); await type('const a = 1;'); await enter(); await type('  b();'); await enter(); await enter(); await enter();
  await type('danach');
  await ns.saveNow();
  return { html: ed.el.innerHTML, path: ns.state.active.path, status: document.querySelector('#note-status').textContent };
})();
