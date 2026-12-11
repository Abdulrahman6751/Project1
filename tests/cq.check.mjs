// Browser check of «استعلام بالجلسات» (not part of `npm test`):  node tests/cq.check.mjs <outdir>
// The lookup service is replaced by a TEST-ONLY mock (page.route): it returns a fixed image and checks the
// typed text against a fixture value. No real service, CAPTCHA or ID data is involved.
import { readFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const XLSX = require('xlsx-js-style');
const C = require('../js/chi-core.js');

const out = process.argv[2] || '/tmp/cq-check';
mkdirSync(out, { recursive: true });
const errors = [];
const check = (ok, msg) => { console.log((ok ? 'ok   ' : 'FAIL ') + msg); if (!ok) errors.push('FAIL: ' + msg); };
const makeId = (first, body) => { const b = String(first) + String(body).padStart(8, '0'); for (let d = 0; d <= 9; d++) if (C.checksumOk(b + d)) return b + d; };
const ids = [makeId(1, 501), makeId(2, 502), makeId(2, 503), makeId(1, 504)];

// roster: header named exactly "رقم الهوية", a duplicate row and one empty number
const ws = XLSX.utils.aoa_to_sheet([['الاسم', 'رقم الهوية'], ['A', ids[0]], ['B', ids[1]], ['B', ids[1]], ['C', ids[2]], ['D', ids[3]], ['E', '']]);
const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
const xlsxPath = out + '/ids.xlsx';
XLSX.writeFile(wb, xlsxPath);

// 1×1 PNG as the "captcha"
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
const BASE = 'https://cq-mock.test';
const sessions = {}; let n = 0; const seen = { start: [], finish: [] };
let downMode = false;

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1400, height: 1000 }, acceptDownloads: true });
const page = await ctx.newPage();
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
await page.route(BASE + '/**', async (route) => {
  const req = route.request();
  const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type', 'content-type': 'application/json' };
  if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
  if (downMode) return route.abort('connectionrefused');
  const body = JSON.parse(req.postData() || '{}');
  if (req.url().endsWith('/start-query')) {
    seen.start.push(body.id_number);
    if (body.id_number === ids[3]) return route.fulfill({ status: 200, headers, body: JSON.stringify({ error: 'الخدمة رفضت الرقم' }) });
    const sid = 's' + (++n); sessions[sid] = body.id_number;
    return route.fulfill({ status: 200, headers, body: JSON.stringify({ session_id: sid, captcha_b64: PNG }) });
  }
  if (req.url().endsWith('/finish-query')) {
    seen.finish.push(body);
    const id = sessions[body.session_id];
    if (body.captcha_text !== 'ok123') return route.fulfill({ status: 200, headers, body: JSON.stringify({ error: 'رمز التحقق غير صحيح' }) });
    return route.fulfill({ status: 200, headers, body: JSON.stringify({ result: 'RESULT-FOR-' + id }) });
  }
  return route.fulfill({ status: 404, headers, body: '{}' });
});

await page.goto('file://' + new URL('../dist/index.html', import.meta.url).pathname);
await page.click('#nav [data-view="cq"]');
check(await page.isVisible('#v-cq'), 'session lookup page opens from the sidebar');
await page.fill('#cqUrl', BASE);
await page.setInputFiles('#cqFile', xlsxPath);
await page.waitForSelector('#cqPreview:not([hidden]) #cqStart');
const prev = await page.textContent('#cqPreview');
check(prev.includes('4 رقماً فريداً') && prev.includes('1 لا يُستعلم عنه'), 'preview: 4 unique numbers, the empty one listed as not queried');
check(prev.includes('رقم الهوية'), 'preview names the «رقم الهوية» column');
check(await page.isDisabled('#cqStart'), 'start is disabled until the data-protection acknowledgment is ticked');
await page.check('#cqAgree');
check(!(await page.isDisabled('#cqStart')), 'start enabled after the acknowledgment');
await page.screenshot({ path: out + '/1-preview.png', fullPage: true });

await page.click('#cqStart');
// 1st number: correct answer
await page.waitForSelector('#cqImg:not([hidden])');
check((await page.getAttribute('#cqImg', 'src')).startsWith('data:image/png;base64,'), 'captcha image shown from captcha_b64');
check((await page.textContent('#cqNow')) === ids[0] + ' — A', 'current number and name shown');
await page.screenshot({ path: out + '/2-captcha.png', fullPage: true });
await page.fill('#cqAnswer', 'ok123'); await page.press('#cqAnswer', 'Enter');
// 2nd number: wrong answer → error, moves on
await page.waitForFunction((id) => document.querySelector('#cqNow').textContent.includes(id), ids[1]);
await page.waitForSelector('#cqImg:not([hidden])');
await page.fill('#cqAnswer', 'nope'); await page.click('#cqSend');
// 3rd number: skip
await page.waitForFunction((id) => document.querySelector('#cqNow').textContent.includes(id), ids[2]);
await page.waitForSelector('#cqImg:not([hidden])');
await page.click('#cqSkip');
// 4th number: service error on start → finish
await page.waitForFunction(() => document.querySelector('#cqNowTitle').textContent.includes('اكتمل'));
const tbl = await page.textContent('#cqTable');
check(tbl.includes('RESULT-FOR-' + ids[0]), 'result saved for the solved number');
check(tbl.includes('رمز التحقق غير صحيح'), 'wrong-answer error shown and the run moved on');
check(tbl.includes('تخطاه المستخدم'), 'skipped number recorded');
check(tbl.includes('الخدمة رفضت الرقم'), 'start-query error shown and the run moved on');
check(seen.start.length === 4 && !seen.start.includes(''), 'one start-query per valid number; the empty number is never sent');
check(seen.finish.every((b) => b.session_id && 'captcha_text' in b), 'finish-query sends session_id and captcha_text');
check((await page.textContent('#cqProgTxt')).includes('4 / 4'), 'progress shows 4 / 4');
check(await page.isVisible('#cqRetry'), 'retry-errors button offered');
await page.screenshot({ path: out + '/3-done.png', fullPage: true });

// export
const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#cqExport')]);
const xp = out + '/export.xlsx'; await dl.saveAs(xp);
const rows = XLSX.utils.sheet_to_json(XLSX.readFile(xp).Sheets['النتائج']);
check(rows.length === 5 && Object.keys(rows[0]).includes('رقم الهوية') && Object.keys(rows[0]).includes('النتيجة') && Object.keys(rows[0]).includes('الخطأ'), 'export has every number with ID / result / error columns');
check(rows.find((r) => String(r['رقم الهوية']) === ids[0])['النتيجة'] === 'RESULT-FOR-' + ids[0], 'export carries the result');

// service down → pauses after 3 connection errors instead of failing everything
downMode = true;
await page.click('#cqRetry');
await page.waitForFunction(() => document.querySelector('#cqRunMsg').textContent.includes('أخطاء اتصال متتالية'), null, { timeout: 20000 });
check((await page.textContent('#cqPause')).includes('متابعة'), 'connection failures pause the run (resume button shown)');

console.log('errors:', errors.length ? errors : 'none');
await browser.close();
process.exit(errors.length ? 1 : 0);
