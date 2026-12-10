// Browser end-to-end check of «التحقق من التأمين الصحي» (not part of `npm test`).
//   node tests/chi.check.mjs <outdir>
// Serves dist/index.html with the real /api/chi handlers. Phase 1 runs with no provider (the production state
// until official credentials exist). Phase 2 injects a TEST-ONLY stub provider into the handler to exercise the
// queue, storage and export; its answers are fixtures of this script and are never part of the application.
import { createServer } from 'node:http';
import { readFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const XLSX = require('xlsx-js-style');
const C = require('../js/chi-core.js');
const { makeStatusHandler, makeVerifyHandler } = require('../api/_lib/chi-handlers.js');
const { getProvider } = require('../api/_lib/chi-provider.js');

const out = process.argv[2] || '/tmp/chi-check';
mkdirSync(out, { recursive: true });
const html = readFileSync(new URL('../dist/index.html', import.meta.url));

const makeId = (first, body) => { const b = String(first) + String(body).padStart(8, '0'); for (let d = 0; d <= 9; d++) if (C.checksumOk(b + d)) return b + d; };
const ids = Array.from({ length: 12 }, (_, i) => makeId(i % 3 ? 2 : 1, 1000 + i));
const flaky = ids[3], down = ids[7];

// ---- test fixture provider (phase 2 only) ----
const tries = {};
const stub = { name: 'test-stub', limits: { concurrency: 2, minIntervalMs: 20 }, async verify(id) {
  tries[id] = (tries[id] || 0) + 1;
  await new Promise((r) => setTimeout(r, 30));
  if (id === flaky && tries[id] === 1) throw Object.assign(new Error('blip'), { httpStatus: 503 });
  if (id === down) throw Object.assign(new Error('down'), { httpStatus: 500 });
  const k = Number(id.slice(-2)) % 3;
  if (k === 0) return { found: false, source: 'test-stub' };
  return { found: true, status: k === 1 ? 'active' : 'expired', source: 'test-stub',
    fields: { memberName: 'TEST ' + id.slice(-4), idNumber: id, insurer: 'TEST-INSURER-' + k, policyNumber: 'TP-' + id.slice(-4), status: k === 1 ? 'TEST-ACTIVE' : 'TEST-EXPIRED', startDate: '2026-01-01', endDate: '2026-12-31', class: 'B' },
    extra: [{ label: 'TEST-EXTRA', value: 'x' }] };
} };

let mode = 'off';
const env = { PLATFORM_ACCESS_KEY: 'test-access' };
const prov = () => (mode === 'on' ? stub : getProvider({}));
const status = makeStatusHandler({ getProvider: prov, env });
const verify = makeVerifyHandler({ getProvider: prov, env });
let verifyCalls = 0;
const server = createServer(async (req, res) => {
  if (req.url.startsWith('/api/chi/status')) return status(req, res);
  if (req.url.startsWith('/api/chi/verify')) { verifyCalls++; return verify(req, res); }
  res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end(html);
});
const origLog = console.log; const serverLogs = [];
console.log = (...a) => { if (typeof a[0] === 'string' && a[0].startsWith('{"t"')) serverLogs.push(a[0]); else origLog(...a); };
await new Promise((r) => server.listen(0, r));
const url = `http://127.0.0.1:${server.address().port}/`;

// roster file: columns out of order, a duplicate, an invalid and an empty ID, two sheets
const wb = XLSX.utils.book_new();
XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['م', 'رقم الهوية/الإقامة', 'الجنسية', 'اسم المراجع'], ...ids.slice(0, 8).map((id, i) => [i + 1, id, 'x', 'مراجع ' + (i + 1)]), [9, ids[0], 'x', 'مراجع 1'], [10, '99', 'x', 'رقم خاطئ'], [11, '', 'x', 'بلا رقم']]), 'العيادات');
XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Iqama', 'Name', 'MRN', 'Age', 'Visit Type'], ...ids.slice(8).map((id, i) => [id, 'Visitor ' + i, 'M' + (500 + i), 30 + i, i % 2 ? 'OPD' : 'Emergency']), ['3123456789', 'Border Visitor', 'M599', 44, 'Emergency']]), 'ER');
const xlsxPath = out + '/roster.xlsx';
XLSX.writeFile(wb, xlsxPath);

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1400, height: 1000 }, acceptDownloads: true });
await ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error' && !/status of 50[23]|status of 401/.test(m.text())) errors.push(m.text()); });
const check = (cond, msg) => { if (!cond) { errors.push('FAIL: ' + msg); origLog('FAIL', msg); } else origLog('ok  ', msg); };

/* ---------------- phase 1: no official connection ---------------- */
await page.goto(url);
await page.click('#nav [data-view=chi]');
await page.waitForSelector('#chiConn.off');
check((await page.textContent('#chiConn')).includes('غير متاح'), 'clear "not available until connection" message');
await page.waitForSelector('#chiBody:not([hidden])');
check(!(await page.isVisible('#chiLock')), 'database opens automatically with no passphrase');
await page.setInputFiles('#chiFile', xlsxPath);
await page.waitForSelector('#chiAdd');
const rosterTxt = await page.textContent('#chiRoster');
check(rosterTxt.includes('12 رقماً فريداً'), 'roster: 12 unique valid IDs detected across 2 sheets');
check(rosterTxt.includes('صفاً مكرراً') && rosterTxt.includes('بدون رقم هوية') && rosterTxt.includes('برقم ليس هوية/إقامة'), 'roster: duplicates / missing / invalid reported');
check(rosterTxt.includes('3 مراجعاً بلا رقم هوية/إقامة') && rosterTxt.includes('رقم حدود'), 'roster: people without an ID/iqama are listed, not dropped (border number recognised)');
check(rosterTxt.includes('9 غير سعودي'), 'roster: nationality line counts every non-Saudi, including the border-number one');
check(rosterTxt.includes(ids[5]), 'preview shows IDs in full by default');
check(rosterTxt.includes('أعمدة الرقم المقروءة') && rosterTxt.includes('Iqama'), 'preview names the number columns it reads');
await page.uncheck('#chiShowIds');
check(!(await page.textContent('#chiRoster')).includes(ids[5]), 'unticking "show full numbers" masks them');
await page.check('#chiShowIds');
await page.screenshot({ path: out + '/1-roster.png', fullPage: true });
await page.click('#chiAdd');
await page.waitForFunction(() => document.querySelector('#chiStatus').textContent.includes('حُفظ'));
check(await page.isDisabled('#chiStart'), 'start disabled while not configured');
check((await page.textContent('#chiKpis .kpi:first-child .v')).trim() === '15', 'dashboard counts 15 visitors (12 checkable + 3 without ID)');
await page.screenshot({ path: out + '/2-not-configured.png', fullPage: true });
check(verifyCalls === 0, 'no verification request sent while not configured');

// stored data is encrypted: no ID or name in IndexedDB in clear text
const raw = await page.evaluate(() => new Promise((res) => { const r = indexedDB.open('nsp-chi'); r.onsuccess = () => { const tx = r.result.transaction(['records', 'audit']); const a = tx.objectStore('records').getAll(); const b = tx.objectStore('audit').getAll(); tx.oncomplete = () => res(JSON.stringify([a.result, b.result])); }; }));
check(!ids.some((id) => raw.includes(id)) && !raw.includes('مراجع'), 'IndexedDB holds no clear-text ID or name');

/* ---------------- phase 2: reload (resume), configured connection ---------------- */
mode = 'on';
await page.reload();
await page.click('#nav [data-view=chi]');
await page.waitForSelector('#chiBody:not([hidden])');
check(!(await page.isVisible('#chiLock')), 'reopens automatically after reload — no passphrase prompt');
await page.waitForSelector('#chiConn.ok');
check((await page.textContent('#chiKpis .kpi:first-child .v')).trim() === '15', 'records persisted across reload');
// nationality filter (file column first, else the ID: 1=Saudi; 2 iqama / 3-4 border = non-Saudi).
// fixture: 4 Saudis, 8 iqama holders + 1 border number = 9 non-Saudis, 2 rows with no usable number/nationality.
await page.selectOption('#chiNat', 'citizen');
check((await page.locator('#chiTable tbody tr').count()) === 4, 'nationality filter shows Saudis only (prefix 1)');
await page.selectOption('#chiNat', 'resident');
check((await page.locator('#chiTable tbody tr').count()) === 9, 'nationality filter shows every non-Saudi (iqama and border number)');
await page.selectOption('#chiNat', 'all');
check((await page.locator('#chiTable tbody tr').count()) === 15, 'nationality filter shows all when not selected (12 checkable + 3 without ID)');
await page.fill('#chiAccess', 'test-access');
await page.click('#chiStart');
await page.waitForFunction(() => document.querySelector('#chiRunMsg').textContent.includes('اكتمل'), null, { timeout: 60000 });
await page.screenshot({ path: out + '/3-done.png', fullPage: true });
const s = await page.evaluate(() => window.ChiCore.stats(window.ChiUI.state.records));
origLog('stats', JSON.stringify(s));
check(s.total === 15 && s.succeeded === 11 && s.failed === 1 && s.unverifiable === 3, '11 succeeded, 1 failed after retries, 3 not checkable');
check(s.completion === 91.7, 'completion counts only checkable numbers (11/12)');
check(tries[flaky] === 2 && tries[down] === 3, 'transient error retried once; persistent error tried 3 times');
check(Object.keys(tries).length === 12, 'each ID queried once (duplicate row not re-queried)');
check(Object.keys(tries).every((id) => ids.includes(id)), 'nothing but real IDs/iqamas was sent (no border number, no internal key)');
check(!serverLogs.some((l) => ids.some((id) => l.includes(id))), 'server logs never contain a full ID');

// filters
await page.click('#chiFilters [data-f=failed]');
check((await page.locator('#chiTable tbody tr').count()) === 1, 'filter "failed" shows 1 row');
await page.click('#chiFilters [data-f=active]');
await page.click('#chiTable tbody tr:first-child .chi-rowact button:last-child'); // "التفاصيل"
await page.waitForSelector('dialog[open]');
check((await page.textContent('#dlgBody')).includes('TEST-EXTRA'), 'details dialog shows extra fields from the response');
await page.screenshot({ path: out + '/4-dialog.png' });
await page.click('#dlgClose');
// details show file number, age and visit source from the visitors file (search also finds the file number)
await page.click('#chiFilters [data-f=all]');
await page.fill('#chiSearch', 'M500');
check((await page.locator('#chiTable tbody tr').count()) === 1, 'search finds a patient by file number');
await page.click('#chiTable tbody tr:first-child .chi-rowact button:last-child');
await page.waitForSelector('dialog[open] .chi-facts');
{ const t = await page.textContent('.chi-facts'); check(t.includes('M500') && t.includes('30') && t.includes('طوارئ') && t.includes('غير سعودي'), 'details show file number, age, visit source (طوارئ) and nationality'); }
await page.screenshot({ path: out + '/4b-facts.png' });
await page.click('#dlgClose');
await page.fill('#chiSearch', 'M599');
await page.click('#chiTable tbody tr:first-child .chi-rowact button:last-child');
await page.waitForSelector('dialog[open] .chi-facts');
{ const t = await page.textContent('#dlgBody'); check(t.includes('لا يمكن الاستعلام آلياً') && t.includes('M599') && t.includes('غير سعودي'), 'border-number patient: listed, explained, never auto-queried'); }
await page.click('#dlgClose');
await page.fill('#chiSearch', '');
await page.click('#chiFilters [data-f=all]'); // export follows the active filter

// second run: nothing left except the failed one (resume behaviour), no duplicate queries for done IDs
const before = verifyCalls;
await page.click('#chiStart');
await page.waitForFunction(() => document.querySelector('#chiRunMsg').textContent.includes('اكتمل'), null, { timeout: 60000 });
check(verifyCalls - before === 3, 'second run only retries the failed ID');

// assisted manual verification on the failed record (no backend call, no page navigation in the test)
await page.evaluate(() => { window.open = () => null; });
const callsBeforeManual = verifyCalls;
await page.click('#chiFilters [data-f=failed]');
await page.click('#chiTable tbody tr:first-child .chi-rowact button:first-child'); // "استعلام يدوي"
await page.waitForSelector('dialog[open] #mOutcome');
check(await page.$('dialog[open] #mPdf') !== null && await page.$('dialog[open] label[for=mPdf]') !== null, 'manual form offers a PDF-read control');
check(await page.$('dialog[open] #mOp') === null, 'operator-name field removed from the manual form');
// paste the result copied from the CHI page → the platform sorts it into the fields
await page.fill('#mPaste', 'شركة التأمين: شركة التأمين التعاونية\nرقم الوثيقة: POL-MANUAL-1\nحالة التأمين: ساري\nتاريخ الانتهاء: 31/12/2027');
await page.click('dialog[open] .chi-paste-row button');
check((await page.inputValue('dialog[open] input[data-k=insurer]')) === 'شركة التأمين التعاونية', 'paste-and-sort filled the insurer field');
check((await page.inputValue('#mOutcome')) === 'active', 'paste-and-sort set the outcome from the pasted status');
await page.click('dialog[open] .chi-mact button.primary');
await page.waitForSelector('dialog[open]', { state: 'hidden' });
check(verifyCalls === callsBeforeManual, 'manual verification sends no backend request');
const sM = await page.evaluate(() => window.ChiCore.stats(window.ChiUI.state.records));
check(sM.failed === 0 && sM.succeeded === 12, 'manual entry turned the failed record into a successful one');
const manualRec = await page.evaluate(() => window.ChiUI.state.records.find((r) => r.result && r.result.manual));
check(manualRec && manualRec.result.operator === undefined && manualRec.result.fields.insurer === 'شركة التأمين التعاونية' && manualRec.result.fields.policyNumber === 'POL-MANUAL-1', 'manual result stored the pasted insurer/policy, no operator field');
await page.screenshot({ path: out + '/7-manual.png' });
await page.click('#chiFilters [data-f=all]'); // export follows the active filter
const doneBtn = await page.evaluate(() => {
  const b = document.querySelector('#chiTable tbody tr .chi-rowact button.chi-done');
  return b ? { ok: true, txt: b.textContent } : { ok: false };
});
check(doneBtn.ok && doneBtn.txt.includes('تم'), 'verified row shows the manual-done indicator');

// export
const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#chiExport')]);
await dl.saveAs(out + '/export.xlsx');
const ex = XLSX.readFile(out + '/export.xlsx');
const rows = XLSX.utils.sheet_to_json(ex.Sheets['نتائج التحقق'], { header: 1 });
check(rows[0].join('|') === 'اسم المراجع|رقم الهوية / الإقامة|شركة التأمين|رقم الوثيقة|حالة التأمين|تاريخ البداية|تاريخ الانتهاء|نتيجة الاستعلام|تاريخ التحقق|مصدر البيانات', 'export header columns');
check(rows.length === 16 && rows.slice(1).filter((r) => ids.includes(String(r[1]))).length === 12, 'export has the 12 checkable rows with full IDs');
check(rows.some((r) => String(r[1]) === '3123456789' && r[7] === 'لا يمكن الاستعلام آلياً'), 'export lists the border-number patient with its real number and status');
const nf = rows.find((r) => r[7] === 'لا يوجد تأمين');
check(nf && !nf[2] && !nf[3], 'not-found rows have empty insurer/policy (nothing invented)');
check(rows.filter((r) => r[7] === 'فشل الاستعلام').length === 0, 'the failed row is now the manual entry');
const manRow = rows.find((r) => r[2] === 'شركة التأمين التعاونية');
check(manRow && manRow[9] === 'إدخال يدوي من الموظف', 'export marks the manual row data source');

// audit log
await page.click('#chiAudit');
await page.waitForSelector('dialog[open]');
const audit = await page.textContent('#dlgBody');
check(audit.includes('استعلام') && audit.includes('تصدير Excel') && !ids.some((id) => audit.includes(id)), 'audit log records queries/export with masked IDs only');
await page.screenshot({ path: out + '/5-audit.png' });
await page.click('#dlgClose');

// English + dark
await page.click('#langBtn'); await page.click('#themeBtn');
await page.screenshot({ path: out + '/6-en-dark.png', fullPage: true });
await page.click('#langBtn'); await page.click('#themeBtn');

// hide clears data from the page; one click (no passphrase) shows it again
await page.click('#chiLockBtn');
check(!(await page.isVisible('#chiBody')) && (await page.locator('#chiTable tr').count()) === 0, 'hiding clears data from the page');
await page.click('#chiLock button');
await page.waitForSelector('#chiBody:not([hidden])');
check((await page.textContent('#chiKpis .kpi:first-child .v')).trim() === '15', 'show-data reopens without a passphrase');

// the results table fits the page width (no sideways scroll) and numbers are shown in full by default
for (const w of [1400, 1280]) {
  await page.setViewportSize({ width: w, height: 1000 });
  const fit = await page.evaluate(() => { const d = document.querySelector('.chi-tscroll'); return d.scrollWidth - d.clientWidth; });
  check(fit <= 1, `results table fits at ${w}px without a horizontal scrollbar (overflow ${fit}px)`);
}
await page.setViewportSize({ width: 1400, height: 1000 });
const idCells = await page.$$eval('#chiTable tbody .chi-copyid', (b) => b.map((x) => x.textContent));
check(idCells.length > 0 && idCells.every((t) => !t.includes('*')), 'ID numbers are shown in full by default');

// click a number → the FULL number is copied (even while shown masked), for checkable and no-ID patients alike
const clip = () => page.evaluate(() => navigator.clipboard.readText());
await page.fill('#chiSearch', 'M599');
await page.click('#chiTable tbody tr:first-child .chi-copyid');
check((await clip()) === '3123456789', 'clicking a border-number patient copies the number');
await page.fill('#chiSearch', 'Visitor 1');
await page.click('#chiTable tbody tr:first-child .chi-copyid');
check((await clip()) === ids[9], 'clicking a masked iqama copies the full number');
// the async Clipboard API refused (focus/permission) → the textarea fallback still copies
await page.evaluate(() => { navigator.clipboard.writeText = () => Promise.reject(new Error('denied')); });
await page.fill('#chiSearch', 'M599');
await page.evaluate(() => { const t = document.createElement('textarea'); t.value = 'x'; document.body.appendChild(t); t.select(); document.execCommand('copy'); t.remove(); });
await page.click('#chiTable tbody tr:first-child .chi-copyid');
check((await clip()) === '3123456789', 'copy still works when the Clipboard API is refused (fallback)');
// the manual-lookup button copies too, and the details offer a copy button
await page.click('#chiTable tbody tr:first-child .chi-rowact button:first-child');
await page.waitForSelector('dialog[open] .chi-facts .chi-copyid');
check((await clip()) === '3123456789', 'manual entry button copies the number of a no-ID patient');
await page.click('#dlgClose');
await page.fill('#chiSearch', '');
await page.reload();
await page.click('#nav [data-view=chi]');
await page.waitForSelector('#chiBody:not([hidden])');

// a "no ID" record saved by an older version (its iqama was in a column not read then) is removed on re-upload,
// and a manual result it carried moves to the right record
await page.evaluate(async () => {
  await window.ChiStore.put({ id: 'MRN:M501', idText: '', verifiable: false, name: 'Visitor 1', names: ['Visitor 1'], mrns: ['M501'], visit: [], nat: 'unknown',
    sources: [{ file: 'roster.xlsx', sheet: 'ER', row: 3 }], state: 'done', attempts: 1, checkedAt: new Date().toISOString(), lastError: null,
    result: { found: true, status: 'active', fields: { insurer: 'STALE-MANUAL' }, extra: [], source: 'manual', manual: true, outcome: 'active' } });
});
await page.reload();
await page.click('#nav [data-view=chi]');
await page.waitForSelector('#chiBody:not([hidden])');
check((await page.textContent('#chiKpis .kpi:first-child .v')).trim() === '16', 'stale no-ID record present before re-upload');
await page.setInputFiles('#chiFile', xlsxPath);
await page.waitForSelector('#chiAdd');
await page.click('#chiAdd');
await page.waitForFunction(() => document.querySelector('#chiStatus').textContent.includes('حُفظ'));
check((await page.textContent('#chiStatus')).includes('صُحّح 1'), 're-upload reports the corrected record');
check((await page.textContent('#chiKpis .kpi:first-child .v')).trim() === '15', 'stale no-ID record removed — no duplicate person');
{ const left = await page.evaluate(async () => ({ stale: await window.ChiStore.get('MRN:M501'), rec: (await window.ChiStore.all()).find((r) => (r.names || []).includes('Visitor 1')) }));
  check(!left.stale && left.rec && left.rec.verifiable !== false && left.rec.result && left.rec.result.fields.insurer, 'the person keeps their checkable record (with a result)'); }

// legacy passphrase store → one-time migration to no-passphrase, keeping the data
await page.evaluate(async () => { await window.ChiStore.wipe(); await window.ChiStore.create('old-pass-1234'); await window.ChiStore.put({ id: 'A1', name: 'legacy-rec', result: null }); window.ChiStore.lock(); });
await page.reload();
await page.click('#nav [data-view=chi]');
await page.waitForSelector('#chiLock #chiPass');
check(true, 'legacy passphrase store asks for the old password once');
await page.fill('#chiPass', 'old-pass-1234');
await page.click('#chiLock button[type=submit]');
await page.waitForSelector('#chiBody:not([hidden])');
const mig = await page.evaluate(async () => ({ noPass: window.ChiStore.noPass, rec: await window.ChiStore.get('A1') }));
check(mig.noPass === true && mig.rec && mig.rec.name === 'legacy-rec', 'migrated to no-passphrase mode and kept the record');
// back to a clean no-passphrase store for the rest of the run
await page.evaluate(async () => { await window.ChiStore.wipe(); await window.ChiStore.autoOpen(); });
await page.waitForSelector('#chiBody:not([hidden])');

// original analyzer still works
await page.click('#nav [data-view=upload]');
await page.setInputFiles('#file', new URL('../samples/sample_hospital_visits.xlsx', import.meta.url).pathname);
await page.waitForSelector('#results:not([hidden])');
check(await page.isVisible('#v-dash'), 'existing analyzer unaffected');

origLog('errors:', errors.length ? errors : 'none');
await browser.close(); server.close();
process.exit(errors.length ? 1 : 0);
