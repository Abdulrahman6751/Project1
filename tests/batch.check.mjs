// Browser check of «الاستعلام الذكي» (not part of `npm test`):  node tests/batch.check.mjs <outdir>
// The extension is replaced by a TEST-ONLY fake: it records DISPATCH_BATCH_JOB and answers BATCH_JOB_COMPLETED
// only when the test calls window.__worker.solve(code) — standing in for the employee typing the CAPTCHA in the
// extension's window. Supabase is mocked with page.route. No real extension, CAPTCHA, database or ID data.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const XLSX = require('xlsx-js-style');
const C = require('../js/chi-core.js');

const out = process.argv[2] || '/tmp/batch-check';
mkdirSync(out, { recursive: true });
const errors = [];
const check = (ok, msg) => { console.log((ok ? 'ok   ' : 'FAIL ') + msg); if (!ok) errors.push('FAIL: ' + msg); };
const makeId = (first, body) => { const b = String(first) + String(body).padStart(8, '0'); for (let d = 0; d <= 9; d++) if (C.checksumOk(b + d)) return b + d; };
const ids = [makeId(1, 701), makeId(2, 702), makeId(1, 703)];
const ws = XLSX.utils.aoa_to_sheet([['الاسم', 'رقم الهوية'], ['A', ids[0]], ['B', ids[1]], ['C', ids[2]], ['D', 'AB12']]);
const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
const xlsxPath = out + '/batch.xlsx'; XLSX.writeFile(wb, xlsxPath);

const SB = 'https://eqtsihgozsuhbmhcpubh.supabase.co';
const b64u = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = b64u({ alg: 'HS256', typ: 'JWT' }) + '.' + b64u({ sub: 'u1', role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 }) + '.sig';
const saved = [];

const FAKE_WORKER = () => {
  window.BP_JOB_TIMEOUT = 1500; window.BP_PING_GRACE = 1500;
  const W = window.__worker = { jobs: [], current: null };
  // the employee's code typed in the extension window → the extension posts the site's answer
  W.solve = (code, extra = {}) => window.postMessage(Object.assign({ type: 'BATCH_JOB_COMPLETED', payload: W.current },
    code === 'ok' ? { result: ['الجنس', 'Male / ذكر', 'رقم المشترك', 'B-' + W.current, 'تاريخ انتهاء التأمين', '2030-01-01'].join('\n') } : { error: 'ليس لديك تأمين صحي' }, extra), '*');
  window.addEventListener('message', (ev) => {
    if (ev.source !== window || !ev.data) return;
    if (ev.data.type === 'DISPATCH_BATCH_JOB') { W.jobs.push(ev.data.payload); W.current = ev.data.payload; }
  });
};

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1400, height: 1000 } });
const page = await ctx.newPage();
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
page.on('dialog', (d) => d.accept());
const consoleLines = [];
page.on('console', (m) => consoleLines.push(m.text()));
await page.addInitScript(FAKE_WORKER);
await ctx.route(SB + '/**', async (route) => {
  const req = route.request(), url = new URL(req.url());
  const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'content-type': 'application/json' };
  if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
  if (url.pathname === '/auth/v1/token') {
    const b = JSON.parse(req.postData() || '{}');
    return route.fulfill({ status: 200, headers, body: JSON.stringify({ access_token: jwt, token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, refresh_token: 'r1', user: { id: 'u1', aud: 'authenticated', role: 'authenticated', email: b.email } }) });
  }
  if (url.pathname === '/rest/v1/rpc/is_staff') return route.fulfill({ status: 200, headers, body: 'true' });
  if (url.pathname.startsWith('/rest/v1/rpc/')) return route.fulfill({ status: 200, headers, body: 'false' });
  if (url.pathname === '/rest/v1/insurance_results' && req.method() === 'POST') {
    const row = Object.assign(JSON.parse(req.postData()), { id: 'r' + (saved.length + 1), created_at: new Date().toISOString(), created_by: 'u1' });
    saved.push(row);
    return route.fulfill({ status: 201, headers, body: JSON.stringify((req.headers()['accept'] || '').includes('pgrst.object') ? row : [row]) });
  }
  if (url.pathname === '/rest/v1/insurance_results') {
    let rows = saved.slice().reverse();
    const idq = url.searchParams.get('id_number');
    if (idq && idq.startsWith('in.')) { const set = idq.slice(4, -1).split(',').map((x) => x.replace(/"/g, '')); rows = rows.filter((r) => set.includes(r.id_number)); }
    const stq = url.searchParams.get('status');
    if (stq && stq.startsWith('in.')) { const set = stq.slice(4, -1).split(',').map((x) => x.replace(/"/g, '')); rows = rows.filter((r) => set.includes(r.status)); }
    return route.fulfill({ status: 200, headers, body: JSON.stringify(rows) });
  }
  return route.fulfill({ status: 200, headers, body: '[]' });
});
await page.goto('file://' + new URL('../dist/index.html', import.meta.url).pathname);

// the CAPTCHA page is still there, unchanged; the new page is a separate entry
check(await page.isVisible('#nav [data-view="cq"]') && await page.isVisible('#nav [data-view="batch"]'), 'both pages are in the sidebar');
await page.click('#nav [data-view="batch"]');
check(await page.isVisible('#v-batch') && await page.isHidden('#v-cq') && (await page.textContent('#viewTitle')) === 'الاستعلام الذكي', '«الاستعلام الذكي» opens as its own page');
check(!(await page.$('#v-batch input[type="text"]')), 'no manual input on the page');

// worker heartbeat
check((await page.textContent('#bpWorker')).includes('لم يصل'), 'worker status starts unknown');
await page.evaluate(() => window.postMessage({ type: 'WORKER_CONNECTED' }, '*'));
await page.waitForFunction(() => document.querySelector('#bpWorker').textContent === 'الأداة متصلة وجاهزة');
check((await page.$eval('#bpWorker', (e) => e.className)).includes('cq-sv-saved'), 'WORKER_CONNECTED: green «الأداة متصلة وجاهزة»');
await page.waitForFunction(() => document.querySelector('#bpWorker').textContent === 'الأداة غير متصلة', null, { timeout: 4000 });
check(true, 'no heartbeat: red «الأداة غير متصلة»');
await page.evaluate(() => window.postMessage({ type: 'EXTENSION_CONNECTED' }, '*'));
await page.waitForFunction(() => document.querySelector('#bpWorker').textContent === 'الأداة متصلة وجاهزة');
check(true, 'the CAPTCHA page heartbeat (EXTENSION_CONNECTED) also counts');
await page.evaluate(() => window.postMessage('WORKER_CONNECTED', '*'));
await page.waitForTimeout(100);
check((await page.textContent('#bpWorker')) === 'الأداة متصلة وجاهزة', 'a heartbeat sent as plain text also counts');
await page.waitForFunction(() => document.querySelector('#bpWorker').textContent === 'الأداة غير متصلة', null, { timeout: 4000 });

// file + preview; start needs a sign-in
await page.setInputFiles('#bpFile', xlsxPath);
await page.waitForSelector('#bpPreview:not([hidden]) #bpStart');
check((await page.$$eval('#bpPrevBody tr', (r) => r.length)) === 4 && (await page.textContent('#bpPreview')).includes('3 رقماً في الطابور'), 'preview lists the numbers (3 in the queue, 1 with letters left out)');
check(await page.isDisabled('#bpStart') && (await page.textContent('#bpHint')).includes('سجّل الدخول'), 'start is disabled until signed in');
await page.click('#nav [data-view="cq"]');
await page.fill('#cqEmail', 'tester'); await page.fill('#cqPass', 'pw-test'); await page.click('#cqLoginBtn');
await page.waitForSelector('#cqWho:not([hidden])');
await page.click('#nav [data-view="batch"]');
await page.waitForFunction(() => document.querySelector('#bpHint').textContent.includes('الأداة غير متصلة'));
check(await page.isDisabled('#bpStart'), 'signed in but the worker is not connected: start stays disabled and says why');
check((await page.textContent('#bpWho')).includes('tester'), 'the same sign-in as the CAPTCHA page');
// the extension keeps sending its heartbeat every 500 ms from now on
await page.evaluate(() => { window.__worker.beat = setInterval(() => window.postMessage({ type: 'WORKER_CONNECTED' }, '*'), 500); });
await page.waitForFunction(() => !document.querySelector('#bpStart').disabled);
check((await page.textContent('#bpWorker')) === 'الأداة متصلة وجاهزة', 'WORKER_CONNECTED turns the status green and enables «بدء المعالجة»');

// run: one job at a time, each waits for the employee
await page.click('#bpStart');
await page.waitForFunction(() => window.__worker.jobs.length === 1);
check((await page.evaluate(() => window.__worker.jobs))[0] === ids[0], 'DISPATCH_BATCH_JOB carries the first number as payload');
check(consoleLines.includes('Sending DISPATCH_BATCH_JOB for ID: ' + ids[0]), 'the console shows «Sending DISPATCH_BATCH_JOB for ID: …» before each dispatch');
check((await page.textContent('#bpMsg')).includes('جاري معالجة المهمة... يرجى حل رمز التحقق في نافذة الإضافة'), 'loading message asks to solve the code in the extension window');
await page.waitForTimeout(300);
check((await page.evaluate(() => window.__worker.jobs.length)) === 1, 'the next number is not sent before an answer');
// an answer for another number is ignored
await page.evaluate((id) => window.postMessage({ type: 'BATCH_JOB_COMPLETED', payload: id, result: 'X' }, '*'), ids[2]);
await page.waitForTimeout(200);
check((await page.evaluate(() => window.__worker.jobs.length)) === 1 && !saved.length, 'BATCH_JOB_COMPLETED for another number is ignored');
await page.evaluate(() => window.__worker.solve('ok'));
await page.waitForFunction(() => window.__worker.jobs.length === 2);
check((await page.evaluate(() => window.__worker.jobs))[1] === ids[1], 'after the result the queue moves to the next number by itself');
await page.waitForFunction(() => document.querySelector('#bpTable').textContent.includes('محفوظ'));
check(saved.length === 1 && saved[0].id_number === ids[0] && saved[0].status === 'success' && saved[0].result.includes('B-' + ids[0]), 'the result is saved to insurance_results');
check((await page.textContent('#bpTable')).includes('مؤمَّن') && (await page.textContent('#bpTable')).includes('B-' + ids[0]), 'the result is shown in columns, marked «مؤمَّن»');
await page.evaluate(() => window.__worker.solve('no'));
await page.waitForFunction(() => window.__worker.jobs.length === 3);
check(saved[1] && saved[1].status === 'failed' && (await page.textContent('#bpTable')).includes('بدون تأمين'), '«no insurance» answer is saved and shown as «بدون تأمين»');
// the 3rd job gets no answer: timeout → error, queue ends
await page.waitForFunction(() => document.querySelector('#bpNowTitle').textContent.includes('اكتملت'), null, { timeout: 5000 });
const counts = await page.$$eval('#bpCounts .bp-count', (c) => Object.fromEntries(c.map((x) => [x.dataset.k, x.querySelector('b').textContent])));
check(counts.pct === '100' && counts.left === '0' && counts.done === '2' && counts.errors === '1', 'progress 100%, remaining 0, completed 2 («بدون تأمين» is an answer), errors 1');
check((await page.$eval('#bpBar', (b) => b.style.width)) === '100%', 'progress bar full');
check(saved.length === 3 && saved[2].error.includes('انتهت المهلة'), 'a job with no answer ends as an error after the wait (and is saved)');
await page.screenshot({ path: out + '/batch.png', fullPage: true });
// retry errors
await page.click('#bpRetry');
await page.waitForFunction(() => window.__worker.jobs.length === 4);
check((await page.evaluate(() => window.__worker.jobs))[3] === ids[2], '«إعادة محاولة الأخطاء» sends only the real errors again («بدون تأمين» is an answer, not retried)');
await page.click('#bpPause');
check((await page.textContent('#bpPause')) === 'متابعة' && (await page.textContent('#bpMsg')).includes('متوقفة'), 'pause stops the queue');
// a result after a pause is not taken
const before = saved.length;
await page.evaluate(() => window.__worker.solve('ok'));
await page.waitForTimeout(200);
check(saved.length === before, 'an answer that arrives while paused is ignored');


// choosing who is processed: Excel row numbers, sort, exclude, «ابدأ من هنا»
await page.click('#bpCancel').catch(() => {});
const titled = [['تقرير'], [''], ['الاسم', 'رقم الهوية'], ['ليلى', '3000000601'], ['أحمد', '3000000602'], ['سارة', '3000000603']];
const wb5 = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb5, XLSX.utils.aoa_to_sheet(titled), 'Sheet1');
XLSX.writeFile(wb5, out + '/titled.xlsx');
await page.setInputFiles('#bpFile', out + '/titled.xlsx');
await page.waitForSelector('#bpPrevBody tr');
const prow = () => page.$$eval('#bpPrevBody tr', (t) => t.map((r) => r.querySelector('.cq-rowno').textContent + ':' + r.children[2].textContent));
check(JSON.stringify(await prow()) === JSON.stringify(['4:ليلى', '5:أحمد', '6:سارة']), 'batch preview keeps the Excel row numbers and order');
await page.click('#bpPrevHead [data-sort="name"]');
check((await prow())[0].endsWith('أحمد'), 'batch preview sorts by name');
await page.click('#bpPrevHead [data-sort="row"]');
await page.evaluate(() => [...document.querySelectorAll('#bpPrevBody tr')].find((r) => r.children[2].textContent === 'ليلى').querySelector('.cq-psel').click());
await page.click('#bpExclude');
check((await page.$$eval('#bpPrevBody .cq-s-excluded', (e) => e.length)) === 1 && (await page.textContent('#bpCounts')).includes('2'), '«استبعاد» leaves the number out of the queue');
await page.evaluate(() => [...document.querySelectorAll('#bpPrevBody tr')].find((r) => r.children[2].textContent === 'سارة').querySelector('.cq-from').click());
const jobsBefore = await page.evaluate(() => window.__worker.jobs.length);
await page.click('#bpStart');
await page.waitForFunction((n) => window.__worker.jobs.length > n, jobsBefore);
check((await page.evaluate(() => window.__worker.jobs.at(-1))) === '3000000603', '«ابدأ من هنا»: the queue starts from that row');
await page.click('#bpPause');

// the same file uploaded again: numbers already answered are recognised and not sent again
await page.click('#bpCancel').catch(() => {});
await page.setInputFiles('#bpFile', xlsxPath);
await page.waitForFunction(() => document.querySelector('#bpPrevNote').textContent.includes('استُعلم عنها سابقاً'));
const prevState = await page.$$eval('#bpPrevBody tr', (t) => Object.fromEntries(t.map((r) => [r.children[3].textContent, r.children[4].textContent])));
check(prevState[ids[0]].includes('مؤمَّن') && prevState[ids[0]].includes('استُعلم سابقاً') && prevState[ids[1]].includes('بدون تأمين') && prevState[ids[1]].includes('استُعلم سابقاً'),
  're-upload: numbers answered before show «استُعلم سابقاً» with their answer');
check(prevState[ids[2]].includes('بالانتظار'), 're-upload: a number that only had an error (timeout) is still waiting');
const pfCounts = await page.$$eval('#bpPrevFilter [data-pf]', (b) => Object.fromEntries(b.map((x) => [x.dataset.pf, x.textContent])));
check(pfCounts.done.includes('(2)') && pfCounts.pending.includes('(1)') && pfCounts.insured.includes('(1)') && pfCounts.none.includes('(1)'), 'preview filter counts: processed 2, waiting 1, insured 1, no insurance 1');
await page.click('#bpPrevFilter [data-pf="pending"]');
check(JSON.stringify(await page.$$eval('#bpPrevBody tr', (t) => t.map((r) => r.children[3].textContent))) === JSON.stringify([ids[2]]), '«بالانتظار» lists only who has not been processed');
await page.click('#bpPrevFilter [data-pf="insured"]');
check(JSON.stringify(await page.$$eval('#bpPrevBody tr', (t) => t.map((r) => r.children[3].textContent))) === JSON.stringify([ids[0]]), '«مع تأمين» lists only the insured');
await page.click('#bpPrevFilter [data-pf="all"]');
// results: filter and the two exports
await page.waitForSelector('#bpResults:not([hidden]) #bpFilter [data-f="insured"]');
const [d1] = await Promise.all([page.waitForEvent('download'), page.click('#bpExportIns')]);
const e1 = XLSX.utils.sheet_to_json((XLSX.read(require('node:fs').readFileSync(await d1.path()))).Sheets['النتائج']);
check(e1.length === 1 && String(e1[0]['رقم الهوية']) === ids[0] && e1[0]['التأمين'] === 'مؤمَّن' && e1[0]['رقم المشترك'] === 'B-' + ids[0] && e1[0]['المصدر'] === 'استُعلم سابقاً',
  '«تصدير من لديهم تأمين» exports only the insured, with every field');
await page.click('#bpFilter [data-f="none"]');
check((await page.$$eval('#bpTable tbody tr', (t) => t.length)) === 1 && (await page.textContent('#bpTable')).includes('بدون تأمين'), 'results filter «بدون تأمين»');
const [d2] = await Promise.all([page.waitForEvent('download'), page.click('#bpExport')]);
const e2 = XLSX.utils.sheet_to_json((XLSX.read(require('node:fs').readFileSync(await d2.path()))).Sheets['النتائج']);
check(e2.length === 1 && String(e2[0]['رقم الهوية']) === ids[1], '«تصدير Excel (المعروض)» follows the chosen filter');
await page.click('#bpFilter [data-f="all"]');
// «إعادة المعالجة» puts a processed number back; the queue sends only who is waiting
await page.evaluate((id) => [...document.querySelectorAll('#bpPrevBody tr')].find((r) => r.children[3].textContent === id).querySelector('.bp-again').click(), ids[1]);
check((await page.$$eval('#bpPrevBody tr', (t) => t.map((r) => r.children[4].textContent))).filter((x) => x.includes('بالانتظار')).length === 2, '«إعادة المعالجة» puts the number back in the queue');
const j0 = await page.evaluate(() => window.__worker.jobs.length);
await page.click('#bpStart');
await page.waitForFunction((n) => window.__worker.jobs.length > n, j0);
check((await page.evaluate(() => window.__worker.jobs.at(-1))) === ids[1], 'the run skips numbers answered before and starts with the first one waiting');
await page.click('#bpPause');
// «ابدأ من الصف رقم»
await page.click('#bpCancel').catch(() => {});
await page.setInputFiles('#bpFile', out + '/titled.xlsx');
await page.waitForSelector('#bpPrevBody tr');
await page.waitForFunction(() => !document.querySelector('#bpPrevNote').textContent.includes('جاري'));
await page.evaluate(() => [...document.querySelectorAll('#bpPrevBody .bp-again')].forEach((b) => b.click())); // the earlier run answered some of these
await page.fill('#bpFromRow', '5'); await page.click('#bpFromRowBtn');
const st5 = await page.$$eval('#bpPrevBody tr', (t) => t.map((r) => r.querySelector('.cq-rowno').textContent + ':' + (r.querySelector('.cq-s-excluded') ? 'x' : '-')));
check(JSON.stringify(st5) === JSON.stringify(['4:x', '5:-', '6:-']) && (await page.textContent('#bpPrevNote')).includes('من الصف 5'), '«ابدأ من الصف رقم 5»: rows before 5 are set aside');
await page.fill('#bpFromRow', '99'); await page.click('#bpFromRowBtn');
check((await page.textContent('#bpPrevNote')).includes('لا يوجد رقم بانتظار'), 'a row number past the file is refused with a message');
// «استعلم الآن» on one row: that number goes first; during the run «اجعله التالي» puts one right after the current
const rowBtn = (row, sel) => page.evaluate(([row, sel]) => { const tr = [...document.querySelectorAll('#bpPrevBody tr')].find((r) => r.querySelector('.cq-rowno').textContent === row); const b = tr && tr.querySelector(sel); if (b) b.click(); return b ? b.textContent : ''; }, [row, sel]);
await page.evaluate(() => [...document.querySelectorAll('#bpPrevBody .cq-back')].forEach((b) => b.click())); // row 4 back in the queue
const jn = await page.evaluate(() => window.__worker.jobs.length);
check((await rowBtn('6', '.cq-pick')) === 'استعلم الآن', 'each waiting row has «استعلم الآن»');
await page.waitForFunction((n) => window.__worker.jobs.length > n, jn);
check((await page.evaluate(() => window.__worker.jobs.at(-1))) === '3000000603', '«استعلم الآن» starts the run with that number (row 6 before rows 4 and 5)');
check((await rowBtn('5', '.cq-pick')) === 'اجعله التالي', 'during the run the button reads «اجعله التالي»');
check((await page.textContent('#bpPrevBody')).includes('التالي'), 'the chosen number is marked «التالي»');
await page.evaluate(() => window.__worker.solve('ok'));
await page.waitForFunction((n) => window.__worker.jobs.length > n + 1, jn);
check((await page.evaluate(() => window.__worker.jobs.at(-1))) === '3000000602', '… and it is processed right after the current one (row 5 before row 4)');
await page.click('#bpPause');
// an «error» answer lands under «أخطاء», whatever shape it comes in
const kinds = await page.evaluate(() => { const k = (st, r, e) => window.CQShared.rowModel(st, r, e).kind; return {
  errText: k('success', 'Error: Service unavailable'), errWord: k('success', 'error'), errAr: k('success', 'حدث خطأ أثناء جلب البيانات'), errPipe: k('success', 'Status | Failed'),
  chi: k('success', ['الجنس', 'Male / ذكر', 'رقم المشترك', 'X-1', 'اسم شركة التأمين', 'شركة اختبار']. join('\n')),
  none: k('success', 'ليس لديك تأمين صحي او تم ادخال رقم هوية/ اقامة خاطئ'), noneFailed: k('failed', '', 'ليس لديك تأمين صحي') }; });
check(kinds.errText === 'error' && kinds.errWord === 'error' && kinds.errAr === 'error' && kinds.errPipe === 'error', 'a result that is an error message («Error: …», «error», «حدث خطأ», «Status | Failed») counts as «خطأ»');
check(kinds.chi === 'insured' && kinds.none === 'none' && kinds.noneFailed === 'none', '… while real answers stay «مؤمَّن» / «بدون تأمين»');
const eids = [makeId(1, 801), makeId(1, 802), makeId(1, 803)];
const wbE = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wbE, XLSX.utils.aoa_to_sheet([['الاسم', 'رقم الهوية'], ['E1', eids[0]], ['E2', eids[1]], ['E3', eids[2]]]), 'Sheet1');
XLSX.writeFile(wbE, out + '/errs.xlsx');
await page.click('#bpCancel').catch(() => {});
await page.setInputFiles('#bpFile', out + '/errs.xlsx');
await page.waitForFunction(() => !document.querySelector('#bpStart').disabled);
const je = await page.evaluate(() => window.__worker.jobs.length);
await page.click('#bpStart');
await page.waitForFunction((n) => window.__worker.jobs.length === n + 1, je);
await page.evaluate(() => window.__worker.solve('ok', { result: 'Error: Service unavailable' }));
await page.waitForFunction((n) => window.__worker.jobs.length === n + 2, je);
await page.evaluate(() => window.__worker.solve('ok', { error: 'Request failed' })); // a result and an error together
await page.waitForFunction((n) => window.__worker.jobs.length === n + 3, je);
await page.evaluate(() => window.__worker.solve('ok', { status: 'error' }));
await page.waitForFunction(() => document.querySelector('#bpNowTitle').textContent.includes('اكتملت'));
const ec = await page.$$eval('#bpCounts .bp-count', (c) => Object.fromEntries(c.map((x) => [x.dataset.k, x.querySelector('b').textContent])));
await page.click('#bpFilter [data-f="error"]');
const errRows = await page.$$eval('#bpTable tbody tr', (t) => t.map((r) => r.querySelector('.cq-idv').textContent));
check(ec.errors === '3' && ec.done === '0' && JSON.stringify(errRows) === JSON.stringify(eids), 'error text, a result sent with an error, and status "error" all land under «أخطاء» (3 errors, 0 completed)');
check(!(await page.textContent('#bpTable')).includes('مؤمَّن') && (await page.textContent('#bpFilter [data-f="insured"]')).includes('(0)'), 'none of them is shown as «مؤمَّن»');
check(await page.isVisible('#bpRetry'), '«إعادة محاولة الأخطاء» is offered for them');
await page.click('#bpFilter [data-f="all"]');
// the shared history is on this page too
check(await page.isVisible('#v-batch #cqHist') && (await page.textContent('#v-batch #cqHist')).includes('سجل الاستعلامات السابقة'), '«سجل الاستعلامات السابقة» shows on the batch page');
await page.click('#nav [data-view="cq"]');
check(await page.isVisible('#v-cq #cqHist'), '… and is back on the CAPTCHA page when it is opened');

await browser.close();
console.log(errors.length ? 'errors: ' + JSON.stringify(errors, null, 1) : 'errors: none');
process.exit(errors.length ? 1 : 0);
