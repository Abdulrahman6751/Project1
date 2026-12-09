'use strict';
/**
 * اختبار شامل من البداية للنهاية (End-to-End) على الموقع التجريبي الحقيقي:
 *   npm run e2e
 * يشغّل الموقع التجريبي ولوحة التحكم على منافذ عشوائية وبمجلد بيانات مؤقت (لا يمس بياناتك ولا config/sites.json)
 * ثم يختبر عبر واجهة REST نفسها التي تستخدمها لوحة التحكم.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ExcelJS = require('exceljs');

const ROOT = path.resolve(__dirname, '..', '..');
const { startDemoSite } = require(path.join(ROOT, 'demo-site/server'));
const { beneficiaries, commercialRecords } = require(path.join(ROOT, 'demo-site/data'));
const { startDashboard } = require(path.join(ROOT, 'src/server'));
const { loadAppConfig } = require(path.join(ROOT, 'src/config/app-config'));
const { SiteStore } = require(path.join(ROOT, 'src/config/site-store'));
const { adapterNames } = require(path.join(ROOT, 'src/adapters'));
const { makeIds, makeCommercial } = require(path.join(ROOT, 'scripts/make-sample-excel'));


const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
async function step(name, fn) {
  const t = Date.now();
  process.stdout.write(`• ${name} … `);
  try { await fn(); results.push({ name, ok: true }); console.log(`✔ (${((Date.now() - t) / 1000).toFixed(1)}s)`); }
  catch (e) { results.push({ name, ok: false, e }); console.log('✖\n   ' + (e.stack || e.message).split('\n').slice(0, 4).join('\n   ')); }
}

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-e2e-'));
  const demo = await startDemoSite({ port: 0, failureRate: 0.08, minLatency: 20, maxLatency: 120 });
  const DEMO = `http://localhost:${demo.port}`;
  console.log(`الموقع التجريبي: ${DEMO}  — مجلد مؤقت: ${tmp}`);

  // نسخة مؤقتة من ملف الإعدادات تشير لمنفذ الموقع التجريبي
  const sitesFile = path.join(tmp, 'sites.json');
  const sitesJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/sites.json'), 'utf8'));
  sitesJson.sites.forEach((s) => { s.baseUrl = DEMO; });
  fs.writeFileSync(sitesFile, JSON.stringify(sitesJson, null, 2));
  const appConfig = { ...loadAppConfig(), storage: { dataDir: path.join(tmp, 'data') } };
  appConfig.browser = { ...appConfig.browser, headless: true };
  const mkDash = () => startDashboard({ port: 0, host: '127.0.0.1', appConfig, siteStore: new SiteStore(sitesFile, { adapterNames: adapterNames() }), echo: false });
  let dash = await mkDash();
  let BASE = `http://127.0.0.1:${dash.port}`;
  const api = async (method, url, body) => {
    const opts = { method, headers: {} };
    if (body instanceof FormData) opts.body = body; else if (body) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
    const r = await fetch(BASE + url, opts);
    const ct = r.headers.get('content-type') || '';
    const data = ct.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer());
    if (!r.ok) throw new Error(`${method} ${url} → ${r.status} ${JSON.stringify(data)}`);
    return data;
  };
  const upload = async (file) => { const fd = new FormData(); fd.append('file', new Blob([fs.readFileSync(file)]), path.basename(file)); return api('POST', '/api/uploads', fd); };
  const waitJob = async (id, pred, timeoutMs = 240000) => {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) { const j = await api('GET', `/api/jobs/${id}`); if (pred(j)) return j; await sleep(300); }
    throw new Error('انتهت مهلة انتظار المهمة');
  };
  const truthIns = (id) => beneficiaries.get(id);

  const idsFile = path.join(tmp, 'ids.xlsx');
  const crFile = path.join(tmp, 'cr.xlsx');
  await makeIds(400, idsFile);
  await makeCommercial(40, crFile);
  let job1, job3;

  await step('اختبار الاتصال: الموقع التجريبي (دخول + CAPTCHA + استعلام تجريبي)', async () => {
    const id = [...beneficiaries.keys()][0];
    const r = await api('POST', '/api/sites/demo-insurance/test', { sampleValue: id });
    assert.equal(r.ok, true, JSON.stringify(r.checks));
    assert.ok(r.checks.find((c) => c.name.startsWith('استعلام تجريبي')).detail.includes(truthIns(id).company));
  });

  await step('اختبار الاتصال يكشف الأخطاء: محدد خاطئ ورابط مغلق', async () => {
    const bad = JSON.parse(JSON.stringify(sitesJson.sites[0]));
    bad.inputs[1].locator = { by: 'label', value: 'حقل غير موجود' };
    let r = await api('POST', '/api/sites/x/test', { site: bad });
    assert.equal(r.ok, false);
    assert.ok(r.checks.some((c) => !c.ok && c.detail.includes('حقل غير موجود')));
    bad.baseUrl = 'http://127.0.0.1:1';
    r = await api('POST', '/api/sites/x/test', { site: bad });
    assert.equal(r.ok, false);
  });

  await step('رفع Excel: اكتشاف صف العناوين بعد عنوان مدمج واقتراح عمود الهوية', async () => {
    const u = await upload(idsFile);
    assert.equal(u.sheets[0].rowCount, 400);
    assert.deepEqual(u.sheets[0].headers, ['م', 'اسم المستفيد', 'رقم الهوية', 'رقم الجوال', 'ملاحظات']);
    assert.equal(u.sheets[0].suggestedColumn, 'رقم الهوية');
    job1 = await api('POST', '/api/jobs', { uploadId: u.uploadId, idColumn: 'رقم الهوية', siteId: 'demo-insurance', name: 'e2e-browser', concurrency: 4 });
    assert.ok(job1.duplicates > 0, 'يجب اكتشاف مكررات');
    assert.equal(job1.total + job1.duplicates, 400);
  });

  await step('تشغيل → إيقاف مؤقت → التحقق من حفظ الحالة → استكمال', async () => {
    await api('POST', `/api/jobs/${job1.id}/start`);
    await waitJob(job1.id, (j) => j.done >= 60);
    await api('POST', `/api/jobs/${job1.id}/pause`);
    const p = await waitJob(job1.id, (j) => j.status === 'paused', 30000);
    assert.equal(p.counts.processing, 0);
    const doneAtPause = p.done;
    await sleep(1500);
    assert.equal((await api('GET', `/api/jobs/${job1.id}`)).done, doneAtPause, 'لا معالجة أثناء الإيقاف');
    await api('POST', `/api/jobs/${job1.id}/start`);
    await waitJob(job1.id, (j) => j.done >= doneAtPause + 30);
  });

  await step('انتهاء الجلسة أثناء التشغيل → إعادة تسجيل الدخول تلقائياً', async () => {
    const r = await fetch(`${DEMO}/__test/expire-sessions`, { method: 'POST', headers: { 'X-Test-Key': 'local-test-key' } }).then((x) => x.json());
    assert.ok(r.expired >= 1);
    const j = await waitJob(job1.id, (x) => x.status === 'completed');
    const logs = await api('GET', `/api/logs?jobId=${job1.id}&q=${encodeURIComponent('انتهت الجلسة')}`);
    assert.ok(logs.length >= 1, 'يجب تسجيل انتهاء الجلسة');
    job1 = j;
  });

  await step('صحة النتائج المستخرجة مقابل بيانات الموقع الحقيقية (كل السجلات)', async () => {
    const { items } = await api('GET', `/api/jobs/${job1.id}/items?pageSize=500`);
    assert.equal(items.length, job1.total);
    let checked = 0;
    for (const it of items) {
      const t = truthIns(it.query_value);
      if (it.status === 'success') {
        assert.ok(t, `نتيجة لرقم غير موجود ${it.query_value}`);
        assert.equal(it.query_status, t.status); assert.equal(it.entity_name, t.company); assert.equal(it.expiry_date, t.expiryDate);
        assert.equal(it.data.holderName, t.name);
        checked++;
      } else if (it.status === 'not_found') {
        assert.equal(t, undefined, `${it.query_value} موجود لكن البوت قال لا توجد بيانات`);
      } else {
        assert.equal(it.status, 'failed');
        assert.equal(it.error_type, 'invalid_input', `فشل غير متوقع: ${it.query_value} ${it.error_type} ${it.error_message}`);
      }
    }
    assert.ok(checked > 200);
    // الأرقام العربية حُوّلت وتم الاستعلام عنها
    assert.ok(items.some((i) => i.row.ملاحظات === 'أرقام عربية' && i.status === 'success'));
  });

  await step('إعادة المحاولة عند الأخطاء المؤقتة مسجّلة في السجل', async () => {
    const logs = await api('GET', `/api/logs?jobId=${job1.id}&q=${encodeURIComponent('إعادة المحاولة')}&limit=1000`);
    assert.ok(logs.length > 0, 'نسبة أخطاء 8% يجب أن تُنتج إعادة محاولات');
    const { items } = await api('GET', `/api/jobs/${job1.id}/items?pageSize=500`);
    assert.ok(items.some((i) => i.attempts > 1));
  });

  await step('تصدير Excel: الأعمدة المطلوبة وأوراق الملخص والفشل والمكررات', async () => {
    const buf = await api('GET', `/api/jobs/${job1.id}/export`);
    const wb = new ExcelJS.Workbook(); await wb.xlsx.load(buf);
    const ws = wb.getWorksheet('النتائج');
    const headers = ws.getRow(1).values.slice(1);
    for (const h of ['رقم السجل', 'رقم الهوية / الاستعلام', 'حالة الاستعلام', 'اسم الجهة / الشركة', 'تاريخ انتهاء الصلاحية', 'وقت الاستعلام', 'حالة العملية', 'سبب الخطأ']) assert.ok(headers.includes(h), 'عمود ناقص: ' + h);
    assert.equal(ws.rowCount - 1, job1.total);
    assert.ok(wb.getWorksheet('الملخص') && wb.getWorksheet('السجلات الفاشلة') && wb.getWorksheet('المكررات'));
    assert.equal(wb.getWorksheet('المكررات').rowCount - 1, job1.duplicates);
    assert.equal(wb.getWorksheet('السجلات الفاشلة').rowCount - 1, job1.counts.failed);
    fs.writeFileSync(path.join(tmp, 'export.xlsx'), buf);
  });

  await step('محوّل API الرسمي: نفس الملف عبر http-api يعطي نفس النتائج', async () => {
    const u = await upload(idsFile);
    const j = await api('POST', '/api/jobs', { uploadId: u.uploadId, idColumn: 'رقم الهوية', siteId: 'demo-insurance-api', name: 'e2e-api', autoStart: true });
    const done = await waitJob(j.id, (x) => x.status === 'completed');
    assert.equal(done.counts.success, job1.counts.success);
    assert.equal(done.counts.not_found, job1.counts.not_found);
  });

  await step('عدم تكرار الاستعلام: إعادة استخدام نتائج سابقة', async () => {
    const u = await upload(idsFile);
    const j = await api('POST', '/api/jobs', { uploadId: u.uploadId, idColumn: 'رقم الهوية', siteId: 'demo-insurance', name: 'e2e-reuse', reuseHours: 24 });
    assert.equal(j.reused, job1.counts.success + job1.counts.not_found);
    assert.equal(j.counts.pending, 0);
  });

  await step('موقع بتصميم مختلف (إعدادات فقط) + إغلاق البرنامج أثناء التشغيل ثم الاستكمال', async () => {
    const u = await upload(crFile);
    assert.equal(u.sheets[0].suggestedColumn, 'CR Number');
    job3 = await api('POST', '/api/jobs', { uploadId: u.uploadId, idColumn: 'CR Number', siteId: 'demo-commercial', name: 'e2e-cr', autoStart: true });
    await waitJob(job3.id, (j) => j.done >= 8);
    await dash.shutdown(); // محاكاة إغلاق البرنامج
    dash = await mkDash();
    BASE = `http://127.0.0.1:${dash.port}`;
    const after = await api('GET', `/api/jobs/${job3.id}`);
    assert.ok(['paused', 'stopped'].includes(after.status), after.status);
    assert.equal(after.counts.processing, 0);
    await api('POST', `/api/jobs/${job3.id}/start`);
    job3 = await waitJob(job3.id, (j) => j.status === 'completed');
    const { items } = await api('GET', `/api/jobs/${job3.id}/items?pageSize=500`);
    for (const it of items) {
      const t = commercialRecords.get(it.query_value);
      if (it.status === 'success') { assert.equal(it.entity_name, t.companyName); assert.equal(it.query_status, t.status); assert.equal(it.data.city, t.city); }
      else assert.equal(it.status, 'not_found');
    }
  });

  await step('CAPTCHA بتدخل بشري (manual): البوت ينتظر ثم يكمل بعد الإدخال، ويعيد عند الرمز الخاطئ', async () => {
    const site = JSON.parse(JSON.stringify(sitesJson.sites[0]));
    site.id = 'demo-manual'; site.name = 'يدوي'; site.concurrency = 1; site.captcha.strategy = 'manual';
    await api('POST', '/api/sites', site);
    const ids = [...beneficiaries.keys()].slice(0, 2);
    const csv = path.join(tmp, 'two.csv'); fs.writeFileSync(csv, 'رقم الهوية\n' + ids.join('\n'));
    const u = await upload(csv);
    const j = await api('POST', '/api/jobs', { uploadId: u.uploadId, idColumn: 'رقم الهوية', siteId: 'demo-manual', autoStart: true });
    let wrongSent = false; let answered = 0;
    const end = Date.now() + 60000;
    while (Date.now() < end) {
      const pend = await api('GET', '/api/captcha/pending');
      for (const p of pend) {
        assert.ok(p.image.startsWith('data:image/png;base64,'));
        const ctx = p.context === 'login' ? 'login' : 'inquiry';
        const answer = !wrongSent && ctx === 'inquiry' ? 'WRONG' : demo.app.locals.lastIssued[ctx];
        if (answer === 'WRONG') wrongSent = true;
        await api('POST', `/api/captcha/${p.id}`, { answer }); answered++;
      }
      const cur = await api('GET', `/api/jobs/${j.id}`);
      if (cur.status === 'completed') { assert.equal(cur.counts.success, 2); assert.ok(answered >= 4); return; }
      await sleep(200);
    }
    throw new Error('لم تكتمل مهمة التحقق اليدوي');
  });

  await step('بيانات دخول خاطئة → إيقاف المهمة تلقائياً دون إفشال السجلات', async () => {
    const site = JSON.parse(JSON.stringify(sitesJson.sites[0]));
    site.id = 'demo-badpass'; site.name = 'كلمة مرور خاطئة'; site.auth.password = 'wrong';
    await api('POST', '/api/sites', site);
    const u = await upload(idsFile);
    const j = await api('POST', '/api/jobs', { uploadId: u.uploadId, idColumn: 'رقم الهوية', siteId: 'demo-badpass', autoStart: true });
    const p = await waitJob(j.id, (x) => x.status === 'paused', 60000);
    assert.match(p.status_message, /تسجيل الدخول/);
    assert.equal(p.counts.success + p.counts.not_found, 0);
    assert.equal(p.counts.failed, j.counts.failed, 'لا سجلات فاشلة جديدة');
  });

  await step('إدارة إعدادات المواقع: رفض الإعدادات غير الصالحة وحفظ/حذف موقع', async () => {
    const bad = await fetch(BASE + '/api/sites', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: 'x', name: '', adapter: 'nope' }) });
    assert.equal(bad.status, 400);
    const list = await api('GET', '/api/sites');
    assert.ok(list.find((s) => s.id === 'demo-manual'));
    await api('DELETE', '/api/sites/demo-manual');
    assert.ok(!(await api('GET', '/api/sites')).find((s) => s.id === 'demo-manual'));
  });

  await step('واجهة لوحة التحكم تعمل في المتصفح (تحميل، المواقع، النتائج)', async () => {
    const { chromium } = require('playwright');
    const b = await chromium.launch();
    const page = await b.newPage();
    const errors = []; page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(BASE + '/#overview');
    await page.waitForSelector('#conn.on', { timeout: 10000 });
    await page.click('a[data-view=sites]');
    await page.waitForSelector('#siteList .site-item');
    await page.click('#edTabs button[data-tab=inputs]');
    await page.waitForSelector('text=مكان الحقل في الصفحة');
    await page.click('#edTabs button[data-tab=results]');
    await page.click('#edTabs button[data-tab=json]');
    await page.click('a[data-view=jobs]');
    await page.click(`button[data-view-res="${job1.id}"]`);
    await page.waitForFunction(() => document.querySelectorAll('#resTbl tbody tr').length > 50);
    await page.click('a[data-view=logs]');
    await page.waitForFunction(() => document.querySelectorAll('#logBox div').length > 10);
    await b.close();
    assert.deepEqual(errors, []);
  });

  await dash.shutdown();
  demo.server.close();
  const failed = results.filter((r) => !r.ok);
  console.log(`\nالنتيجة: ${results.length - failed.length}/${results.length} ناجح`);
  console.log(`ملف التصدير التجريبي: ${path.join(tmp, 'export.xlsx')}`);
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

