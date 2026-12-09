'use strict';
/**
 * خادم لوحة التحكم: واجهة REST + بث مباشر (SSE) + الملفات الثابتة للوحة.
 */
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const multer = require('multer');

const { loadAppConfig } = require('./config/app-config');
const { SiteStore, resolveEnv, withDefaults, validateSite } = require('./config/site-store');
const { Store } = require('./storage/db');
const { Logger } = require('./engine/logger');
const { BrowserEngine } = require('./engine/browser-engine');
const { JobRunner } = require('./engine/job-runner');
const { CaptchaBroker } = require('./captcha/solvers');
const { listAdapters, adapterNames } = require('./adapters');
const { parseUpload, buildQueue } = require('./input/excel-reader');
const { exportJob } = require('./export/excel-exporter');
const { ERROR_LABELS_AR } = require('./engine/errors');

function createBot(overrides = {}) {
  const appConfig = overrides.appConfig || loadAppConfig();
  const store = new Store(appConfig.storage.dataDir);
  const siteStore = overrides.siteStore || new SiteStore(undefined, { adapterNames: adapterNames() });
  const logger = new Logger(store, { echo: overrides.echo });
  const engine = new BrowserEngine({ ...appConfig.browser, screenshotDir: path.join(appConfig.storage.dataDir, 'screenshots') });
  const broker = new CaptchaBroker();
  const runner = new JobRunner({ store, siteStore, engine, broker, logger, appConfig });
  const rec = store.recoverInterrupted();
  if (rec.jobs || rec.items) logger.warn(`استعادة بعد إعادة التشغيل: ${rec.jobs} مهمة أصبحت متوقفة مؤقتاً، ${rec.items} سجل أُعيد للطابور`);
  return { appConfig, store, siteStore, logger, engine, broker, runner };
}

function createDashboardApp(bot) {
  const { store, siteStore, logger, broker, runner } = bot;
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '2mb' }));
  app.use(express.static(path.join(__dirname, 'public')));
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 50 * 1024 * 1024 } });
  const uploads = new Map();

  const wrap = (fn) => (req, res) => Promise.resolve().then(() => fn(req, res)).catch((e) => {
    res.status(e.status || (e.validation ? 400 : 500)).json({ error: e.message, validation: e.validation });
  });
  const httpError = (status, message) => Object.assign(new Error(message), { status });

  app.get('/api/health', (req, res) => res.json({ ok: true, activeJobs: [...runner.active.keys()] }));
  app.get('/api/meta', (req, res) => res.json({ adapters: listAdapters(), errorLabels: ERROR_LABELS_AR, sitesFile: siteStore.file }));

  // ---------- المواقع ----------
  app.get('/api/sites', (req, res) => res.json(siteStore.list().map((s) => ({ id: s.id, name: s.name, adapter: s.adapter, baseUrl: s.baseUrl, queryUrl: s.queryUrl, description: s.description || '', concurrency: s.concurrency }))));
  app.get('/api/sites/:id', wrap((req, res) => {
    const s = siteStore.getRaw(req.params.id);
    if (!s) throw httpError(404, 'الموقع غير موجود');
    res.json(s);
  }));
  app.post('/api/sites', wrap((req, res) => res.status(201).json(siteStore.save(req.body, { create: true }))));
  app.put('/api/sites/:id', wrap((req, res) => res.json(siteStore.save(req.body, { originalId: req.params.id }))));
  app.delete('/api/sites/:id', wrap((req, res) => {
    if (!siteStore.remove(req.params.id)) throw httpError(404, 'الموقع غير موجود');
    res.json({ ok: true });
  }));
  app.post('/api/sites/validate', (req, res) => res.json({ errors: validateSite(req.body, adapterNames()) }));
  // اختبار الاتصال: بالإعدادات المحفوظة أو بإعدادات غير محفوظة مُرسلة في الطلب
  app.post('/api/sites/:id/test', wrap(async (req, res) => {
    const draft = req.body?.site;
    let site = req.params.id;
    if (draft) {
      const errors = validateSite(draft, adapterNames());
      if (errors.length) return res.json({ ok: false, checks: errors.map((e) => ({ name: 'التحقق من الإعدادات', ok: false, detail: e })) });
      site = resolveEnv(withDefaults(draft));
    }
    logger.info(`اختبار الاتصال بالموقع «${typeof site === 'string' ? site : site.id}»`);
    const r = await runner.testSite(site, { sampleValue: req.body?.sampleValue });
    logger[r.ok ? 'success' : 'warn'](`نتيجة اختبار الاتصال: ${r.ok ? 'ناجح' : 'يوجد مشاكل'} (${r.checks.filter((c) => c.ok).length}/${r.checks.length})`);
    res.json(r);
  }));
  app.post('/api/sites/:id/try', wrap(async (req, res) => {
    if (!req.body?.value) throw httpError(400, 'أدخل قيمة للاستعلام');
    res.json(await runner.tryOne(req.params.id, req.body.value));
  }));

  // ---------- رفع Excel ----------
  app.post('/api/uploads', upload.single('file'), wrap(async (req, res) => {
    if (!req.file) throw httpError(400, 'لم يتم إرفاق ملف');
    if (!/\.(xlsx|xlsm|csv)$/i.test(req.file.originalname)) throw httpError(400, 'الصيغ المدعومة: xlsx أو csv');
    const fileName = Buffer.from(req.file.originalname, 'latin1').toString('utf8');
    let sheets;
    try { sheets = await parseUpload(req.file.buffer, fileName); } catch (e) { throw httpError(400, 'تعذّرت قراءة الملف: ' + e.message); }
    const id = crypto.randomUUID();
    uploads.set(id, { fileName, sheets, at: Date.now() });
    for (const [k, v] of uploads) if (Date.now() - v.at > 6 * 3600e3) uploads.delete(k);
    logger.info(`رُفع الملف «${fileName}»: ${sheets.map((s) => `${s.name} (${s.rowCount} صف)`).join('، ')}`);
    res.json({
      uploadId: id, fileName,
      sheets: sheets.map((s) => ({ name: s.name, headers: s.headers, rowCount: s.rowCount, suggestedColumn: s.suggestedColumn, sample: s.rows.slice(0, 8).map((r) => ({ rowNumber: r.rowNumber, ...r.values })) })),
    });
  }));

  // ---------- المهام ----------
  app.post('/api/jobs', wrap((req, res) => {
    const { uploadId, sheet, idColumn, siteId, name, reuseHours = 0, concurrency, autoStart = false } = req.body || {};
    const up = uploads.get(uploadId);
    if (!up) throw httpError(400, 'الملف المرفوع غير موجود أو انتهت صلاحيته، ارفعه مجدداً');
    const sh = up.sheets.find((s) => s.name === sheet) || up.sheets[0];
    if (!sh.headers.includes(idColumn)) throw httpError(400, 'العمود المحدد غير موجود في الورقة');
    const site = siteStore.getResolved(siteId);
    if (!site) throw httpError(400, 'الموقع غير موجود');
    const qInput = site.inputs.find((i) => i.source === 'query') || {};
    const { items, duplicates, invalid } = buildQueue(sh.rows, idColumn, { validate: qInput.validate, validateMessage: qInput.validateMessage });
    let reused = 0;
    if (Number(reuseHours) > 0) {
      for (const it of items) {
        if (it.status !== 'pending') continue;
        const prev = store.findPreviousResult(siteId, it.queryValue, Number(reuseHours));
        if (prev) {
          Object.assign(it, { status: prev.status, queryStatus: prev.query_status, entityName: prev.entity_name, expiryDate: prev.expiry_date, data: prev.data_json ? JSON.parse(prev.data_json) : null, queriedAt: prev.queried_at, errorMessage: 'نتيجة سابقة (لم يُعد الاستعلام)' });
          reused++;
        }
      }
    }
    const job = store.createJob({
      id: crypto.randomUUID(), name: name || `${up.fileName} — ${site.name}`, siteId, fileName: up.fileName, sheetName: sh.name,
      idColumn, columns: sh.headers, options: { reuseHours: Number(reuseHours) || 0, concurrency: concurrency ? Number(concurrency) : null }, items, duplicates, reusedResults: reused,
    });
    logger.info(`أُنشئت مهمة «${job.name}»: ${items.length} سجل فريد، ${duplicates.length} مكرر، ${invalid} غير صالح، ${reused} من نتائج سابقة`, { jobId: job.id });
    if (autoStart) runner.start(job.id);
    res.status(201).json(store.getJob(job.id));
  }));
  app.get('/api/jobs', (req, res) => res.json(store.listJobs().map((j) => ({ ...j, active: runner.isActive(j.id) }))));
  app.get('/api/jobs/:id', wrap((req, res) => {
    const j = store.getJob(req.params.id);
    if (!j) throw httpError(404, 'المهمة غير موجودة');
    res.json({ ...j, active: runner.isActive(j.id) });
  }));
  app.post('/api/jobs/:id/start', wrap((req, res) => res.json(runner.start(req.params.id))));
  app.post('/api/jobs/:id/pause', wrap(async (req, res) => { runner.pause(req.params.id); res.json(store.getJob(req.params.id)); }));
  app.post('/api/jobs/:id/stop', wrap(async (req, res) => { runner.stop(req.params.id); res.json(store.getJob(req.params.id)); }));
  app.post('/api/jobs/:id/retry-failed', wrap((req, res) => {
    if (runner.isActive(req.params.id)) throw httpError(409, 'أوقف المهمة أولاً');
    const n = store.requeueFailed(req.params.id);
    logger.info(`أُعيد ${n} سجل فاشل إلى الطابور`, { jobId: req.params.id });
    res.json({ requeued: n, job: runner.start(req.params.id) });
  }));
  app.delete('/api/jobs/:id', wrap((req, res) => {
    if (runner.isActive(req.params.id)) throw httpError(409, 'لا يمكن حذف مهمة قيد التشغيل');
    if (!store.deleteJob(req.params.id)) throw httpError(404, 'المهمة غير موجودة');
    res.json({ ok: true });
  }));
  app.get('/api/jobs/:id/items', wrap((req, res) => res.json(store.listItems(req.params.id, req.query))));
  app.get('/api/jobs/:id/export', wrap(async (req, res) => {
    const job = store.getJob(req.params.id);
    if (!job) throw httpError(404, 'المهمة غير موجودة');
    const buf = await exportJob(store, req.params.id);
    const fname = `results-${job.site_id}-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.xlsx`;
    res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="${fname}"` });
    res.send(Buffer.from(buf));
  }));

  // ---------- السجل ----------
  app.get('/api/logs', (req, res) => res.json(store.listLogs(req.query)));

  // ---------- التحقق اليدوي ----------
  app.get('/api/captcha/pending', (req, res) => res.json(broker.list()));
  app.post('/api/captcha/:id', wrap((req, res) => {
    const ok = req.body?.cancel ? broker.cancel(req.params.id) : broker.answer(req.params.id, req.body?.answer);
    if (!ok) throw httpError(404, 'طلب التحقق غير موجود أو انتهت صلاحيته');
    res.json({ ok: true });
  }));

  // ---------- بث مباشر ----------
  const clients = new Set();
  app.get('/api/events', (req, res) => {
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.flushHeaders();
    res.write('retry: 2000\n\n');
    clients.add(res);
    req.on('close', () => clients.delete(res));
  });
  const send = (event, data) => { const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`; for (const c of clients) c.write(msg); };
  logger.on('log', (e) => send('log', e));
  runner.on('job', (j) => send('job', { ...j, active: runner.isActive(j.id) }));
  broker.on('request', (r) => send('captcha', r));
  broker.on('resolved', (r) => send('captcha-resolved', r));
  const ping = setInterval(() => send('ping', { t: Date.now() }), 20000);
  ping.unref();

  return app;
}

async function startDashboard(overrides = {}) {
  const bot = createBot(overrides);
  const app = createDashboardApp(bot);
  const port = overrides.port ?? bot.appConfig.dashboard.port;
  const host = overrides.host ?? bot.appConfig.dashboard.host;
  const server = await new Promise((resolve) => { const s = app.listen(port, host, () => resolve(s)); });
  const shutdown = async () => {
    await bot.runner.stopAll();
    await bot.engine.shutdown();
    await new Promise((r) => server.close(r));
    server.closeAllConnections?.();
    bot.store.close();
  };
  return { ...bot, app, server, port: server.address().port, shutdown };
}

if (require.main === module) {
  startDashboard().then(({ port, appConfig, shutdown }) => {
    console.log(`[dashboard] لوحة التحكم تعمل على http://${appConfig.dashboard.host === '0.0.0.0' ? 'localhost' : appConfig.dashboard.host}:${port}`);
    let closingAt = 0;
    const onSig = () => { if (closingAt) { if (Date.now() - closingAt > 3000) process.exit(1); return; } closingAt = Date.now(); console.log('\nجارٍ الإيقاف الآمن (حفظ حالة المهام)…'); shutdown().then(() => process.exit(0)); };
    process.on('SIGINT', onSig); process.on('SIGTERM', onSig);
  });
}

module.exports = { createBot, createDashboardApp, startDashboard };
