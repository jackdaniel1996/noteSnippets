'use strict';
/**
 * Nur für Tests: startet die App, führt optional ein Skript im Fenster aus,
 * speichert einen Screenshot und beendet die App.
 *   NS_SCREENSHOT=<datei.png>  NS_SCRIPT=<js-Code>  NS_DATA_DIR=<temp-ordner>
 */
const fs = require('fs');
const { app } = require('electron');

function run(win, outFile) {
  win.webContents.on('console-message', (e) => {
    const { level, message, lineNumber, sourceId } = e;
    console.log(`[renderer:${level}] ${message} (${sourceId}:${lineNumber})`);
  });
  win.webContents.once('did-finish-load', async () => {
    try {
      await new Promise((r) => setTimeout(r, 1200));
      if (process.env.NS_SCRIPT) {
        const result = await win.webContents.executeJavaScript(process.env.NS_SCRIPT);
        if (result !== undefined) console.log('[script result]', JSON.stringify(result));
        await new Promise((r) => setTimeout(r, 800));
      }
      // Echte Tastendrücke senden, z. B. NS_KEYS="Enter" oder "Escape,Enter"
      if (process.env.NS_KEYS) {
        for (const key of process.env.NS_KEYS.split(',')) {
          win.webContents.sendInputEvent({ type: 'keyDown', keyCode: key });
          win.webContents.sendInputEvent({ type: 'char', keyCode: key === 'Enter' ? '\r' : key });
          win.webContents.sendInputEvent({ type: 'keyUp', keyCode: key });
          await new Promise((r) => setTimeout(r, 300));
        }
      }
      if (process.env.NS_SCRIPT_AFTER) {
        await new Promise((r) => setTimeout(r, 500));
        const after = await win.webContents.executeJavaScript(process.env.NS_SCRIPT_AFTER);
        console.log('[after result]', JSON.stringify(after));
      }
      const img = await win.webContents.capturePage();
      fs.writeFileSync(outFile, img.toPNG());
      console.log('[screenshot]', outFile);
    } catch (err) {
      console.error('[screenshot error]', err);
    }
    app.exit(0);
  });
}

module.exports = { run };
