// Browser smoke test (not part of `npm test`): node tests/ui.check.mjs <html> <xlsx> <outdir>
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const [html, xlsx, outDir] = process.argv.slice(2);
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1400, height: 1000 }, acceptDownloads: true });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
await page.goto('file://' + html);
await page.setInputFiles('#file', xlsx);
await page.waitForSelector('#results:not([hidden])');
console.log('recon:', await page.textContent('#recon'));
console.log('tabs:', await page.textContent('#tabs'));
await page.screenshot({ path: outDir + '/dash.png', fullPage: false });
await page.screenshot({ path: outDir + '/dash-full.png', fullPage: true });
await page.click('#nav [data-view=data]');
await page.screenshot({ path: outDir + '/full.png', fullPage: true });
await page.click('table.dt tbody tr.click');
await page.waitForSelector('dialog[open]');
await page.screenshot({ path: outDir + '/dialog.png' });
await page.click('#dlgClose');
const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#btnReport')]);
await page.click('#nav [data-view=report]');
const [dl2] = await Promise.all([page.waitForEvent('download'), page.click('#btnReport2')]);
console.log('download (reports view):', dl2.suggestedFilename());
await page.click('#nav [data-view=data]');
await dl.saveAs(outDir + '/report.xlsx');
console.log('download:', dl.suggestedFilename());
for (const t of ['حسب شركة التأمين', 'مراجعة قيم الجنسية', 'خريطة الأعمدة', 'بيانات ناقصة']) {
  await page.click(`#tabs button:has-text("${t}")`);
}
console.log('errors:', errors.length ? errors : 'none');
await browser.close();
