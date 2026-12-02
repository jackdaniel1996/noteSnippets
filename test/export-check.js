// Electron-Hilfsskript: exportiert einen Monat als PDF und ODS ohne Speichern-Dialog.
//   node_modules\electron\dist\electron.exe test\export-check.js <datenordner> <YYYY-MM> <ausgabeordner>
// Mit <YYYY-MM-DD:YYYY-MM-DD> statt Monat wird ein Wochenbericht (nur PDF) erzeugt.
const path = require('path');
const { app } = require('electron');
const { Timesheets } = require('../src/main/timesheet');
const { printPdf } = require('../src/main/pdf');

const [dataDir, month, outDir] = process.argv.slice(-3);
app.whenReady().then(async () => {
  try {
    const ts = new Timesheets(dataDir);
    await ts.setSettings({ name: 'Max Mustermann' });
    if (month.includes(':')) {
      const [from, to] = month.split(':');
      await printPdf(await ts.pdfHtmlRange(from, to), path.join(outDir, `woche-${from}.pdf`));
      console.log('ok');
      return app.exit(0);
    }
    await ts.exportOds(month, path.join(outDir, `export-${month}.ods`));
    await printPdf(await ts.pdfHtml(month), path.join(outDir, `export-${month}.pdf`));
    console.log('ok');
  } catch (err) {
    console.error(err);
  }
  app.exit(0);
});
