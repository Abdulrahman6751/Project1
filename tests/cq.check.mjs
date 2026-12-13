// Browser check of «استعلام بالجلسات» (not part of `npm test`):  node tests/cq.check.mjs <outdir>
// The lookup service is replaced by a TEST-ONLY mock (page.route): it returns a fixed image and checks the
// typed text against a fixture value. Supabase (auth + insurance_results) is mocked the same way.
// No real service, CAPTCHA, database or ID data is involved.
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
const SB = 'https://eqtsihgozsuhbmhcpubh.supabase.co';
const PNG2 = PNG.replace('AAAAC0lEQVR42mNk', 'AAAAC0lEQVR42mNl'); // a "different" image for the wrong-answer reply
const dbRows = [{ id_number: '1999999990', status: 'success', result: 'OLDER-RESULT', error: null, created_at: '2026-12-01T08:00:00Z' }];
let dbDown = false, isStaff = false, lastLoginEmail = '';
const b64u = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = b64u({ alg: 'HS256', typ: 'JWT' }) + '.' + b64u({ sub: 'u1', role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 }) + '.sig';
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
    if (body.captcha_text === 'fatal') return route.fulfill({ status: 200, headers, body: JSON.stringify({ error: 'انتهت الجلسة' }) });
    if (body.captcha_text !== 'ok123') return route.fulfill({ status: 400, headers, body: JSON.stringify({ error: 'رمز خاطئ', captcha_b64: PNG2 }) });
    return route.fulfill({ status: 200, headers, body: JSON.stringify({ result: 'RESULT-FOR-' + id }) });
  }
  return route.fulfill({ status: 404, headers, body: '{}' });
});

await page.route(SB + '/**', async (route) => {
  const req = route.request(), url = new URL(req.url());
  const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'content-type': 'application/json' };
  if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
  if (url.pathname === '/auth/v1/token') {
    const b = JSON.parse(req.postData() || '{}');
    lastLoginEmail = b.email;
    if (b.password !== 'pw-test') return route.fulfill({ status: 400, headers, body: JSON.stringify({ error: 'invalid_grant', error_description: 'Invalid login credentials', msg: 'Invalid login credentials', code: 'invalid_credentials' }) });
    return route.fulfill({ status: 200, headers, body: JSON.stringify({ access_token: jwt, token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, refresh_token: 'r1', user: { id: 'u1', aud: 'authenticated', role: 'authenticated', email: b.email } }) });
  }
  if (url.pathname === '/auth/v1/logout') return route.fulfill({ status: 204, headers });
  if (url.pathname === '/rest/v1/rpc/is_staff') return route.fulfill({ status: 200, headers, body: JSON.stringify(isStaff) });
  if (url.pathname === '/rest/v1/insurance_results') {
    const auth = req.headers()['authorization'] || '';
    if (!auth.includes(jwt)) return route.fulfill({ status: 401, headers, body: JSON.stringify({ message: 'permission denied for table insurance_results' }) });
    if (req.method() === 'POST') {
      if (dbDown) return route.fulfill({ status: 503, headers, body: JSON.stringify({ message: 'service unavailable' }) });
      const row = Object.assign(JSON.parse(req.postData()), { created_at: new Date().toISOString() });
      dbRows.unshift(row);
      return route.fulfill({ status: 201, headers, body: JSON.stringify((req.headers()['accept'] || '').includes('pgrst.object') ? row : [row]) });
    }
    let rows = dbRows.slice();
    const like = url.searchParams.get('id_number');
    if (like) { const needle = like.replace(/^ilike\./, '').replace(/[%*]/g, ''); rows = rows.filter((r) => r.id_number.includes(needle)); }
    return route.fulfill({ status: 200, headers, body: JSON.stringify(rows) });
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
check((await page.textContent('#cqHistMsg')).includes('سجّل الدخول'), 'history asks to sign in first (nothing readable before login)');
await page.check('#cqAgree');
check(await page.isDisabled('#cqStart') && (await page.textContent('#cqStartHint')).includes('سجّل الدخول'), 'start is disabled until the employee signs in');
await page.fill('#cqEmail', 'staff@test.local'); await page.fill('#cqPass', 'wrong'); await page.click('#cqLoginBtn');
await page.waitForFunction(() => document.querySelector('#cqAuthMsg').textContent.includes('غير صحيحة'));
check(true, 'wrong password is reported');
// signed in but not on the staff list → clear message, start stays disabled, no history
await page.fill('#cqPass', 'pw-test'); await page.click('#cqLoginBtn');
await page.waitForSelector('#cqWho:not([hidden])');
await page.waitForFunction(() => document.querySelector('#cqAuthMsg').textContent.includes('غير مفعّل'));
check(await page.isDisabled('#cqStart') && (await page.textContent('#cqStartHint')).includes('غير مفعّل'), 'an account not on the staff list cannot start and is told why');
check(!(await page.textContent('#cqHistTable')).includes('OLDER-RESULT'), 'an account not on the staff list sees no history');
await page.click('#cqLogout');
await page.waitForSelector('#cqLogin:not([hidden])');
isStaff = true;
await page.fill('#cqEmail', 'TestUser'); await page.fill('#cqPass', 'pw-test'); await page.click('#cqLoginBtn');
await page.waitForSelector('#cqWho:not([hidden])');
check(lastLoginEmail === 'testuser@staff.local' && (await page.textContent('#cqWhoEmail')) === 'testuser', 'sign-in with a username (no email): sent as username@staff.local, shown as the username');
await page.waitForFunction(() => document.querySelector('#cqHistTable').textContent.includes('OLDER-RESULT'));
check(true, 'after sign-in the history shows earlier lookups from the database');
await page.uncheck('#cqAgree');
check(await page.isDisabled('#cqStart'), 'start is disabled until the data-protection acknowledgment is ticked');
await page.check('#cqAgree');
check(!(await page.isDisabled('#cqStart')), 'start enabled after sign-in and the acknowledgment');
await page.screenshot({ path: out + '/1-preview.png', fullPage: true });

await page.click('#cqStart');
// 1st number: correct answer
await page.waitForSelector('#cqImg:not([hidden])');
check((await page.getAttribute('#cqImg', 'src')).startsWith('data:image/png;base64,'), 'captcha image shown from captcha_b64');
check((await page.textContent('#cqNow')) === ids[0] + ' — A', 'current number and name shown');
await page.screenshot({ path: out + '/2-captcha.png', fullPage: true });
await page.fill('#cqAnswer', 'ok123'); await page.press('#cqAnswer', 'Enter');
// 2nd number: two wrong answers → new image each time, SAME number, no error; then the right one
await page.waitForFunction((id) => document.querySelector('#cqNow').textContent.includes(id), ids[1]);
await page.waitForSelector('#cqImg:not([hidden])');
check(!(await page.isHidden('#cqLast')) && (await page.textContent('#cqLastBody')) === 'RESULT-FOR-' + ids[0] && (await page.textContent('#cqLastId')).includes(ids[0]),
  'the result of the number just finished is shown to the employee while the next one runs');
await page.waitForSelector('#cqLastSave .cq-sv-saved');
check(true, 'the shown result is marked «محفوظ» once saved');
const startsBefore = seen.start.length;
for (const attempt of [2, 3]) {
  await page.fill('#cqAnswer', 'nope'); await page.click('#cqSend');
  await page.waitForFunction((n) => document.querySelector('#cqRunMsg').textContent.includes('المحاولة ' + n), attempt);
  check((await page.getAttribute('#cqImg', 'src')).includes('AAAAC0lEQVR42mNl') && (await page.textContent('#cqNow')).includes(ids[1]) && !(await page.isHidden('#cqForm')),
    `wrong answer #${attempt - 1}: the new image is shown for the same number`);
  check((await page.inputValue('#cqAnswer')) === '', `wrong answer #${attempt - 1}: the input is emptied for the new code`);
  if (attempt === 3) await page.locator('#cqRun').screenshot({ path: out + '/2b-wrong-code.png' });
}
check(seen.start.length === startsBefore, 'a wrong answer does not start a new query');
check(!(await page.textContent('#cqTable')).includes('رمز خاطئ'), 'a wrong answer is not recorded as an error');
await page.fill('#cqAnswer', 'ok123'); await page.click('#cqSend');
// 3rd number: a final error from finish-query (no new image) → recorded and saved, moves on
await page.waitForFunction((id) => document.querySelector('#cqNow').textContent.includes(id), ids[2]);
await page.waitForSelector('#cqImg:not([hidden])');
await page.fill('#cqAnswer', 'fatal'); await page.click('#cqSend');
// 4th number: service error on start → finish
await page.waitForFunction(() => document.querySelector('#cqNowTitle').textContent.includes('اكتمل'));
const tbl = await page.textContent('#cqTable');
check(tbl.includes('RESULT-FOR-' + ids[0]), 'result saved for the solved number');
check(tbl.includes('RESULT-FOR-' + ids[1]), 'the number with wrong answers got its real result');
check(tbl.includes('انتهت الجلسة'), 'a final finish-query error is recorded and the run moved on');
check((await page.$eval('#cqLast', (e) => e.className)).includes('bad') && (await page.textContent('#cqLastBody')) === 'الخدمة رفضت الرقم', 'a final error is shown in the last-result box (red)');
check(tbl.includes('الخدمة رفضت الرقم'), 'start-query error shown and the run moved on');
await page.waitForFunction(() => !document.querySelector('#cqTable').textContent.includes('جارٍ الحفظ'));
const saved = dbRows.filter((r) => ids.includes(r.id_number));
check(saved.length === 4 && saved.filter((r) => r.status === 'success').length === 2 && saved.filter((r) => r.status === 'failed').length === 2,
  'every final result (2 successes, 2 errors) was saved to insurance_results');
check(saved.find((r) => r.id_number === ids[0]).result === 'RESULT-FOR-' + ids[0] && saved.find((r) => r.id_number === ids[2]).error === 'انتهت الجلسة', 'saved rows carry result / error');
check(!dbRows.some((r) => r.error === 'رمز خاطئ'), 'wrong answers are never saved');
check((await page.$$eval('#cqTable .cq-sv-saved', (e) => e.length)) === 4, 'each finished row is marked «محفوظ»');
check((await page.textContent('#cqHistTable')).includes('RESULT-FOR-' + ids[0]), 'history shows the new results at once');
// history search
await page.fill('#cqHistQ', ids[0]);
await page.waitForFunction((id) => { const t = document.querySelector('#cqHistTable').textContent; return t.includes(id) && !t.includes('OLDER-RESULT'); }, ids[0]);
check(true, 'history search by ID number');
await page.fill('#cqHistQ', '');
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

// database down: the result is kept on the page, marked «لم يُحفظ», and «إعادة الحفظ» sends it later
dbDown = true;
await page.click('#cqRetry');
await page.waitForSelector('#cqImg:not([hidden])');
await page.fill('#cqAnswer', 'ok123'); await page.click('#cqSend');
await page.waitForSelector('#cqTable .cq-sv-unsaved');
check(await page.isVisible('#cqResave'), 'a failed save is marked and «إعادة الحفظ» is offered');
await page.waitForFunction(() => document.querySelector('#cqNowTitle').textContent.includes('اكتمل'));
await page.waitForFunction(() => !document.querySelector('#cqTable').textContent.includes('جارٍ الحفظ'));
check((await page.textContent('#cqRunMsg')).includes('تعذّر حفظ'), 'the finish message says some results were not saved');
dbDown = false;
await page.click('#cqResave');
await page.waitForFunction(() => !document.querySelector('#cqTable .cq-sv-unsaved'));
check(true, '«إعادة الحفظ» saves it once the database is back');

// service down → pauses after 3 connection errors instead of failing everything
downMode = true;
await page.setInputFiles('#cqFile', xlsxPath);
await page.waitForSelector('#cqPreview #cqStart:not([disabled])');
await page.click('#cqStart');
await page.waitForFunction(() => document.querySelector('#cqRunMsg').textContent.includes('أخطاء اتصال متتالية'), null, { timeout: 20000 });
check((await page.textContent('#cqPause')).includes('متابعة'), 'connection failures pause the run (resume button shown)');

console.log('errors:', errors.length ? errors : 'none');
await browser.close();
process.exit(errors.length ? 1 : 0);
