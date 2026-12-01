'use strict';
/** Druckt HTML über ein unsichtbares Fenster als A4-PDF. */
const fs = require('fs');
const { BrowserWindow } = require('electron');

async function printPdf(html, filePath) {
  const pdfWin = new BrowserWindow({ show: false, webPreferences: { sandbox: true, javascript: false } });
  try {
    await pdfWin.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
    const data = await pdfWin.webContents.printToPDF({
      pageSize: 'A4',
      printBackground: true,
      margins: { top: 0.55, bottom: 0.65, left: 0.55, right: 0.55 },
      displayHeaderFooter: true,
      headerTemplate: '<div></div>',
      footerTemplate:
        '<div style="font-family:Segoe UI,Arial,sans-serif;font-size:8px;color:#777;width:100%;text-align:center">Seite <span class="pageNumber"></span> / <span class="totalPages"></span></div>',
    });
    fs.writeFileSync(filePath, data);
  } finally {
    pdfWin.destroy();
  }
}

module.exports = { printPdf };
