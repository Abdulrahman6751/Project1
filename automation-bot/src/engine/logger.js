'use strict';
/** سجل العمليات: يحفظ كل حدث في قاعدة البيانات ويبثّه مباشرة للوحة التحكم */
const { EventEmitter } = require('node:events');

class Logger extends EventEmitter {
  constructor(store, { echo = process.env.LOG_ECHO !== '0' } = {}) {
    super();
    this.store = store;
    this.echo = echo;
  }
  log(level, message, ctx = {}) {
    const entry = { ts: new Date().toISOString(), level, message, jobId: ctx.jobId, itemId: ctx.itemId, worker: ctx.worker, meta: ctx.meta };
    try { entry.id = this.store ? this.store.addLog(entry) : undefined; } catch { /* لا نوقف البوت بسبب السجل */ }
    if (this.echo) {
      const tag = [entry.jobId && `job:${entry.jobId.slice(0, 8)}`, entry.worker].filter(Boolean).join(' ');
      console.log(`${entry.ts.slice(11, 19)} [${level.toUpperCase()}]${tag ? ' (' + tag + ')' : ''} ${message}`);
    }
    this.emit('log', entry);
    return entry;
  }
  child(ctx) {
    const parent = this;
    const wrap = (level) => (msg, extra = {}) => parent.log(level, msg, { ...ctx, ...extra });
    return { info: wrap('info'), warn: wrap('warn'), error: wrap('error'), debug: wrap('debug'), success: wrap('success'), child: (c) => parent.child({ ...ctx, ...c }) };
  }
}
for (const lvl of ['info', 'warn', 'error', 'debug', 'success']) Logger.prototype[lvl] = function (m, c) { return this.log(lvl, m, c); };

module.exports = { Logger };
