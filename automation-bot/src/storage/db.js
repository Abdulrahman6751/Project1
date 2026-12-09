'use strict';
/**
 * التخزين الدائم (SQLite المدمج في Node.js): المهام، السجلات (Queue)، النتائج، وسجل العمليات.
 * كل شيء محفوظ على القرص، لذلك يمكن إيقاف المهمة أو إغلاق البرنامج ثم الاستكمال لاحقاً.
 */
const fs = require('node:fs');
const path = require('node:path');

// إخفاء تحذير "SQLite experimental" فقط
const origEmit = process.emitWarning;
process.emitWarning = function (w, ...rest) {
  if (String(w && w.message || w).includes('SQLite is an experimental')) return;
  return origEmit.call(process, w, ...rest);
};
const { DatabaseSync } = require('node:sqlite');

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  site_id TEXT NOT NULL,
  file_name TEXT,
  sheet_name TEXT,
  id_column TEXT,
  status TEXT NOT NULL DEFAULT 'ready',
  total INTEGER NOT NULL DEFAULT 0,
  duplicates INTEGER NOT NULL DEFAULT 0,
  reused INTEGER NOT NULL DEFAULT 0,
  columns_json TEXT,
  options_json TEXT,
  status_message TEXT,
  created_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT
);
CREATE TABLE IF NOT EXISTS items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  row_number INTEGER NOT NULL,
  query_value TEXT NOT NULL,
  row_json TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  query_status TEXT,
  entity_name TEXT,
  expiry_date TEXT,
  data_json TEXT,
  error_type TEXT,
  error_message TEXT,
  worker TEXT,
  queried_at TEXT,
  duration_ms INTEGER,
  UNIQUE(job_id, row_number)
);
CREATE INDEX IF NOT EXISTS idx_items_queue ON items(job_id, status, row_number);
CREATE INDEX IF NOT EXISTS idx_items_value ON items(job_id, query_value);
CREATE TABLE IF NOT EXISTS duplicates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  row_number INTEGER NOT NULL,
  query_value TEXT NOT NULL,
  first_row_number INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  level TEXT NOT NULL,
  job_id TEXT,
  item_id INTEGER,
  worker TEXT,
  message TEXT NOT NULL,
  meta_json TEXT
);
CREATE INDEX IF NOT EXISTS idx_logs_job ON logs(job_id, id);
`;

const FINAL_STATUSES = ['success', 'not_found', 'failed'];

class Store {
  constructor(dataDir) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.file = path.join(dataDir, 'bot.db');
    this.db = new DatabaseSync(this.file);
    this.db.exec(SCHEMA);
  }
  close() { this.db.close(); }
  tx(fn) {
    this.db.exec('BEGIN');
    try { const r = fn(); this.db.exec('COMMIT'); return r; } catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }

  /** بعد إعادة تشغيل البرنامج: أي سجل كان قيد المعالجة يعود للطابور، وأي مهمة كانت تعمل تصبح متوقفة مؤقتاً */
  recoverInterrupted() {
    const a = this.db.prepare("UPDATE items SET status='pending', worker=NULL WHERE status='processing'").run();
    const b = this.db.prepare("UPDATE jobs SET status='paused', status_message='توقفت بسبب إغلاق البرنامج — يمكن الاستكمال' WHERE status IN ('running','pausing','stopping')").run();
    return { items: Number(a.changes), jobs: Number(b.changes) };
  }

  // ---------- المهام ----------
  createJob({ id, name, siteId, fileName, sheetName, idColumn, columns, options, items, duplicates, reusedResults }) {
    const now = new Date().toISOString();
    return this.tx(() => {
      this.db.prepare(`INSERT INTO jobs (id,name,site_id,file_name,sheet_name,id_column,status,total,duplicates,reused,columns_json,options_json,created_at)
        VALUES (?,?,?,?,?,?,'ready',?,?,?,?,?,?)`)
        .run(id, name, siteId, fileName ?? null, sheetName ?? null, idColumn ?? null, items.length, duplicates.length, reusedResults || 0,
          JSON.stringify(columns || []), JSON.stringify(options || {}), now);
      const ins = this.db.prepare(`INSERT INTO items (job_id,row_number,query_value,row_json,status,query_status,entity_name,expiry_date,data_json,error_type,error_message,queried_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`);
      for (const it of items) {
        ins.run(id, it.rowNumber, it.queryValue, JSON.stringify(it.row || {}), it.status || 'pending',
          it.queryStatus ?? null, it.entityName ?? null, it.expiryDate ?? null, it.data ? JSON.stringify(it.data) : null,
          it.errorType ?? null, it.errorMessage ?? null, it.queriedAt ?? null);
      }
      const dup = this.db.prepare('INSERT INTO duplicates (job_id,row_number,query_value,first_row_number) VALUES (?,?,?,?)');
      for (const d of duplicates) dup.run(id, d.rowNumber, d.queryValue, d.firstRowNumber);
      return this.getJob(id);
    });
  }
  getJob(id) {
    const j = this.db.prepare('SELECT * FROM jobs WHERE id=?').get(id);
    return j ? this._decorateJob(j) : null;
  }
  listJobs() { return this.db.prepare('SELECT * FROM jobs ORDER BY created_at DESC').all().map((j) => this._decorateJob(j)); }
  _decorateJob(j) {
    const counts = { pending: 0, processing: 0, success: 0, not_found: 0, failed: 0 };
    for (const r of this.db.prepare('SELECT status, COUNT(*) c FROM items WHERE job_id=? GROUP BY status').all(j.id)) counts[r.status] = Number(r.c);
    const done = counts.success + counts.not_found + counts.failed;
    return {
      ...j,
      columns: JSON.parse(j.columns_json || '[]'),
      options: JSON.parse(j.options_json || '{}'),
      counts,
      done,
      progress: j.total ? Math.round((done / j.total) * 1000) / 10 : 0,
    };
  }
  setJobStatus(id, status, message = null) {
    const now = new Date().toISOString();
    const extra = status === 'running' ? ', started_at=COALESCE(started_at, ?)' : (['completed', 'cancelled'].includes(status) ? ', finished_at=?' : '');
    const sql = `UPDATE jobs SET status=?, status_message=?${extra} WHERE id=?`;
    if (extra) this.db.prepare(sql).run(status, message, now, id); else this.db.prepare(sql).run(status, message, id);
  }
  deleteJob(id) { return Number(this.db.prepare('DELETE FROM jobs WHERE id=?').run(id).changes) > 0; }

  // ---------- الطابور ----------
  /** سحب السجل التالي من الطابور بشكل ذرّي */
  claimNext(jobId, worker) {
    return this.db.prepare(`UPDATE items SET status='processing', worker=?
      WHERE id = (SELECT id FROM items WHERE job_id=? AND status='pending' ORDER BY row_number LIMIT 1)
      RETURNING *`).get(worker, jobId) || null;
  }
  releaseItem(itemId) { this.db.prepare("UPDATE items SET status='pending', worker=NULL WHERE id=? AND status='processing'").run(itemId); }
  saveResult(itemId, r) {
    this.db.prepare(`UPDATE items SET status=?, attempts=?, query_status=?, entity_name=?, expiry_date=?, data_json=?,
      error_type=?, error_message=?, queried_at=?, duration_ms=?, worker=? WHERE id=?`)
      .run(r.status, r.attempts ?? 0, r.queryStatus ?? null, r.entityName ?? null, r.expiryDate ?? null,
        r.data ? JSON.stringify(r.data) : null, r.errorType ?? null, r.errorMessage ?? null,
        r.queriedAt ?? new Date().toISOString(), r.durationMs ?? null, r.worker ?? null, itemId);
  }
  /** إعادة السجلات الفاشلة إلى الطابور */
  requeueFailed(jobId) {
    return Number(this.db.prepare("UPDATE items SET status='pending', error_type=NULL, error_message=NULL, attempts=0 WHERE job_id=? AND status='failed' AND COALESCE(error_type,'') <> 'invalid_input'").run(jobId).changes);
  }
  countPending(jobId) { return Number(this.db.prepare("SELECT COUNT(*) c FROM items WHERE job_id=? AND status IN ('pending','processing')").get(jobId).c); }

  listItems(jobId, { status, q, page = 1, pageSize = 50 } = {}) {
    const where = ['job_id = ?']; const args = [jobId];
    if (status) { where.push('status = ?'); args.push(status); }
    if (q) { where.push('(query_value LIKE ? OR entity_name LIKE ? OR query_status LIKE ? OR error_message LIKE ?)'); const like = `%${q}%`; args.push(like, like, like, like); }
    const w = where.join(' AND ');
    const total = Number(this.db.prepare(`SELECT COUNT(*) c FROM items WHERE ${w}`).get(...args).c);
    const size = Math.min(500, Math.max(1, Number(pageSize) || 50));
    const rows = this.db.prepare(`SELECT * FROM items WHERE ${w} ORDER BY row_number LIMIT ? OFFSET ?`).all(...args, size, (Math.max(1, Number(page)) - 1) * size);
    return { total, page: Number(page), pageSize: size, items: rows.map(decorateItem) };
  }
  allItems(jobId) { return this.db.prepare('SELECT * FROM items WHERE job_id=? ORDER BY row_number').all(jobId).map(decorateItem); }
  duplicatesOf(jobId) { return this.db.prepare('SELECT * FROM duplicates WHERE job_id=? ORDER BY row_number').all(jobId); }

  /** آخر نتيجة نهائية ناجحة لنفس القيمة في نفس الموقع (لتجنّب إعادة الاستعلام) */
  findPreviousResult(siteId, value, maxAgeHours) {
    const since = new Date(Date.now() - maxAgeHours * 3600 * 1000).toISOString();
    return this.db.prepare(`SELECT i.* FROM items i JOIN jobs j ON j.id=i.job_id
      WHERE j.site_id=? AND i.query_value=? AND i.status IN ('success','not_found') AND i.queried_at >= ?
      ORDER BY i.queried_at DESC LIMIT 1`).get(siteId, value, since) || null;
  }

  // ---------- السجل ----------
  addLog(entry) {
    const r = this.db.prepare('INSERT INTO logs (ts,level,job_id,item_id,worker,message,meta_json) VALUES (?,?,?,?,?,?,?) RETURNING id')
      .get(entry.ts, entry.level, entry.jobId ?? null, entry.itemId ?? null, entry.worker ?? null, entry.message, entry.meta ? JSON.stringify(entry.meta) : null);
    return Number(r.id);
  }
  listLogs({ jobId, level, limit = 200, beforeId, q } = {}) {
    const where = []; const args = [];
    if (jobId) { where.push('job_id = ?'); args.push(jobId); }
    if (level) { where.push('level = ?'); args.push(level); }
    if (beforeId) { where.push('id < ?'); args.push(Number(beforeId)); }
    if (q) { where.push('message LIKE ?'); args.push(`%${q}%`); }
    const sql = `SELECT * FROM logs ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT ?`;
    return this.db.prepare(sql).all(...args, Math.min(2000, Number(limit) || 200))
      .map((l) => ({ ...l, meta: l.meta_json ? JSON.parse(l.meta_json) : null }));
  }
}

function decorateItem(r) {
  return { ...r, row: r.row_json ? JSON.parse(r.row_json) : {}, data: r.data_json ? JSON.parse(r.data_json) : null };
}

module.exports = { Store, FINAL_STATUSES };
