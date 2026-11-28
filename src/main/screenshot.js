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
