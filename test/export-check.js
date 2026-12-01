// Electron-Hilfsskript: exportiert einen Monat als PDF und ODS ohne Speichern-Dialog.
//   node_modules\electron\dist\electron.exe test\export-check.js <datenordner> <YYYY-MM> <ausgabeordner>
const path = require('path');
const { app } = require('electron');
const { Timesheets } = require('../src/main/timesheet');
const { printPdf } = require('../src/main/pdf');

const [dataDir, month, outDir] = process.argv.slice(-3);
app.whenReady().then(async () => {
  try {
    const ts = new Timesheets(dataDir);
    await ts.setSettings({ name: 'Max Mustermann' });
    await ts.exportOds(month, path.join(outDir, `export-${month}.ods`));
    await printPdf(await ts.pdfHtml(month), path.join(outDir, `export-${month}.pdf`));
    console.log('ok');
  } catch (err) {
    console.error(err);
  }
  app.exit(0);
});
