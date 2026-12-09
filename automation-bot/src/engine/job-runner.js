'use strict';
/**
 * محرك المهام (Queue Runner): يوزّع سجلات الطابور على عدد من العمال المتزامنين،
 * ويطبّق سياسة إعادة المحاولة، ويحفظ نتيجة كل سجل فوراً، ويدعم الإيقاف المؤقت والاستكمال والإيقاف.
 * لا يعرف أي تفاصيل عن المواقع: يتعامل فقط مع واجهة المحوّل (Adapter).
 */
const { EventEmitter } = require('node:events');
const { createAdapter } = require('../adapters');
const { classifyError, RetryPolicy, Errors } = require('./errors');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const JOB_STOPPING_TYPES = new Set(['auth_failed', 'captcha_unavailable', 'config']);

class JobRunner extends EventEmitter {
  constructor({ store, siteStore, engine, broker, logger, appConfig }) {
    super();
    Object.assign(this, { store, siteStore, engine, broker, logger, appConfig });
    this.active = new Map(); // jobId → controller
    this._lastEmit = new Map();
  }

  isActive(jobId) { return this.active.has(jobId); }

  emitJob(jobId, force = false) {
    const now = Date.now();
    if (!force && now - (this._lastEmit.get(jobId) || 0) < 400) return;
    this._lastEmit.set(jobId, now);
    const job = this.store.getJob(jobId);
    if (job) this.emit('job', job);
  }

  start(jobId) {
    const job = this.store.getJob(jobId);
    if (!job) throw new Error('المهمة غير موجودة');
    if (this.active.has(jobId)) throw new Error('المهمة قيد التشغيل بالفعل');
    const site = this.siteStore.getResolved(job.site_id);
    if (!site) throw new Error(`إعدادات الموقع «${job.site_id}» غير موجودة`);
    const pending = this.store.countPending(jobId);
    if (!pending) { this.store.setJobStatus(jobId, 'completed', 'لا توجد سجلات متبقية'); this.emitJob(jobId, true); return this.store.getJob(jobId); }

    const wanted = Number(job.options.concurrency) || site.concurrency || 1;
    const concurrency = Math.max(1, Math.min(wanted, this.appConfig.safety.maxConcurrency, pending));
    const ctl = { jobId, state: 'running', site, sessions: new Map(), consecutiveFatal: 0, stopReason: null };
    this.active.set(jobId, ctl);
    this.store.setJobStatus(jobId, 'running', null);
    const log = this.logger.child({ jobId });
    log.info(`بدء/استكمال المهمة «${job.name}» على «${site.name}» — ${pending} سجل متبقٍ، ${concurrency} عمليات متزامنة`);
    this.emitJob(jobId, true);

    ctl.promise = Promise.all(Array.from({ length: concurrency }, (_, i) => this._worker(ctl, `W${i + 1}`)))
      .catch((e) => log.error('خطأ داخلي في المحرك: ' + e.message))
      .finally(() => this._finish(ctl));
    return this.store.getJob(jobId);
  }

  _finish(ctl) {
    const { jobId } = ctl;
    this.active.delete(jobId);
    const log = this.logger.child({ jobId });
    const left = this.store.countPending(jobId);
    const job = this.store.getJob(jobId);
    if (ctl.state === 'stopping') {
      this.store.setJobStatus(jobId, 'stopped', 'أُوقفت المهمة يدوياً — يمكن الاستكمال لاحقاً');
      log.warn(`أُوقفت المهمة. المتبقي: ${left}`);
    } else if (ctl.stopReason) {
      this.store.setJobStatus(jobId, 'paused', ctl.stopReason);
      log.error(`أُوقفت المهمة تلقائياً: ${ctl.stopReason}`);
    } else if (ctl.state === 'pausing' || left > 0) {
      this.store.setJobStatus(jobId, 'paused', 'متوقفة مؤقتاً — اضغط استكمال للمتابعة');
      log.warn(`إيقاف مؤقت. المتبقي: ${left}`);
    } else {
      this.store.setJobStatus(jobId, 'completed', null);
      log.success(`اكتملت المهمة: نجاح ${job.counts.success}، لا توجد بيانات ${job.counts.not_found}، فشل ${job.counts.failed}`);
    }
    this.emitJob(jobId, true);
    this.emit('finished', jobId);
  }

  pause(jobId) {
    const ctl = this.active.get(jobId);
    if (!ctl) throw new Error('المهمة ليست قيد التشغيل');
    ctl.state = 'pausing';
    this.store.setJobStatus(jobId, 'pausing', 'جارٍ الإيقاف المؤقت بعد إنهاء السجلات الحالية…');
    this.logger.warn('طلب إيقاف مؤقت — ستكمل العمليات الجارية ثم تتوقف', { jobId });
    this.emitJob(jobId, true);
    return ctl.promise;
  }

  /** إيقاف فوري: تُقطع العمليات الجارية وتعود سجلاتها للطابور */
  async stop(jobId) {
    const ctl = this.active.get(jobId);
    if (!ctl) throw new Error('المهمة ليست قيد التشغيل');
    ctl.state = 'stopping';
    this.store.setJobStatus(jobId, 'stopping', 'جارٍ الإيقاف…');
    this.broker?.cancelForJob(jobId);
    for (const s of ctl.sessions.values()) s?.context?.close().catch(() => {});
    this.emitJob(jobId, true);
    return ctl.promise;
  }

  async stopAll() { await Promise.all([...this.active.keys()].map((id) => this.stop(id).catch(() => {}))); }

  _autoStop(ctl, reason) {
    if (ctl.state !== 'running') return;
    ctl.stopReason = reason;
    ctl.state = 'pausing';
    this.broker?.cancelForJob(ctl.jobId);
  }

  async _worker(ctl, wid) {
    const { site, jobId } = ctl;
    const log = this.logger.child({ jobId, worker: wid });
    const adapter = createAdapter(site, { engine: this.engine, broker: this.broker, logger: log });
    const policy = new RetryPolicy(site.timing);
    const threshold = this.appConfig.safety.autoPauseAfterConsecutiveFatal || 5;
    let session = null;
    const closeSession = async () => { if (session) { await adapter.close(session).catch(() => {}); session = null; ctl.sessions.delete(wid); } };

    try {
      while (ctl.state === 'running') {
        const item = this.store.claimNext(jobId, wid);
        if (!item) break;
        const t0 = Date.now();
        const record = { queryValue: item.query_value, row: item.row_json ? JSON.parse(item.row_json) : {}, rowNumber: item.row_number };
        let attempt = 0; let result = null; let released = false;

        while (true) {
          attempt++;
          try {
            if (!session) {
              session = await adapter.open({ jobId, worker: wid, logger: log });
              ctl.sessions.set(wid, session);
            }
            const r = await adapter.query(session, record);
            const d = r.data || {};
            result = r.outcome === 'success'
              ? { status: 'success', data: d, queryStatus: d.queryStatus || '', entityName: d.entityName || '', expiryDate: d.expiryDate || '' }
              : { status: 'not_found', data: d, queryStatus: 'لا توجد بيانات', errorMessage: r.message || null };
            ctl.consecutiveFatal = 0;
            break;
          } catch (raw) {
            const err = classifyError(raw);
            if (ctl.state === 'stopping' || (ctl.state === 'pausing' && err.type !== 'validation' && !ctl.stopReason)) {
              this.store.releaseItem(item.id); released = true; await closeSession(); break;
            }
            if (JOB_STOPPING_TYPES.has(err.type)) {
              // خطأ يمنع إكمال أي سجل (بيانات دخول خاطئة / لا يوجد من يدخل التحقق): نوقف المهمة ولا نُفشل السجلات
              this.store.releaseItem(item.id); released = true; await closeSession();
              this._autoStop(ctl, err.message);
              break;
            }
            if (policy.shouldRetry(err, attempt)) {
              const wait = policy.delayFor(attempt);
              log.warn(`السجل ${item.row_number} (${item.query_value}): ${err.message} — إعادة المحاولة ${attempt}/${policy.maxRetries} بعد ${wait}ms`, { itemId: item.id, meta: { type: err.type } });
              await sleep(wait);
              if (ctl.state === 'stopping') continue;
              if (session) {
                try { await adapter.recover(session, err); } catch (re) { log.warn('تعذّر إصلاح الجلسة، سيتم فتح جلسة جديدة: ' + classifyError(re).message); await closeSession(); }
              }
              continue;
            }
            // فشل نهائي لهذا السجل
            let shot = null;
            if (this.appConfig.browser.screenshotOnError && session?.page && err.type !== 'validation') {
              shot = await this.engine.screenshot(session.page, `${jobId.slice(0, 8)}-row${item.row_number}-${Date.now()}`);
            }
            result = { status: 'failed', errorType: err.type, errorMessage: err.message };
            log.error(`فشل السجل ${item.row_number} (${item.query_value}): ${err.message}`, { itemId: item.id, meta: { type: err.type, attempts: attempt, screenshot: shot } });
            if (err.fatal) {
              ctl.consecutiveFatal++;
              if (ctl.consecutiveFatal >= threshold) this._autoStop(ctl, `${ctl.consecutiveFatal} أخطاء إعدادات متتالية (${err.message}) — راجع إعدادات الموقع ثم استكمل`);
            } else if (err.type !== 'validation') ctl.consecutiveFatal = 0;
            if (err.type !== 'validation') await closeSession();
            break;
          }
        }
        if (released) { this.emitJob(jobId); continue; }
        this.store.saveResult(item.id, { ...result, attempts: attempt, durationMs: Date.now() - t0, worker: wid, queriedAt: new Date().toISOString() });
        if (result.status === 'success') log.info(`✔ السجل ${item.row_number} (${item.query_value}): ${result.queryStatus || '-'} — ${result.entityName || '-'}`, { itemId: item.id });
        else if (result.status === 'not_found') log.info(`○ السجل ${item.row_number} (${item.query_value}): لا توجد بيانات`, { itemId: item.id });
        this.emitJob(jobId);
        if (site.timing.delayBetweenMs) await sleep(site.timing.delayBetweenMs);
      }
    } finally {
      await closeSession();
    }
  }

  /** استعلام منفرد لتجربة الإعدادات من لوحة التحكم */
  async tryOne(siteId, value) {
    const site = this.siteStore.getResolved(siteId);
    if (!site) throw new Error('الموقع غير موجود');
    const log = this.logger.child({ worker: 'try' });
    const adapter = createAdapter(site, { engine: this.engine, broker: this.broker, logger: log });
    const t0 = Date.now();
    let session;
    try {
      session = await adapter.open({ worker: 'try', logger: log });
      const r = await adapter.query(session, { queryValue: String(value).trim(), row: {} });
      return { ok: true, ...r, ms: Date.now() - t0 };
    } catch (e) {
      const err = classifyError(e);
      return { ok: false, errorType: err.type, error: err.message, ms: Date.now() - t0 };
    } finally { if (session) await adapter.close(session); }
  }

  async testSite(siteOrId, opts) {
    const site = typeof siteOrId === 'string' ? this.siteStore.getResolved(siteOrId) : siteOrId;
    if (!site) throw Errors.config('الموقع غير موجود');
    const adapter = createAdapter(site, { engine: this.engine, broker: this.broker, logger: this.logger.child({ worker: 'test' }) });
    return adapter.testConnection(opts);
  }
}

module.exports = { JobRunner };
