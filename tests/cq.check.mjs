// Browser check of «التحقق من التأمين الصحي (كابتشا)» (not part of `npm test`):  node tests/cq.check.mjs <outdir>
// The CHI Helper extension is replaced by a TEST-ONLY fake injected into the page: it answers the page's
// window.postMessage calls with a fixed image and checks the typed text against a fixture value.
// Supabase (auth + insurance_results) is mocked with page.route. No real extension, CAPTCHA, database or ID data.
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
const SB = 'https://eqtsihgozsuhbmhcpubh.supabase.co';
const PNG2 = PNG.replace('AAAAC0lEQVR42mNk', 'AAAAC0lEQVR42mNl'); // a "different" image for the wrong-answer reply
const dbRows = [{ id: 'row-older', id_number: '1999999990', status: 'success', result: 'OLDER-RESULT', error: null, created_at: '2026-12-01T08:00:00Z', created_by: 'someone-else' }];
let rowSeq = 0;
let dbDown = false, isStaff = false, isAdmin = false, lastLoginEmail = '';
const rpcCalls = [];
const actLog = []; // admin_log as the triggers would write it
const settings = { wait_seconds: 120, staff_can_hide: true, prev_days: 30, expiry_days: 30 }; // public.app_settings
const staffList = [{ user_id: 'u1', username: 'testuser', note: '', is_admin: true, added_at: '2026-01-01T00:00:00Z', last_sign_in_at: null }];
const b64u = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = b64u({ alg: 'HS256', typ: 'JWT' }) + '.' + b64u({ sub: 'u1', role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 }) + '.sig';
// fake extension (runs in the page before the app): same message names and same-window posting as the real one
const FAKE_EXT = ({ png, png2, rejectId, htmlId, chiId, realTimeouts }) => {
  if (!realTimeouts) window.CQ_EXT_TIMEOUTS = { captcha: 1500, result: 1500 };
  const X = window.__ext = { mode: 'ok', delay: 20, seen: { start: [], submit: [] }, current: null };
  window.addEventListener('message', (ev) => {
    if (ev.source !== window) return;
    const d = ev.data || {};
    const reply = (m) => setTimeout(() => window.postMessage(m, '*'), X.delay);
    if (d.type === 'START_QUERY_FROM_UI') {
      X.seen.start.push(d.idNumber); X.current = d.idNumber;
      if (X.mode === 'silent') return;
      if (X.mode === 'hang') return reply({ type: 'CAPTCHA_READY_TO_UI', b64: png });
      if (X.mode === 'auto') { // the extension works on its own: processing notice, then the final result
        const id = d.idNumber;
        setTimeout(() => window.postMessage({ type: 'EXTENSION_PROCESSING_TO_UI' }, '*'), X.delay);
        return setTimeout(() => window.postMessage(id === rejectId ? { type: 'RESULT_READY_TO_UI', error: 'لا يوجد تأمين' }
          : { type: 'RESULT_READY_TO_UI', result: ['البيانات الشخصية', 'الجنس', 'Male / ذكر', 'رقم المشترك', 'AUTO-' + id].join('\n') }, '*'), X.delay * 2);
      }
      if (d.idNumber === rejectId) return reply({ type: 'RESULT_READY_TO_UI', error: 'الخدمة رفضت الرقم' });
      reply({ type: 'CAPTCHA_READY_TO_UI', b64: png });
    } else if (d.type === 'SUBMIT_CAPTCHA_FROM_UI') {
      X.seen.submit.push(d.text);
      if (X.mode === 'silent') return;
      if (X.mode === 'hang') return setTimeout(() => window.postMessage({ type: 'EXTENSION_PROCESSING_TO_UI' }, '*'), 1000); // slow site: processing, then nothing
      if (d.text === 'fatal') return reply({ type: 'RESULT_READY_TO_UI', error: 'انتهت الجلسة' });
      if (d.text === 'nope2') { // variant: the wrong code comes as a result first, the new image in a second message
        reply({ type: 'RESULT_READY_TO_UI', error: 'رمز خاطئ' });
        return setTimeout(() => window.postMessage({ type: 'CAPTCHA_READY_TO_UI', b64: png2 }, '*'), X.delay + 150);
      }
      if (d.text !== 'ok123') return reply({ type: 'CAPTCHA_READY_TO_UI', b64: png2, error: 'رمز خاطئ' });
      // synthetic results: CHI-style «label» / «value» lines, a «no insurance» HTML message, and an HTML table
      // same layout as the CHI page: the company name takes two value lines (Arabic, then English)
      const chi = ['البيانات الشخصية', 'رقم بطاقة الأحوال / الإقامة', X.current, 'الجنس', 'Male / ذكر', 'نوع المشترك', 'مشترك أساسي / Main',
        'رقم المشترك', 'TEST-0001', 'بيانات التغطية', 'اسم شركة التأمين', 'شركة اختبار التعاونية', 'Test Cooperative Insurance Co',
        'الشبكة الطبية', 'NET-9', 'رقم بوليصة التأمين', 'POL-123', 'الفئة', 'C1', 'نسبة التحمل', '20 %', 'حدود التغطية', '75',
        'تاريخ الرفع', '2026-01-02', 'تاريخ انتهاء التأمين', '2027-01-01'].join('\n');
      reply({ type: 'RESULT_READY_TO_UI', result: X.current === chiId ? chi
        : X.current === htmlId ? '<div>ليس لديك تأمين صحي او تم ادخال رقم هوية/ اقامة خاطئ</div><img src=x onerror="window.__pwned=1"><script>window.__pwned=1</script>'
        : `<table><tr><th>شركة التأمين</th><td>TEST-INS</td></tr><tr><th>رقم الوثيقة</th><td>R-${X.current}</td></tr></table>` });
    }
  });
};
const ext = () => page.evaluate(() => window.__ext.seen);

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1400, height: 1000 }, acceptDownloads: true });
const page = await ctx.newPage();
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
page.on('dialog', (d) => d.accept());
await page.addInitScript(FAKE_EXT, { png: PNG, png2: PNG2, rejectId: ids[3], htmlId: ids[1], chiId: ids[0] });
await ctx.route(SB + '/**', async (route) => {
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
  if (url.pathname.startsWith('/rest/v1/rpc/')) {
    const fn = url.pathname.slice('/rest/v1/rpc/'.length), b = JSON.parse(req.postData() || '{}');
    rpcCalls.push({ fn, b });
    const ok = (v) => route.fulfill({ status: 200, headers, body: JSON.stringify(v) });
    const denied = () => route.fulfill({ status: 403, headers, body: JSON.stringify({ code: '42501', message: 'not allowed' }) });
    if (fn === 'is_admin') return ok(isAdmin);
    if (fn === 'hide_results' && !isAdmin && !settings.staff_can_hide) return route.fulfill({ status: 403, headers, body: JSON.stringify({ code: '42501', message: 'الحذف موقوف للموظفين من لوحة الإدارة' }) });
    if (fn === 'hide_results' || fn === 'restore_results') for (const id of b.p_ids) { const r = dbRows.find((x) => x.id === id); if (r) actLog.push({ at: new Date().toISOString(), username: 'testuser', action: fn === 'hide_results' ? 'hide' : 'restore', details: { id_number: r.id_number } }); }
    if (fn === 'hide_results') { let n = 0; for (const r of dbRows) if (b.p_ids.includes(r.id) && !r.hidden_at) { r.hidden_at = new Date().toISOString(); r.hidden_by = 'u1'; n++; } return ok(n); }
    if (!isAdmin) return denied();
    if (fn === 'restore_results') { let n = 0; for (const r of dbRows) if (b.p_ids.includes(r.id) && r.hidden_at) { r.hidden_at = null; r.hidden_by = null; n++; } return ok(n); }
    if (fn === 'admin_usernames') return ok(b.p_ids.map((id) => ({ user_id: id, username: id === 'u1' ? 'testuser' : 'other' })));
    if (fn === 'admin_list_staff') return ok(staffList);
    if (fn === 'admin_stats') return ok({ staff: staffList.length, admins: staffList.filter((u) => u.is_admin).length, records: dbRows.filter((r) => !r.hidden_at).length,
      success: dbRows.filter((r) => !r.hidden_at && r.status === 'success').length, failed: dbRows.filter((r) => !r.hidden_at && r.status !== 'success').length,
      hidden: dbRows.filter((r) => r.hidden_at).length, today: dbRows.length });
    if (fn === 'admin_activity') return ok(actLog.slice().reverse());
    if (fn === 'admin_staff_counts') return ok(staffList.map((u) => ({ user_id: u.user_id, username: u.username, today: u.user_id === 'u1' ? dbRows.length : 0, week: u.user_id === 'u1' ? dbRows.length : 0, total: u.user_id === 'u1' ? dbRows.length : 0, last_at: null })));
    if (fn === 'admin_save_settings') { actLog.push({ at: new Date().toISOString(), username: 'testuser', action: 'settings', details: { wait_seconds: b.p_wait_seconds, staff_can_hide: b.p_staff_can_hide, prev_days: b.p_prev_days, expiry_days: b.p_expiry_days } }); }
    if (fn === 'admin_save_settings') { Object.assign(settings, { wait_seconds: b.p_wait_seconds, staff_can_hide: b.p_staff_can_hide, prev_days: b.p_prev_days, expiry_days: b.p_expiry_days }); return ok(null); }
    if (fn === 'admin_create_staff') { staffList.push({ user_id: 'u' + (staffList.length + 1), username: b.p_username, note: b.p_note, is_admin: b.p_admin, added_at: new Date().toISOString(), last_sign_in_at: null }); return ok('new-id'); }
    return ok(null);
  }
  if (url.pathname === '/rest/v1/app_settings') return route.fulfill({ status: 200, headers, body: JSON.stringify(Object.assign({ id: 1 }, settings)) });
  if (url.pathname === '/rest/v1/insurance_results') {
    const auth = req.headers()['authorization'] || '';
    if (!auth.includes(jwt)) return route.fulfill({ status: 401, headers, body: JSON.stringify({ message: 'permission denied for table insurance_results' }) });
    if (req.method() === 'POST') {
      if (dbDown) return route.fulfill({ status: 503, headers, body: JSON.stringify({ message: 'service unavailable' }) });
      const row = Object.assign(JSON.parse(req.postData()), { id: 'row-' + (++rowSeq), created_at: new Date().toISOString(), created_by: 'u1' });
      dbRows.unshift(row);
      return route.fulfill({ status: 201, headers, body: JSON.stringify((req.headers()['accept'] || '').includes('pgrst.object') ? row : [row]) });
    }
    if (req.method() === 'DELETE') { // RLS: delete for good = admin only
      const want = (url.searchParams.get('id') || '').replace(/^in\.\(|\)$/g, '').split(',').map((x) => x.replace(/"/g, ''));
      const gone = isAdmin ? dbRows.filter((r) => want.includes(r.id)) : [];
      for (const g of gone) dbRows.splice(dbRows.indexOf(g), 1);
      return route.fulfill({ status: 200, headers, body: JSON.stringify(gone.map((g) => ({ id: g.id }))) });
    }
    let rows = dbRows.filter((r) => isAdmin || !r.hidden_at); // RLS: hidden records only for the admin
    const like = url.searchParams.get('id_number');
    if (like && like.startsWith('ilike.')) { const needle = like.replace(/^ilike\./, '').replace(/[%*]/g, ''); rows = rows.filter((r) => r.id_number.includes(needle)); }
    if (like && like.startsWith('in.')) { const set = like.slice(4, -1).split(',').map((x) => x.replace(/"/g, '')); rows = rows.filter((r) => set.includes(r.id_number)); }
    const stq = url.searchParams.get('status'); if (stq) rows = rows.filter((r) => r.status === stq.replace(/^eq\./, ''));
    for (const c of url.searchParams.getAll('created_at')) {
      if (c.startsWith('gte.')) rows = rows.filter((r) => r.created_at >= c.slice(4));
      else if (c.startsWith('lt.')) rows = rows.filter((r) => r.created_at < c.slice(3));
    }
    if ((url.searchParams.get('order') || '').includes('created_at.asc')) rows = rows.slice().sort((x, y) => (x.created_at < y.created_at ? -1 : 1));
    return route.fulfill({ status: 200, headers, body: JSON.stringify(rows) });
  }
  return route.fulfill({ status: 404, headers, body: '{}' });
});

await page.goto('file://' + new URL('../dist/index.html', import.meta.url).pathname);
await page.click('#nav [data-view="cq"]');
check(await page.isVisible('#v-cq'), 'session lookup page opens from the sidebar');
check((await page.textContent('#nav [data-view="cq"]')).includes('التحقق من التأمين الصحي (كابتشا)') && (await page.textContent('#v-cq h1')).includes('التحقق من التأمين الصحي (كابتشا)'), 'the page is named «التحقق من التأمين الصحي (كابتشا)»');
check(!(await page.$('#cqAgree')) && !(await page.$('.cq-consent')), 'no data-protection acknowledgment box');
check(!(await page.$('.cq-ext-banner')) && !(await page.textContent('#v-cq')).includes('يجب تثبيت إضافة'), 'no «يجب تثبيت الإضافة» banner');
await page.setInputFiles('#cqFile', xlsxPath);
await page.waitForSelector('#cqPreview:not([hidden]) #cqStart');
const prev = await page.textContent('#cqPreview');
check(prev.includes('4 رقماً فريداً') && prev.includes('1 لا يُستعلم عنه'), 'preview: 4 unique numbers, the empty one listed as not queried');
check(prev.includes('رقم الهوية'), 'preview names the «رقم الهوية» column');
check((await page.textContent('#cqHistMsg')).includes('سجّل الدخول'), 'history asks to sign in first (nothing readable before login)');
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
check(!(await page.isDisabled('#cqStart')), 'start enabled after sign-in (no acknowledgment needed)');
await page.screenshot({ path: out + '/1-preview.png', fullPage: true });

await page.click('#cqStart');
// 1st number: correct answer
await page.waitForSelector('#cqImg:not([hidden])');
check((await page.getAttribute('#cqImg', 'src')) === 'data:image/png;base64,' + PNG, 'raw b64 from CAPTCHA_READY_TO_UI is shown as data:image/png;base64,+b64 (prefix added once)');
check((await ext()).start[0] === ids[0], 'START_QUERY_FROM_UI carries idNumber');
check((await page.textContent('#cqExtState')).includes('تعمل'), 'extension status turns to «تعمل» after its first reply');
check((await page.textContent('#cqNow')) === ids[0] + ' — A', 'current number and name shown');
await page.screenshot({ path: out + '/2-captcha.png', fullPage: true });
// a forged result from an embedded frame must be ignored (only this window's own messages count)
await page.evaluate(() => { window.__ext.delay = 700; });
await page.fill('#cqAnswer', 'ok123'); await page.press('#cqAnswer', 'Enter');
await page.evaluate(() => { window.__forged = 0; window.addEventListener('message', (e) => { if (e.data && e.data.result === 'FORGED') window.__forged++; }); });
await page.evaluate(() => { const f = document.createElement('iframe'); f.srcdoc = '<script>parent.postMessage({ type: "RESULT_READY_TO_UI", result: "FORGED" }, "*")<\/script>'; document.body.append(f); });
await page.waitForTimeout(250);
check((await page.evaluate(() => window.__forged)) === 1 && !(await page.textContent('#cqTable')).includes('FORGED') && (await page.textContent('#cqNow')).includes(ids[0]), 'a RESULT_READY_TO_UI posted from another frame arrives but is ignored');
await page.evaluate(() => { window.__ext.delay = 20; });
check((await ext()).submit[0] === 'ok123', 'SUBMIT_CAPTCHA_FROM_UI carries the typed text');
// 2nd number: two wrong answers → new image each time, SAME number, no error; then the right one
await page.waitForFunction((id) => document.querySelector('#cqNow').textContent.includes(id), ids[1]);
await page.waitForSelector('#cqImg:not([hidden])');
const lastTxt = await page.textContent('#cqLastBody');
check(!(await page.isHidden('#cqLast')) && lastTxt.includes('الجنس') && lastTxt.includes('TEST-0001') && (await page.textContent('#cqLastId')).includes(ids[0]) && (await page.$('#cqLastBody.cq-fields')),
  'the result of the number just finished is shown to the employee (as label / value fields) while the next one runs');
await page.waitForSelector('#cqLastSave .cq-sv-saved');
check(true, 'the shown result is marked «محفوظ» once saved');
const startsBefore = (await ext()).start.length;
for (const attempt of [2, 3]) {
  await page.fill('#cqAnswer', attempt === 2 ? 'nope' : 'nope2'); await page.click('#cqSend');
  await page.waitForFunction((n) => document.querySelector('#cqRunMsg').textContent.includes('المحاولة ' + n), attempt);
  check((await page.getAttribute('#cqImg', 'src')).includes('AAAAC0lEQVR42mNl') && (await page.textContent('#cqNow')).includes(ids[1]) && !(await page.isHidden('#cqForm')),
    `wrong answer #${attempt - 1}: the new image is shown for the same number`);
  check((await page.inputValue('#cqAnswer')) === '', `wrong answer #${attempt - 1}: the input is emptied for the new code`);
  if (attempt === 3) await page.locator('#cqRun').screenshot({ path: out + '/2b-wrong-code.png' });
}
check((await ext()).start.length === startsBefore, 'a wrong answer does not start a new query');
check(!(await page.textContent('#cqTable')).includes('رمز خاطئ'), 'a wrong answer is not recorded as an error');
await page.fill('#cqAnswer', 'ok123'); await page.click('#cqSend');
// 3rd number: a final error from finish-query (no new image) → recorded and saved, moves on
await page.waitForFunction((id) => document.querySelector('#cqNow').textContent.includes(id), ids[2]);
await page.waitForSelector('#cqImg:not([hidden])');
await page.fill('#cqAnswer', 'fatal'); await page.click('#cqSend');
// 4th number: service error on start → finish
await page.waitForFunction(() => document.querySelector('#cqNowTitle').textContent.includes('اكتمل'));
const tbl = await page.textContent('#cqTable');
const heads = await page.$$eval('#cqTable thead th', (t) => t.map((x) => x.textContent));
// on screen the fields are grouped (المراجع / الشركة / الوثيقة / التغطية / مدة التأمين); each field line carries data-k (label) and data-v (full value)
const rowOf = (id) => page.$$eval('#cqTable tbody tr', (trs, id) => { const tr = trs.find((r) => (r.querySelector('.cq-idv') || {}).textContent === id); if (!tr) return null;
  const o = { _cells: [...tr.children].map((c) => c.textContent), _keys: [...tr.querySelectorAll('[data-k]')].map((e) => e.dataset.k) }; tr.querySelectorAll('[data-k]').forEach((e) => { o['k:' + e.dataset.k] = e.dataset.v; }); return o; }, id);
const r0 = await rowOf(ids[0]), r1 = await rowOf(ids[1]);
const want = ['الجنس', 'نوع المشترك', 'رقم المشترك', 'اسم شركة التأمين', 'الشبكة الطبية', 'رقم بوليصة التأمين', 'الفئة', 'نسبة التحمل', 'حدود التغطية', 'تاريخ الرفع', 'تاريخ انتهاء التأمين'];
check(want.every((h) => r0 && r0._keys.includes(h)), 'each field of the result is shown, with its label');
check(['صف', 'المراجع', 'التأمين', 'الشركة', 'الوثيقة', 'التغطية', 'مدة التأمين', 'ملاحظة', 'الوقت'].every((h, i, a) => heads.includes(h) && (!i || heads.indexOf(a[i - 1]) < heads.indexOf(h))) && heads.length === 9,
  'fields are grouped into a few columns (no sideways scrolling)');
check(await page.evaluate(() => [...document.querySelectorAll('#cqTable .tscroll')].every((t) => t.scrollWidth <= t.clientWidth + 1)), 'the results table fits its box at 1400 px');
const cell = (r, h) => { if (!r) return undefined; if ('k:' + h in r) return r['k:' + h]; const i = heads.indexOf(h); return i < 0 ? '' : r._cells[i]; };
check(cell(r0, 'اسم شركة التأمين') === 'شركة اختبار التعاونية / Test Cooperative Insurance Co' && cell(r0, 'الشبكة الطبية') === 'NET-9' && cell(r0, 'رقم بوليصة التأمين') === 'POL-123'
  && cell(r0, 'الفئة') === 'C1' && cell(r0, 'نسبة التحمل') === '20 %' && cell(r0, 'حدود التغطية') === '75' && cell(r0, 'تاريخ الرفع') === '2026-01-02' && cell(r0, 'تاريخ انتهاء التأمين') === '2027-01-01'
  && !cell(r0, 'ملاحظة'), 'a two-line value (company in Arabic and English) stays in its column; every label keeps its own value');
check(!r0._keys.includes('رقم بطاقة الأحوال / الإقامة'), 'the ID field of the result is not repeated');
check(cell(r0, 'الجنس') === 'Male / ذكر' && cell(r0, 'رقم المشترك') === 'TEST-0001' && cell(r0, 'التأمين').startsWith('مؤمَّن'), 'the solved number shows its values in the right places, marked «مؤمَّن»');
check(await page.evaluate((id) => { const tr = [...document.querySelectorAll('#cqTable tbody tr')].find((r) => (r.querySelector('.cq-idv') || {}).textContent === id);
  const co = tr.querySelector('[data-k="اسم شركة التأمين"]'), g = tr.querySelector('[data-k="الجنس"]');
  return co.textContent === 'شركة اختبار التعاونية' && co.title.includes('Test Cooperative') && g.textContent === 'ذكر'; }, ids[0]), 'a bilingual value shows its Arabic part; the full text is in the tooltip');
check(r1 && cell(r1, 'التأمين') === 'بدون تأمين' && cell(r1, 'ملاحظة').includes('ليس لديك تأمين'), 'the number with wrong answers got its real result: «بدون تأمين» with the message');
check(!tbl.includes('<div') && !(await page.evaluate(() => window.__pwned)), 'an HTML result becomes plain text; nothing in it runs');
// insurance filter
await page.click('#cqFilter [data-f="none"]');
let ft = await page.textContent('#cqTable');
check(ft.includes(ids[1]) && !ft.includes(ids[0]) && !ft.includes(ids[2]), 'filter «بدون تأمين» shows only the uninsured');
await page.click('#cqFilter [data-f="insured"]');
ft = await page.textContent('#cqTable');
check(ft.includes(ids[0]) && !ft.includes(ids[1]), 'filter «مع تأمين» shows only the insured');
await page.click('#cqFilter [data-f="error"]');
ft = await page.textContent('#cqTable');
check(ft.includes(ids[2]) && ft.includes(ids[3]) && !ft.includes(ids[0]), 'filter «أخطاء» shows only errors');
await page.click('#cqFilter [data-f="all"]');
check(tbl.includes('انتهت الجلسة'), 'a final finish-query error is recorded and the run moved on');
check((await page.$eval('#cqLast', (e) => e.className)).includes('bad') && (await page.textContent('#cqLastBody')).includes('الخدمة رفضت الرقم'), 'a final error is shown in the last-result box (red)');
check(tbl.includes('الخدمة رفضت الرقم'), 'start-query error shown and the run moved on');
await page.waitForFunction(() => !document.querySelector('#cqTable').textContent.includes('جارٍ الحفظ'));
const saved = dbRows.filter((r) => ids.includes(r.id_number));
check(saved.length === 4 && saved.filter((r) => r.status === 'success').length === 2 && saved.filter((r) => r.status === 'failed').length === 2,
  'every final result (2 successes, 2 errors) was saved to insurance_results');
check(saved.find((r) => r.id_number === ids[0]).result.includes('TEST-0001') && saved.find((r) => r.id_number === ids[2]).error === 'انتهت الجلسة', 'saved rows carry result / error');
check(!dbRows.some((r) => r.error === 'رمز خاطئ'), 'wrong answers are never saved');
check((await page.$$eval('#cqTable .cq-sv-saved', (e) => e.length)) === 4, 'each finished row is marked «محفوظ»');
check((await page.textContent('#cqHistTable')).includes('TEST-0001'), 'history shows the new results at once, in columns');
const hh = await page.$$eval('#cqHistTable thead th', (t) => t.map((x) => x.textContent));
check(!hh.includes('OLDER-RESULT') && (await page.textContent('#cqHistTable')).includes('غير محدد'), 'a one-line result with no labels is «غير محدد», not a column');
await page.click('#cqHistFilter [data-f="none"]');
ft = await page.textContent('#cqHistTable');
check(ft.includes(ids[1]) && !ft.includes(ids[0]) && !ft.includes('OLDER-RESULT'), 'history filter «بدون تأمين»');
await page.click('#cqHistFilter [data-f="all"]');
// history search
await page.fill('#cqHistQ', ids[0]);
await page.waitForFunction((id) => { const t = document.querySelector('#cqHistTable').textContent; return t.includes(id) && !t.includes('OLDER-RESULT'); }, ids[0]);
check(true, 'history search by ID number');
await page.fill('#cqHistQ', '');
await page.waitForFunction(() => document.querySelector('#cqHistTable').textContent.includes('OLDER-RESULT'));
// history by day
const histTxt = () => page.textContent('#cqHistTable');
await page.click('#cqHistDates [data-day="today"]');
await page.waitForFunction(() => !document.querySelector('#cqHistTable').textContent.includes('OLDER-RESULT'));
check((await histTxt()).includes('TEST-0001') && (await page.getAttribute('#cqHistDates [data-day="today"]', 'aria-pressed')) === 'true' && (await page.textContent('#cqHistInfo')).includes('يوم '),
  '«اليوم» shows only today\'s queries');
await page.fill('#cqHistFrom', '2026-12-01'); await page.dispatchEvent('#cqHistFrom', 'change');
await page.fill('#cqHistTo', '2026-12-01'); await page.dispatchEvent('#cqHistTo', 'change');
await page.waitForFunction(() => { const t = document.querySelector('#cqHistTable').textContent; return t.includes('OLDER-RESULT') && !t.includes('TEST-0001'); });
check((await page.textContent('#cqHistInfo')).includes('يوم 01/12/2026'), 'a chosen date shows only that day\'s queries');
await page.click('#cqHistDates [data-day="yesterday"]');
await page.waitForFunction(() => /لا توجد استعلامات في التاريخ المختار/.test(document.querySelector('#cqHistTable').textContent));
check(true, 'a day with no queries says so');
await page.click('#cqHistDates [data-day="all"]');
await page.waitForFunction(() => { const t = document.querySelector('#cqHistTable').textContent; return t.includes('OLDER-RESULT') && t.includes('TEST-0001'); });
await page.click('#cqHistOrder');
await page.waitForFunction(() => (document.querySelector('#cqHistTable tbody tr') || {}).textContent?.includes('1999999990'));
check((await page.textContent('#cqHistOrder')) === 'الأقدم أولاً', '«الأقدم أولاً» puts the oldest query first');
await page.click('#cqHistOrder');
await page.waitForFunction(() => !(document.querySelector('#cqHistTable tbody tr') || {}).textContent?.includes('1999999990'));
await page.click('#cqHistDates [data-day="today"]');
await page.waitForFunction(() => !document.querySelector('#cqHistTable').textContent.includes('OLDER-RESULT'));
const [hdl] = await Promise.all([page.waitForEvent('download'), page.click('#cqHistExport')]);
const hwb = XLSX.read(readFileSync(await hdl.path()));
const hrows = XLSX.utils.sheet_to_json(hwb.Sheets[hwb.SheetNames[0]]);
check(hrows.length >= 3 && hrows.every((r) => r['رقم الهوية'] !== '1999999990') && 'وقت الاستعلام' in hrows[0], '«تصدير السجل الظاهر» exports only the chosen day');
await page.click('#cqHistDates [data-day="all"]');
await page.waitForFunction(() => document.querySelector('#cqHistTable').textContent.includes('OLDER-RESULT'));
check((await ext()).start.length === 4 && !(await ext()).start.includes(''), 'one START_QUERY_FROM_UI per valid number; the empty number is never sent');
check((await page.textContent('#cqProgTxt')).includes('4 / 4'), 'progress shows 4 / 4');
check(await page.isVisible('#cqRetry'), 'retry-errors button offered');
await page.screenshot({ path: out + '/3-done.png', fullPage: true });

// export
const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#cqExport')]);
const xp = out + '/export.xlsx'; await dl.saveAs(xp);
const rows = XLSX.utils.sheet_to_json(XLSX.readFile(xp).Sheets['النتائج']);
const keys = Object.keys(rows[0]);
check(rows.length === 5 && ['رقم الهوية', 'التأمين', 'الجنس', 'رقم المشترك', 'ملاحظة'].every((k) => keys.includes(k)), 'export has every number, with one column per result field');
check(rows.find((r) => String(r['رقم الهوية']) === ids[0])['رقم المشترك'] === 'TEST-0001', 'export carries the field values');
await page.click('#cqFilter [data-f="none"]');
const [dl2] = await Promise.all([page.waitForEvent('download'), page.click('#cqExport')]);
const xp2 = out + '/export-none.xlsx'; await dl2.saveAs(xp2);
const rows2 = XLSX.utils.sheet_to_json(XLSX.readFile(xp2).Sheets['النتائج']);
check(rows2.length === 1 && String(rows2[0]['رقم الهوية']) === ids[1], 'export follows the filter');
await page.click('#cqFilter [data-f="all"]');

// insurance end date: the fixture ends on 2027-01-01 → flagged as ending soon (or ended, once that date has passed)
const expDays = Math.round((new Date(2027, 0, 1) - new Date(new Date().setHours(0, 0, 0, 0))) / 864e5);
const expRow = await page.evaluate((id) => { const tr = [...document.querySelectorAll('#cqTable tbody tr')].find((r) => (r.querySelector('.cq-idv') || {}).textContent === id); const p = tr && tr.querySelector('[class*="cq-exp-"]'); return p ? p.className + '|' + p.textContent : ''; }, ids[0]);
check(expDays > 30 ? !expRow : expDays < 0 ? expRow.includes('cq-exp-gone') && expRow.includes('منتهي') : expRow.includes('cq-exp-soon') && expRow.includes('ينتهي'), 'insurance ending within 30 days (or ended) is flagged next to «مؤمَّن»');
if (expDays <= 30) {
  await page.click('#cqFilter [data-f="exp"]');
  check((await page.$$eval('#cqTable tbody tr', (r) => r.length)) === 1, '«قريب الانتهاء / منتهي» filter shows only those');
  await page.click('#cqFilter [data-f="all"]');
}
check(expDays > 30 || /ينتهي|منتهي/.test(String(rows.find((r) => String(r['رقم الهوية']) === ids[0])['انتهاء التأمين'] || '')), 'the Excel export has the «انتهاء التأمين» column');

// the original file with the result columns added (the normal export stays as it is)
check(await page.isVisible('#cqExport') && await page.isVisible('#cqExportOrig'), '«تصدير الملف الأصلي مع النتائج» sits next to «تصدير Excel»');
const [dl3] = await Promise.all([page.waitForEvent('download'), page.click('#cqExportOrig')]);
const xp3 = out + '/export-orig.xlsx'; await dl3.saveAs(xp3);
const orig = XLSX.utils.sheet_to_json(XLSX.readFile(xp3).Sheets['Sheet1'], { header: 1, defval: '' });
const oh = orig[0];
check(oh[0] === 'الاسم' && oh[1] === 'رقم الهوية' && oh.includes('نتيجة التأمين') && oh.includes('رقم المشترك') && orig.length === 7, 'same sheet, same columns and rows, with the result columns added at the right');
const ob = orig.filter((r) => String(r[1]) === ids[1]);
check(String(orig[1][1]) === ids[0] && orig[1][oh.indexOf('نتيجة التأمين')] === 'مؤمَّن' && orig[1][oh.indexOf('رقم المشترك')] === 'TEST-0001'
  && ob.length === 2 && ob.every((r) => r[oh.indexOf('نتيجة التأمين')] === 'بدون تأمين') && orig[6][oh.indexOf('نتيجة التأمين')] === 'رقم غير صالح',
  'each original row gets its own result (a person on two rows gets it on both; an empty number says so)');

// search in the preview
await page.fill('#cqPrevQ', 'c');
check((await page.$$eval('#cqPrevBody tr', (r) => r.length)) === 1 && (await page.textContent('#cqPrevBody')).includes(ids[2]), 'preview search by name');
await page.fill('#cqPrevQ', ids[3].slice(-5));
check((await page.$$eval('#cqPrevBody tr', (r) => r.length)) === 1 && (await page.textContent('#cqPrevBody')).includes(ids[3]) && (await page.textContent('#cqPrevCount')).includes('1 من'), 'preview search by (part of) the number, with a count');
await page.fill('#cqPrevQ', 'zzz');
check((await page.textContent('#cqPrevBody')).includes('لا يوجد'), 'a search with no match says so');
await page.fill('#cqPrevQ', '');
check((await page.$$eval('#cqPrevBody tr', (r) => r.length)) === 5, 'clearing the search lists every row again');

// «إعادة استعلام» on one error row: only that number is queried again
const againIn = (box, id) => page.evaluate(([box, id]) => { const tr = [...document.querySelectorAll(box + ' tbody tr')].find((r) => ((r.querySelector('.cq-idv') || {}).textContent === id || [...r.children].some((c) => c.textContent === id)) && r.querySelector('.cq-again')); if (!tr) return false; tr.querySelector('.cq-again').click(); return true; }, [box, id]);
check((await page.$$eval('#cqTable .cq-again', (b) => b.length)) === 2, 'each error row (and only those) has «إعادة استعلام»');
let sb0 = (await ext()).start.length;
check(await againIn('#cqTable', ids[3]), 'the error row of the refused number has the button');
await page.waitForFunction((n) => window.__ext.seen.start.length > n, sb0);
await page.waitForFunction(() => document.querySelector('#cqNowTitle').textContent.includes('اكتمل'));
check((await ext()).start.slice(sb0).join() === ids[3], 'per-row «إعادة استعلام» queries only that number');
// and from the history
sb0 = (await ext()).start.length;
check(await againIn('#cqHistTable', ids[3]), 'the history error row has the button');
await page.waitForFunction((n) => window.__ext.seen.start.length > n, sb0);
await page.waitForFunction(() => document.querySelector('#cqNowTitle').textContent.includes('اكتمل'));
check((await ext()).start.slice(sb0).join() === ids[3], '«إعادة استعلام» in the history queries that number again');

// «حذف» = hide: any employee, any record; it stays in the database. Only the admin restores or deletes for good.
const histIds = () => page.$$eval('#cqHistTable tbody tr', (trs) => trs.map((r) => (r.querySelector('.cq-idv') || {}).textContent));
const clickIn = (sel, id, btn) => page.evaluate(([sel, id, btn]) => { const tr = [...document.querySelectorAll(sel + ' tbody tr')].find((r) => ((r.querySelector('.cq-idv') || {}).textContent === id || [...r.children].some((c) => c.textContent === id)) && r.querySelector(btn)); const b = tr && tr.querySelector(btn); if (b) b.click(); return !!b; }, [sel, id, btn]);
const shownRows = (await histIds()).length;
check((await page.$$eval('#cqHistTable .cq-del', (b) => b.length)) === shownRows && !(await page.$('#cqHistTable .cq-purge')) && await page.isHidden('#cqStaff') && await page.isHidden('#cqAdminBadge'),
  'an employee has «حذف» on every record (theirs and others\'), no «حذف نهائي», no staff panel');
check(await page.isHidden('#navAdmin'), 'an employee does not see «لوحة الإدارة» in the sidebar');
const before2 = dbRows.length;
check(await clickIn('#cqHistTable', '1999999990', '.cq-del'), 'an employee can delete another employee\'s record');
await page.waitForFunction(() => ![...document.querySelectorAll('#cqHistTable tbody tr')].some((r) => r.textContent.includes('OLDER-RESULT')));
check(dbRows.length === before2 && dbRows.find((r) => r.id === 'row-older').hidden_at, '«حذف» hides the record from the page; it stays in the database');
await page.check('#cqHistAll');
await page.click('#cqHistDel');
await page.waitForFunction(() => !document.querySelector('#cqHistTable tbody tr'));
check(dbRows.length === before2 && dbRows.every((r) => r.hidden_at), '«حذف المحدد» hides every selected record; none is removed from the database');
check((await page.$$eval('#cqTable .cq-sv-deleted', (e) => e.length)) > 0, 'rows of this run whose record was deleted are marked «حُذف من السجل»');
// the admin: sees hidden records, restores, deletes for good, manages staff
isAdmin = true;
await page.click('#cqLogout'); await page.waitForSelector('#cqLogin:not([hidden])');
await page.fill('#cqEmail', 'TestUser'); await page.fill('#cqPass', 'pw-test'); await page.click('#cqLoginBtn');
await page.waitForSelector('#cqAdminBadge:not([hidden])');
await page.waitForSelector('#cqHistFilter [data-f="hidden"]');
check((await page.textContent('#cqHistFilter [data-f="hidden"]')).includes(`(${before2})`) && (await histIds()).length === 0, 'admin: hidden records are kept out of the normal view and listed under «المحذوفة»');
await page.click('#cqHistFilter [data-f="hidden"]');
await page.waitForSelector('#cqHistTable .cq-restore');
check((await page.textContent('#cqHistTable')).includes('testuser'), 'admin sees who deleted each record');
check(await clickIn('#cqHistTable', '1999999990', '.cq-restore'), 'admin can restore');
await page.waitForFunction(() => !document.querySelector('#cqHistTable').textContent.includes('OLDER-RESULT'));
check(!dbRows.find((r) => r.id === 'row-older').hidden_at, '«استعادة» shows the record again for everyone');
const victim = dbRows.find((r) => r.hidden_at);
check(await clickIn('#cqHistTable', victim.id_number, '.cq-purge'), 'admin has «حذف نهائي»');
await page.waitForFunction((n) => document.querySelectorAll('#cqHistTable tbody tr').length === n, before2 - 2);
check(!dbRows.includes(victim) && dbRows.length === before2 - 1, '«حذف نهائي» removes the record from the database');
await page.click('#cqHistFilter [data-f="all"]');
// admin panel: figures, settings, staff
check(await page.isVisible('#navAdmin'), 'the admin sees «لوحة الإدارة» in the sidebar');
await page.click('#navAdmin');
check(await page.isVisible('#v-admin') && await page.isHidden('#v-cq') && (await page.textContent('#viewTitle')) === 'لوحة الإدارة', '«لوحة الإدارة» opens as its own page');
await page.waitForSelector('#admStats .kpi');
check((await page.textContent('#admStats [data-k="records"] .v')) === String(dbRows.filter((r) => !r.hidden_at).length) && (await page.textContent('#admStats')).includes('الموظفون'), 'the panel shows the figures from admin_stats');
check((await page.inputValue('#admWait')) === '120' && await page.isChecked('#admCanHide') && (await page.inputValue('#admPrevDays')) === '30' && (await page.inputValue('#admExpiryDays')) === '30', 'the settings form shows the saved settings');
await page.fill('#admWait', '10'); await page.click('#admSave');
check((await page.textContent('#admMsg')).includes('بين 30 و600') && settings.wait_seconds === 120, 'a wait outside 30–600 is refused before sending');
await page.fill('#admWait', '90'); await page.fill('#admPrevDays', '400'); await page.click('#admSave');
check((await page.textContent('#admMsg')).includes('بين 0 و365'), '«استُعلم سابقاً» over 365 days is refused');
await page.fill('#admPrevDays', '7'); await page.fill('#admExpiryDays', '45');
await page.uncheck('#admCanHide'); await page.click('#admSave');
await page.waitForFunction(() => document.querySelector('#admMsg').textContent.includes('حُفظت'));
check(settings.prev_days === 7 && settings.expiry_days === 45, 'the admin sets the «استُعلم سابقاً» and «قريب الانتهاء» periods');
check((await page.textContent('#admLog')).includes('غيّر الإعدادات') && (await page.textContent('#admLog')).includes('testuser'), 'the activity log lists who did what');
check((await page.textContent('#admCounts')).includes('testuser') && (await page.textContent('#admCounts thead')).includes('آخر 7 أيام'), 'lookups per employee are listed');
await page.selectOption('#admLogFilter', 'records');
await page.waitForFunction(() => !document.querySelector('#admLog').textContent.includes('غيّر الإعدادات'));
check((await page.textContent('#admLog')).includes('حذف سجلاً'), 'the activity log can be filtered (records only)');
await page.selectOption('#admLogFilter', 'all');
check(settings.wait_seconds === 90 && settings.staff_can_hide === false, 'the admin saves the settings (wait 90 s, staff may not delete)');
check((await page.$$eval('#cqHistTable .cq-del', (b) => b.length)) > 0, 'the admin can still delete when staff may not');
await page.click('#admShowHidden');
check(await page.isVisible('#v-cq') && (await page.getAttribute('#cqHistFilter [data-f="hidden"]', 'aria-pressed')) === 'true', '«عرض السجلات المحذوفة» opens the history on the deleted records');
await page.click('#cqHistFilter [data-f="all"]');
await page.click('#navAdmin');
// staff panel
await page.waitForSelector('#cqStaff:not([hidden]) #cqStaffTable tbody tr');
check((await page.textContent('#cqStaffTable')).includes('testuser') && (await page.textContent('#cqStaffTable')).includes('(أنت)'), 'admin sees the staff list');
await page.fill('#cqNewUser', 'New.Staff'); await page.fill('#cqNewPass', 'short'); await page.click('#cqNewBtn');
check((await page.textContent('#cqStaffMsg')).includes('8 أحرف'), 'a short password is refused before sending');
await page.fill('#cqNewPass', 'long-enough-pw'); await page.click('#cqNewBtn');
await page.waitForFunction(() => document.querySelector('#cqStaffTable').textContent.includes('new.staff'));
const cr = rpcCalls.find((c) => c.fn === 'admin_create_staff');
check(cr && cr.b.p_username === 'new.staff' && cr.b.p_password === 'long-enough-pw' && (await page.inputValue('#cqNewPass')) === '', 'admin creates a staff account from the page (form cleared)');
await page.screenshot({ path: out + '/6-admin.png', fullPage: true });
isAdmin = false;
// an employee while the admin has switched deleting off: no «حذف», no tick boxes, no admin page
await page.click('#nav [data-view="cq"]');
await page.click('#cqLogout'); await page.waitForSelector('#cqLogin:not([hidden])');
await page.fill('#cqEmail', 'TestUser'); await page.fill('#cqPass', 'pw-test'); await page.click('#cqLoginBtn');
await page.waitForSelector('#cqHistTable tbody tr');
check(!(await page.$('#cqHistTable .cq-del')) && !(await page.$('#cqHistTable .cq-hsel')) && await page.isHidden('#navAdmin'), 'staff_can_hide off: an employee has no «حذف» and no admin page');
check(await page.evaluate(() => document.querySelector('#v-admin').classList.contains('on')) === false, 'the admin page is not open for an employee');
settings.staff_can_hide = true; settings.wait_seconds = 120; settings.prev_days = 30; settings.expiry_days = 30;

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
check(!!(await page.$('#cqTable [data-k="رقم الوثيقة"]')) && (await page.textContent('#cqTable')).includes('R-' + ids[2]), 'an HTML table result is read into fields too');
await page.screenshot({ path: out + '/3b-columns.png', fullPage: true });

const submitsBefore = (await ext()).submit.length;
// cancel the uploaded file
check(await page.isVisible('#cqCancel'), '«إلغاء الملف» is offered');
await page.click('#cqCancel');
check(await page.isHidden('#cqPreview') && await page.isHidden('#cqResults') && await page.isHidden('#cqRun') && (await page.textContent('#cqStatus')).includes('أُلغي الملف'), 'cancelling the file clears the preview and results');

// uploading the file again: numbers with a saved result are not queried again; any person can be taken out of order
const forget = () => { for (let i = dbRows.length - 1; i >= 0; i--) if (ids.includes(dbRows[i].id_number)) dbRows.splice(i, 1); };
forget();
dbRows.unshift({ id: 'row-prev', id_number: ids[0], status: 'success', result: ['الجنس', 'Male / ذكر', 'رقم المشترك', 'PREV-0001'].join('\n'), error: null, created_at: new Date().toISOString(), created_by: 'someone-else' });
await page.evaluate(() => { window.__ext.mode = 'ok'; window.__ext.delay = 20; });
const startsAt = (await ext()).start.length;
await page.setInputFiles('#cqFile', xlsxPath);
await page.waitForFunction(() => (document.querySelector('#cqPrevLine') || {}).textContent?.includes('استُعلم عنه سابقاً'));
check((await page.textContent('#cqPrevLine')).startsWith('1 ') && (await page.$$eval('#cqPreview .cq-sv-prev', (e) => e.length)) === 1, 'a number already queried (by anyone) is marked «استُعلم سابقاً» in the preview');
check((await page.textContent('#cqTable')).includes('PREV-0001') && (await page.$$eval('#cqTable .cq-sv-prev', (e) => e.length)) === 1, 'its saved result shows in the results table');
check((await page.$$eval('#cqPreview .cq-pick', (b) => b.length)) === 3, '«استعلم الآن» on every number still waiting');
check(await clickIn('#cqPreview', 'C', '.cq-pick'), 'choose one person out of order (3rd in the file)');
await page.waitForSelector('#cqImg:not([hidden])');
check((await ext()).start[startsAt] === ids[2], '«استعلم الآن» starts with that person, not the first in the file');
check(await clickIn('#cqTable', ids[3], '.cq-pick'), 'during a run another person can be made next');
check((await page.textContent('#cqRunMsg')).includes('التالي'), 'the page says who is next');
await page.fill('#cqAnswer', 'ok123'); await page.press('#cqAnswer', 'Enter');
await page.waitForFunction((n) => window.__ext.seen.start.length >= n + 3, startsAt);
const order = (await ext()).start.slice(startsAt, startsAt + 3);
check(order[1] === ids[3] && order[2] === ids[1] && !order.includes(ids[0]), 'then the chosen one, then the file order; the number queried earlier is skipped');
await page.click('#cqPause').catch(() => {});
await page.click('#cqCancel').catch(() => {});
forget();

// manual flow: loading text while the image is requested; the input comes with the image, current ID and numbers left
await page.evaluate(() => { window.__ext.mode = 'ok'; window.__ext.delay = 600; });
check(!(await page.$('.cq-bg-banner')) && !(await page.textContent('#v-cq')).includes('المساعد الآلي'), 'no automatic-processing banner or wording');
check((await page.textContent('#v-cq .page-h')).includes('الاستعلام اليدوي (المستقر)'), 'the page says «الاستعلام اليدوي (المستقر)»');
await page.setInputFiles('#cqFile', xlsxPath);
await page.waitForSelector('#cqPreview #cqStart:not([disabled])');
await page.click('#cqStart');
await page.waitForFunction(() => document.querySelector('#cqImgWrap').dataset.wait.startsWith('جاري طلب صورة التحقق من الإضافة...'));
check(await page.isHidden('#cqForm') && /المهلة المتبقية \d+ ث/.test(await page.$eval('#cqImgWrap', (w) => w.dataset.wait)), 'while the image is requested: «جاري طلب صورة التحقق من الإضافة...» with a countdown');
await page.waitForSelector('#cqImg:not([hidden])');
const fnow = await page.textContent('#cqFormNow');
check(fnow.includes(ids[0]) && fnow.includes('المتبقي بعده: 3') && (await page.evaluate(() => document.activeElement && document.activeElement.id)) === 'cqAnswer', 'the input is ready (focused) with the image, the current ID and the numbers left');
await page.fill('#cqAnswer', 'ok123'); await page.press('#cqAnswer', 'Enter');
await page.waitForFunction((id) => document.querySelector('#cqFormNow').textContent.includes(id), ids[1]);
check((await page.textContent('#cqFormNow')).includes('المتبقي بعده: 2'), 'Enter sends the code; the next number shows with one fewer left');
await page.click('#cqPause');
// a result that arrives without the employee's code is not taken
await page.evaluate(() => { window.__ext.mode = 'auto'; window.__ext.delay = 200; });
const before = dbRows.length;
await page.click('#cqPause'); // resume
await page.waitForTimeout(1200);
check(dbRows.length === before && (await page.textContent('#cqNow')).includes(ids[1]), 'a RESULT_READY_TO_UI sent before any code was typed is ignored (nothing saved, same number)');
await page.evaluate(() => { window.__ext.mode = 'ok'; window.__ext.delay = 20; });
const cancelNow = page.click('#cqCancel').catch(() => {});
await page.click('#cqPause').catch(() => {});
await page.click('#cqCancel').catch(() => {});
await cancelNow;

// extension stops answering → pauses after 3 timeouts instead of failing everything
forget();
await page.evaluate(() => { window.__ext.mode = 'silent'; });
await page.setInputFiles('#cqFile', xlsxPath);
await page.waitForSelector('#cqPreview #cqStart:not([disabled])');
await page.click('#cqStart');
await page.waitForFunction(() => document.querySelector('#cqRunMsg').textContent.includes('أخطاء اتصال متتالية'), null, { timeout: 20000 });
check((await page.textContent('#cqPause')).includes('متابعة'), 'an extension that stops answering pauses the run (resume button shown)');

// extension not installed (fresh tab, no fake extension; the sign-in carries over) → pauses at once with a clear message
const p2 = await ctx.newPage();
p2.on('pageerror', (e) => errors.push('pageerror(p2): ' + e.message));
await p2.addInitScript(() => { window.CQ_EXT_TIMEOUTS = { captcha: 1200, result: 1200 }; });
await p2.goto('file://' + new URL('../dist/index.html', import.meta.url).pathname);
await p2.click('#nav [data-view="cq"]');
// the last file uploaded on this device comes back by itself after sign-in (the other tab's file)
await p2.waitForFunction(() => document.querySelector('#cqStatus').textContent.includes('استُرجع آخر ملف'));
check((await p2.textContent('#cqStatus')).includes('ids.xlsx') && (await p2.$$eval('#cqPrevBody tr', (r) => r.length)) === 5, 'the last uploaded file is restored on this device after sign-in');
await p2.click('#cqCancel');
check(await p2.evaluate(() => new Promise((res) => { const q = indexedDB.open('nsp-cq'); q.onsuccess = () => { const g = q.result.transaction('files').objectStore('files').get('last'); g.onsuccess = () => res(!g.result); }; })), '«إلغاء الملف» removes it from the device');
const ws2 = XLSX.utils.aoa_to_sheet([['الاسم', 'رقم الهوية'], ['F', '3000000001'], ['G', 'AB12345']]);
const wb2 = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb2, ws2, 'Sheet1');
XLSX.writeFile(wb2, out + '/odd.xlsx');
await p2.setInputFiles('#cqFile', out + '/odd.xlsx');
await p2.waitForSelector('#cqPreview:not([hidden]) #cqStart');
const pv2 = await p2.textContent('#cqPreview');
check(pv2.includes('1 رقماً فريداً سيُستعلم عنه') && pv2.includes('3000000001') && pv2.includes('غير معتادة') && pv2.includes('1 لا يُستعلم عنه'), 'a number with another prefix (border number) is queried; one with letters is not');
await p2.click('#cqCancel');
// a long file: every row is listed in the preview (not only the first 50)
const big = [['الاسم', 'رقم الهوية'], ...Array.from({ length: 120 }, (_, i) => ['P' + i, String(3000000100 + i)])];
const wb3 = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb3, XLSX.utils.aoa_to_sheet(big), 'Sheet1');
XLSX.writeFile(wb3, out + '/big.xlsx');
await p2.setInputFiles('#cqFile', out + '/big.xlsx');
await p2.waitForSelector('#cqPreview:not([hidden]) #cqStart');
check((await p2.$$eval('#cqPreview tbody tr', (r) => r.length)) === 120 && !(await p2.textContent('#cqPreview')).includes('تُعرض أول') && (await p2.textContent('#cqPreview')).includes('3000000219'), 'a 120-row file: the preview lists all 120 rows');
await p2.click('#cqCancel');

// a file whose names start at Excel row 5 (a title above the header): rows keep their real numbers, in file order
const titled = [['تقرير المراجعين'], [''], ['تاريخ التقرير'], ['الاسم', 'رقم الهوية'], ['ليلى', '3000000501'], ['أحمد', '3000000502'], ['سارة', '3000000503'], ['بدر', '3000000504']];
const wb4 = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb4, XLSX.utils.aoa_to_sheet(titled), 'Sheet1');
XLSX.writeFile(wb4, out + '/titled.xlsx');
await p2.setInputFiles('#cqFile', out + '/titled.xlsx');
await p2.waitForSelector('#cqPreview:not([hidden]) #cqPrevBody tr');
const prevRows = () => p2.$$eval('#cqPrevBody tr', (trs) => trs.map((r) => r.querySelector('.cq-rowno').textContent + ':' + r.children[2].textContent));
check(JSON.stringify(await prevRows()) === JSON.stringify(['5:ليلى', '6:أحمد', '7:سارة', '8:بدر']), 'rows keep their Excel row numbers (data from row 5) and the file order');
await p2.click('#cqPrevHead [data-sort="name"]');
check(JSON.stringify((await prevRows()).map((r) => r.split(':')[1])) === JSON.stringify(['أحمد', 'بدر', 'سارة', 'ليلى']), 'sort by name');
await p2.click('#cqPrevHead [data-sort="name"]');
check((await prevRows())[0].endsWith('ليلى'), 'a second click reverses the sort');
await p2.click('#cqPrevHead [data-sort="row"]');
check((await prevRows())[0] === '5:ليلى', 'back to the Excel order');
// tick two → «استبعاد», then «إرجاع»
const tick = (name) => p2.evaluate((n) => { const tr = [...document.querySelectorAll('#cqPrevBody tr')].find((r) => r.children[2].textContent === n); tr.querySelector('.cq-psel').click(); }, name);
await tick('ليلى'); await tick('سارة');
check((await p2.textContent('#cqPrevBulk')).includes('المحدد: 2'), 'ticked numbers are counted');
await p2.click('#cqPrevExclude');
check((await p2.$$eval('#cqPrevBody .cq-s-excluded', (e) => e.length)) === 2 && (await p2.textContent('#cqPrevNote')).includes('استُبعد 2'), '«استبعاد» marks them «مستبعد» (not queried)');
await p2.evaluate(() => [...document.querySelectorAll('#cqPrevBody tr')].find((r) => r.children[2].textContent === 'سارة').querySelector('.cq-back').click());
check((await p2.$$eval('#cqPrevBody .cq-s-excluded', (e) => e.length)) === 1, '«إرجاع» puts one back');
await p2.evaluate(() => [...document.querySelectorAll('#cqPrevBody tr')].find((r) => r.children[2].textContent === 'ليلى').querySelector('.cq-back').click());
// «ابدأ من هنا» on row 7: rows 5 and 6 are set aside, the run starts at row 7
await p2.evaluate(() => { window.__sent = []; window.addEventListener('message', (e) => { if (e.data && e.data.type === 'START_QUERY_FROM_UI') window.__sent.push(e.data.idNumber); }); });
check(!(await p2.$('#cqPrevBody tr:first-child .cq-from')), 'the first waiting row has no «ابدأ من هنا»');
await p2.evaluate(() => [...document.querySelectorAll('#cqPrevBody tr')].find((r) => r.children[2].textContent === 'سارة').querySelector('.cq-from').click());
check((await p2.$$eval('#cqPrevBody .cq-s-excluded', (e) => e.length)) === 2 && (await p2.textContent('#cqPrevNote')).includes('من الصف 7'), '«ابدأ من هنا» sets aside the rows before it');
await p2.click('#cqStart');
await p2.waitForFunction(() => window.__sent.length >= 1);
check((await p2.evaluate(() => window.__sent[0])) === '3000000503', 'the run starts from that row');
await p2.click('#cqPause').catch(() => {});
await p2.waitForFunction(() => !document.querySelector('#cqStart').disabled || document.querySelector('#cqPause').textContent.includes('متابعة'));
// «الاستعلام عن المحدد فقط»
await p2.evaluate(() => [...document.querySelectorAll('#cqPrevBody .cq-back')].forEach((b) => b.click()));
await tick('بدر');
await p2.click('#cqPrevOnly');
const states = await p2.$$eval('#cqPrevBody tr', (trs) => trs.map((r) => r.children[2].textContent + ':' + (r.querySelector('.cq-s-excluded') ? 'x' : '-')));
check(states.filter((x) => x.endsWith(':x')).length === 3 && states.includes('بدر:-'), '«الاستعلام عن المحدد فقط» sets aside everyone else still waiting');
await p2.click('#cqCancel');
forget();
await p2.setInputFiles('#cqFile', xlsxPath);
await p2.waitForSelector('#cqPreview #cqStart:not([disabled])', { timeout: 10000 });
await p2.click('#cqStart');
await p2.waitForFunction(() => document.querySelector('#cqRunMsg').textContent.includes('لم ترد إضافة CHI Helper'), null, { timeout: 10000 });
// heartbeat: EXTENSION_CONNECTED turns the status green; none for 5 s turns it red
check((await p2.$eval('#cqExtState', (e) => e.className)).includes('cq-sv-unsaved'), 'extension status starts red');
await p2.evaluate(() => window.postMessage({ type: 'EXTENSION_CONNECTED' }, '*'));
await p2.waitForFunction(() => document.querySelector('#cqExtState').textContent === 'الإضافة متصلة وجاهزة');
check((await p2.$eval('#cqExtState', (e) => e.className)).includes('cq-sv-saved'), 'EXTENSION_CONNECTED: green «الإضافة متصلة وجاهزة»');
await p2.evaluate(() => { window.__hb = setInterval(() => window.postMessage({ type: 'EXTENSION_CONNECTED' }, '*'), 2000); });
await p2.waitForTimeout(6000);
check((await p2.textContent('#cqExtState')) === 'الإضافة متصلة وجاهزة', 'stays green while a heartbeat arrives every 2 s');
await p2.evaluate(() => clearInterval(window.__hb));
await p2.waitForFunction(() => document.querySelector('#cqExtState').textContent === 'الإضافة غير متصلة', null, { timeout: 8000 });
check((await p2.$eval('#cqExtState', (e) => e.className)).includes('cq-sv-unsaved'), 'no heartbeat for 5 s: red «الإضافة غير متصلة»');
check((await p2.textContent('#cqPause')).includes('متابعة') && (await p2.$$eval('#cqTable .cq-s-failed, #cqTable .cq-ins-error', (e) => e.length)) === 0, 'without the extension the run pauses with an install message and records no errors');

// real 120 s limit (fake clock): the extension says it is processing, then is slow — no error before 120 s
const p3 = await ctx.newPage();
p3.on('pageerror', (e) => errors.push('pageerror(p3): ' + e.message));
p3.on('dialog', (d) => d.accept());
await p3.clock.install();
await p3.addInitScript(() => { indexedDB.deleteDatabase('nsp-cq'); });
await p3.addInitScript(FAKE_EXT, { png: PNG, png2: PNG2, rejectId: ids[3], htmlId: ids[1], chiId: ids[0], realTimeouts: true });
await p3.goto('file://' + new URL('../dist/index.html', import.meta.url).pathname);
await p3.evaluate(() => { window.__ext.mode = 'hang'; });
await p3.click('#nav [data-view="cq"]');
forget();
await p3.setInputFiles('#cqFile', xlsxPath);
await p3.waitForSelector('#cqPreview #cqStart:not([disabled])', { timeout: 10000 });
await p3.click('#cqStart');
for (let i = 0; i < 5; i++) await p3.clock.runFor(100); // let each posted message be handled between steps
check(await p3.isVisible('#cqForm'), 'slow site: the image arrives and the employee types the code');
await p3.fill('#cqAnswer', 'ok123'); await p3.press('#cqAnswer', 'Enter');
for (let i = 0; i < 20; i++) await p3.clock.runFor(100); // processing notice arrives after 1 s → the full 120 s start again
check(/جاري جلب النتيجة\.\.\. \(قد تستغرق العملية حتى 30 ثانية\) — المهلة المتبقية 1(19|20) ث/.test(await p3.textContent('#cqRunMsg')), 'after EXTENSION_PROCESSING_TO_UI: «جاري جلب النتيجة...» and the wait restarts at 120 s');
await p3.clock.runFor(100000);
const noErrYet = (await p3.$$eval('#cqTable .cq-ins-error', (e) => e.length)) === 0 && !(await p3.textContent('#cqRunMsg')).includes('لم تصل النتيجة');
check(noErrYet && (await p3.textContent('#cqNow')).includes(ids[0]) && /المهلة المتبقية (19|20) ث/.test(await p3.textContent('#cqRunMsg')), 'no «لم تصل النتيجة» error at 101 s: still waiting on the same number');
await p3.clock.runFor(20000);
const afterMsg = await p3.textContent('#cqRunMsg') + ' ' + await p3.textContent('#cqTable');
check(afterMsg.includes('لم تصل النتيجة'), '«لم تصل النتيجة» appears only once the 120 s have run out');

console.log('errors:', errors.length ? errors : 'none');
await browser.close();
process.exit(errors.length ? 1 : 0);
