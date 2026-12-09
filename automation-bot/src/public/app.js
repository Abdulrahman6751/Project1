/* لوحة تحكم بوت الأتمتة — واجهة بدون أي مكتبات خارجية */
'use strict';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const getPath = (o, p) => p.split('.').reduce((a, k) => (a == null ? undefined : a[k]), o);
function setPath(o, p, v) {
  const ks = p.split('.'); let cur = o;
  ks.slice(0, -1).forEach((k, i) => { if (cur[k] == null || typeof cur[k] !== 'object') cur[k] = /^\d+$/.test(ks[i + 1]) ? [] : {}; cur = cur[k]; });
  if (v === undefined) delete cur[ks.at(-1)]; else cur[ks.at(-1)] = v;
}
const fmtTime = (iso) => iso ? new Date(iso).toLocaleString('en-GB', { hour12: false }).replace(',', '') : '';
const STATUS_AR = { success: 'تم بنجاح', not_found: 'لا توجد بيانات', failed: 'فشل', pending: 'بالانتظار', processing: 'قيد المعالجة',
  ready: 'جاهزة', running: 'قيد التشغيل', pausing: 'جارٍ الإيقاف المؤقت', paused: 'متوقفة مؤقتاً', stopping: 'جارٍ الإيقاف', stopped: 'متوقفة', completed: 'مكتملة' };

async function api(method, url, body) {
  const opts = { method, headers: {} };
  if (body instanceof FormData) opts.body = body;
  else if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
  const res = await fetch(url, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { const e = new Error(data.error || `HTTP ${res.status}`); e.validation = data.validation; throw e; }
  return data;
}
function toast(msg, kind = '') {
  const t = document.createElement('div'); t.className = 'toast ' + kind; t.textContent = msg;
  $('#toasts').appendChild(t); setTimeout(() => t.remove(), kind === 'bad' ? 7000 : 3500);
}
const fail = (e) => toast((e.message || e) + (e.validation ? ' — ' + e.validation.join(' | ') : ''), 'bad');

const S = { view: 'overview', sites: [], meta: {}, jobs: new Map(), currentSite: localStorage.getItem('site') || '', selectedJob: localStorage.getItem('job') || '',
  draft: null, draftOrigId: null, tab: 'general', upload: null, res: { jobId: null, status: '', q: '', page: 1 }, logs: [], captchas: [] };

/* ======================= التنقل ======================= */
const TITLES = { overview: 'لوحة المتابعة', sites: 'إعدادات المواقع', newjob: 'رفع ملف Excel وإنشاء مهمة', jobs: 'المهام والنتائج', logs: 'سجل العمليات' };
function go(view) {
  S.view = view; location.hash = view;
  $$('.nav').forEach((a) => a.classList.toggle('active', a.dataset.view === view));
  $$('[data-page]').forEach((p) => p.classList.toggle('hidden', p.dataset.page !== view));
  $('#viewTitle').textContent = TITLES[view];
  if (view === 'logs') loadLogs(true);
  if (view === 'jobs') renderJobs();
  if (view === 'sites') renderSites();
}
$$('.nav').forEach((a) => a.addEventListener('click', () => go(a.dataset.view)));

/* ======================= المواقع ======================= */
async function loadSites() {
  S.sites = await api('GET', '/api/sites');
  if (!S.sites.find((s) => s.id === S.currentSite)) S.currentSite = S.sites[0]?.id || '';
  const opts = S.sites.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('');
  $('#siteSwitch').innerHTML = opts; $('#siteSwitch').value = S.currentSite;
  $('#jobSite').innerHTML = opts; $('#jobSite').value = S.currentSite;
}
$('#siteSwitch').addEventListener('change', (e) => { S.currentSite = e.target.value; localStorage.setItem('site', S.currentSite); $('#jobSite').value = S.currentSite; if (S.view === 'sites') openSite(S.currentSite); renderOverview(); });

function renderSites() {
  $('#siteList').innerHTML = S.sites.map((s) => `<div class="site-item ${s.id === (S.draftOrigId || S.currentSite) ? 'active' : ''}" data-id="${esc(s.id)}">
    <b>${esc(s.name)}</b><div class="muted mono">${esc(s.baseUrl)}${esc(s.queryUrl)}</div><span class="badge">${esc(s.adapter)}</span> <span class="small muted">${s.concurrency || 1} متزامن</span></div>`).join('') || '<div class="empty">لا توجد مواقع</div>';
  $$('#siteList .site-item').forEach((el) => el.addEventListener('click', () => openSite(el.dataset.id)));
  $('#sitesFile').textContent = S.meta.sitesFile ? 'ملف الإعدادات: ' + S.meta.sitesFile : '';
  if (!S.draft) openSite(S.currentSite);
}
async function openSite(id) {
  if (!id) return newSite();
  S.draft = await api('GET', '/api/sites/' + encodeURIComponent(id));
  S.draftOrigId = id; S.currentSite = id; localStorage.setItem('site', id); $('#siteSwitch').value = id;
  $('#testOut').classList.add('hidden');
  renderSites(); renderEditor();
}
function newSite(copyFrom) {
  S.draft = copyFrom ? JSON.parse(JSON.stringify(copyFrom)) : {
    id: 'new-site', name: 'موقع جديد', description: '', adapter: 'browser-form', baseUrl: 'https://example.com', queryUrl: '/inquiry', concurrency: 2,
    timing: { navigationTimeoutMs: 20000, actionTimeoutMs: 8000, resultTimeoutMs: 15000, delayBetweenMs: 500, maxRetries: 3, retryBackoffMs: 1000, backoffMultiplier: 2 },
    auth: { enabled: false }, captcha: { strategy: 'manual', image: { by: 'css', value: 'img.captcha' }, input: { by: 'label', value: 'رمز التحقق' }, manualTimeoutMs: 300000 },
    inputs: [{ key: 'idNumber', label: 'رقم الهوية', locator: { by: 'label', value: 'رقم الهوية' }, type: 'text', source: 'query', validate: '' }],
    submit: { by: 'role', role: 'button', value: 'بحث' },
    results: { success: { by: 'css', value: '.result' }, notFound: { by: 'text', value: 'لا توجد بيانات' }, errors: [], container: { by: 'css', value: 'main' }, mode: 'keyValue',
      fields: { queryStatus: { label: 'الحالة' }, entityName: { label: 'اسم الشركة' }, expiryDate: { label: 'تاريخ الانتهاء' } } },
  };
  if (copyFrom) { S.draft.id = copyFrom.id + '-copy'; S.draft.name = copyFrom.name + ' (نسخة)'; }
  S.draftOrigId = null;
  renderSites(); renderEditor();
}
$('#siteNew').addEventListener('click', () => newSite());
$('#siteDup').addEventListener('click', () => S.draft && newSite(S.draft));

const LOC_KINDS = [['label', 'تسمية الحقل'], ['placeholder', 'النص الإرشادي'], ['name', 'سمة name'], ['id', 'المعرّف id'], ['css', 'محدد CSS'], ['text', 'نص ظاهر'], ['role', 'دور + اسم'], ['xpath', 'XPath'], ['testid', 'data-testid']];
function locHtml(path, loc) {
  loc = loc || {};
  const by = loc.by || 'css';
  return `<div class="loc ${by === 'role' ? 'role' : ''}">
    <select data-path="${path}.by" data-rerender="1">${LOC_KINDS.map(([k, l]) => `<option value="${k}" ${k === by ? 'selected' : ''}>${l}</option>`).join('')}</select>
    ${by === 'role' ? `<select data-path="${path}.role">${['button', 'link', 'textbox', 'combobox', 'checkbox', 'heading', 'table'].map((r) => `<option ${r === loc.role ? 'selected' : ''}>${r}</option>`).join('')}</select>` : ''}
    <input type="text" data-path="${path}.value" value="${esc(loc.value)}" placeholder="القيمة"></div>`;
}
function fld(label, path, { type = 'text', hint = '', ph = '', ltr = false, opts = null, cls = '' } = {}) {
  const v = getPath(S.draft, path);
  let input;
  if (opts) input = `<select data-path="${path}" data-rerender="1">${opts.map(([k, l]) => `<option value="${esc(k)}" ${String(v ?? '') === String(k) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
  else if (type === 'bool') input = `<label class="small"><input type="checkbox" data-path="${path}" data-type="bool" data-rerender="1" ${v ? 'checked' : ''}> مفعّل</label>`;
  else if (type === 'numlist') input = `<input type="text" class="ltr" data-path="${path}" data-type="numlist" value="${esc((v || []).join(', '))}" placeholder="${esc(ph)}">`;
  else input = `<input type="${type === 'num' ? 'number' : type}" ${ltr ? 'class="ltr"' : ''} data-path="${path}" ${type === 'num' ? 'data-type="num"' : ''} value="${esc(v)}" placeholder="${esc(ph)}">`;
  return `<div class="field ${cls}"><label>${label}</label>${input}${hint ? `<span class="hint">${hint}</span>` : ''}</div>`;
}
const locFld = (label, path, hint = '') => `<div class="field"><label>${label}</label>${locHtml(path, getPath(S.draft, path))}${hint ? `<span class="hint">${hint}</span>` : ''}</div>`;

function renderEditor() {
  const d = S.draft; if (!d) return;
  $('#edTitle').textContent = (S.draftOrigId ? 'تحرير: ' : 'موقع جديد: ') + (d.name || d.id);
  $$('#edTabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === S.tab));
  const isApi = d.adapter === 'http-api';
  const T = {};
  T.general = `<div class="grid g2">
      ${fld('اسم الموقع', 'name')}
      ${fld('المعرّف (id)', 'id', { ltr: true, hint: 'حروف إنجليزية وأرقام و - فقط' })}
      ${fld('نوع التكامل (Adapter)', 'adapter', { opts: (S.meta.adapters || []).map((a) => [a.type, `${a.type} — ${a.description}`]) })}
      ${fld('الوصف', 'description')}
      ${fld('رابط الموقع (Base URL)', 'baseUrl', { ltr: true, ph: 'https://example.com' })}
      ${fld('رابط صفحة الاستعلام', 'queryUrl', { ltr: true, ph: '/inquiry', hint: isApi ? 'مسار API، استخدم {query} لمكان رقم الهوية' : 'مسار نسبي أو رابط كامل' })}
    </div>
    <div class="callout" style="margin-top:12px">لا تُستخدم أتمتة المتصفح إلا على مواقع تملكها أو مصرّح لك بأتمتتها. للمواقع الخارجية استخدم نوع <b>http-api</b> مع مفتاح رسمي،
      أو اجعل التحقق <b>يدوياً</b> ليتدخل المستخدم عند ظهور CAPTCHA. استراتيجية «خطّاف الاختبار» مخصصة لموقع المشروع التجريبي فقط.</div>`;
  T.exec = `<div class="grid g4">
      ${fld('عدد العمليات المتزامنة', 'concurrency', { type: 'num', hint: 'عدد المتصفحات/الجلسات التي تعمل معاً' })}
      ${fld('مهلة تحميل الصفحة (ms)', 'timing.navigationTimeoutMs', { type: 'num' })}
      ${fld('مهلة العناصر (ms)', 'timing.actionTimeoutMs', { type: 'num' })}
      ${fld('مهلة ظهور النتيجة (ms)', 'timing.resultTimeoutMs', { type: 'num' })}
      ${fld('انتظار بين السجلات (ms)', 'timing.delayBetweenMs', { type: 'num', hint: 'لتخفيف الضغط على الموقع' })}
      ${fld('عدد مرات إعادة المحاولة', 'timing.maxRetries', { type: 'num' })}
      ${fld('تأخير إعادة المحاولة (ms)', 'timing.retryBackoffMs', { type: 'num' })}
      ${fld('مضاعف التأخير', 'timing.backoffMultiplier', { type: 'num', hint: 'مثال 2: ‏700 ← 1400 ← 2800' })}
    </div>`;
  T.auth = isApi ? '<div class="empty">محوّل API لا يستخدم تسجيل الدخول بالمتصفح؛ ضع المفتاح في ترويسات API.</div>' : `
    <fieldset><legend>تسجيل الدخول</legend><div class="grid g3">
      ${fld('يتطلب تسجيل دخول', 'auth.enabled', { type: 'bool' })}
      ${d.auth?.enabled ? `
      ${fld('رابط صفحة الدخول', 'auth.loginUrl', { ltr: true })}
      ${fld('رابط النجاح يحتوي', 'auth.successUrlContains', { ltr: true, hint: 'جزء من الرابط بعد الدخول بنجاح' })}
      ${fld('اسم المستخدم', 'auth.username', { hint: 'يُفضّل ${env:SITE_USER} لقراءته من متغيرات البيئة' })}
      ${fld('كلمة المرور', 'auth.password', { hint: 'مثال: ${env:SITE_PASS}' })}
      ${fld('انتهاء الجلسة: الرابط يحتوي', 'auth.sessionExpiredUrlContains', { ltr: true })}
      ${locFld('حقل اسم المستخدم', 'auth.usernameField')}
      ${locFld('حقل كلمة المرور', 'auth.passwordField')}
      ${locFld('زر الدخول', 'auth.submit')}
      ${locFld('مؤشر فشل الدخول', 'auth.failureIndicator')}
      ${fld('صفحة الدخول بها CAPTCHA', 'auth.useCaptcha', { type: 'bool' })}` : ''}
    </div></fieldset>
    <fieldset><legend>التحقق (CAPTCHA)</legend><div class="grid g3">
      ${fld('طريقة التعامل', 'captcha.strategy', { opts: [['none', 'لا يوجد تحقق'], ['manual', 'تدخل بشري (يُعرض في اللوحة)'], ['test-hook', 'خطّاف اختبار — للموقع التجريبي فقط']] })}
      ${d.captcha?.strategy !== 'none' ? `
      ${locFld('صورة الرمز', 'captcha.image')}
      ${locFld('حقل إدخال الرمز', 'captcha.input')}
      ${fld('نص خطأ الرمز', 'captcha.errorText')}
      ${fld('مهلة الإدخال اليدوي (ms)', 'captcha.manualTimeoutMs', { type: 'num' })}` : ''}
      ${d.captcha?.strategy === 'test-hook' ? `
      ${fld('رابط خطّاف الاختبار', 'captcha.testHook.url', { ltr: true, hint: '{context} = login / inquiry' })}
      ${fld('مفتاح الاختبار', 'captcha.testHook.key', { ltr: true })}
      ${fld('سياق صفحة الدخول', 'captcha.contexts.login', { ltr: true })}
      ${fld('سياق صفحة الاستعلام', 'captcha.contexts.query', { ltr: true })}` : ''}
    </div></fieldset>`;
  const inputs = d.inputs || [];
  T.inputs = `<p class="small muted">حدد الحقول التي سيبحث عنها البوت في صفحة الاستعلام. أسهل طريقة: «نص التسمية» = النص المكتوب بجانب الحقل في الموقع.</p>
    ${inputs.map((inp, i) => `<div class="list-row" style="grid-template-columns:1fr 1fr 1fr 1fr auto">
      ${fld('المفتاح', `inputs.${i}.key`, { ltr: true })}
      ${fld('الاسم الظاهر', `inputs.${i}.label`)}
      ${fld('مصدر القيمة', `inputs.${i}.source`, { opts: [['query', 'عمود الهوية من Excel'], ['column', 'عمود آخر من Excel'], ['static', 'قيمة ثابتة']] })}
      ${inp.source === 'static' ? fld('القيمة الثابتة', `inputs.${i}.value`) : inp.source === 'column' ? fld('اسم العمود في Excel', `inputs.${i}.column`) : '<div></div>'}
      <button class="btn sm danger rm" data-rm="inputs.${i}">حذف</button>
      ${isApi ? '' : `<div class="field" style="grid-column:span 2"><label>مكان الحقل في الصفحة</label>${locHtml(`inputs.${i}.locator`, inp.locator)}</div>
      ${fld('نوع الحقل', `inputs.${i}.type`, { opts: [['text', 'نص'], ['type', 'نص (كتابة حرفاً حرفاً)'], ['select', 'قائمة منسدلة'], ['checkbox', 'مربع اختيار'], ['radio', 'اختيار']] })}`}
      ${fld('نمط التحقق (Regex)', `inputs.${i}.validate`, { ltr: true, ph: '^\\d{10}$' })}
      ${fld('رسالة عدم الصلاحية', `inputs.${i}.validateMessage`)}
    </div>`).join('')}
    <button class="btn sm" data-add="inputs">＋ إضافة حقل</button>
    ${isApi ? '' : `<div style="margin-top:14px" class="grid g2">${locFld('زر الإرسال / البحث', 'submit')}</div>`}`;
  const r = d.results || {};
  const mode = r.mode || 'keyValue';
  const fieldEntries = Object.entries(r.fields || {});
  const fLabel = mode === 'table' ? 'اسم العمود في جدول النتائج' : mode === 'selectors' ? 'محدد CSS' : 'نص العنوان بجانب القيمة';
  T.results = isApi ? '<div class="empty">النتائج في محوّل API تُحدد بمسارات JSON في تبويب «إعدادات API».</div>' : `
    <div class="grid g3">
      ${locFld('علامة ظهور النتيجة', 'results.success', 'عنصر يظهر فقط عند وجود نتيجة')}
      ${locFld('علامة «لا توجد بيانات»', 'results.notFound')}
      ${locFld('حاوية النتائج (مكان الظهور)', 'results.container', 'المنطقة التي يبحث داخلها عن الحقول')}
      ${fld('طريقة عرض النتائج', 'results.mode', { opts: [['keyValue', 'عنوان ← قيمة (بطاقة/جدول عمودين)'], ['table', 'جدول بأعمدة'], ['selectors', 'محدد لكل حقل']] })}
      ${mode === 'table' ? fld('عمود مطابقة الصف', 'results.table.rowMatchColumn', { hint: 'لاختيار الصف الذي يطابق رقم الاستعلام' }) : ''}
    </div>
    <fieldset style="margin-top:14px"><legend>الحقول المستخرجة</legend>
      <p class="small muted">المفاتيح الأساسية للجدول: <span class="mono">queryStatus</span> (حالة الاستعلام)، <span class="mono">entityName</span> (الجهة/الشركة)، <span class="mono">expiryDate</span> (تاريخ الانتهاء). أي مفتاح آخر يُحفظ ويُصدَّر كعمود إضافي.</p>
      <div id="fieldRows">${fieldEntries.map(([k, f]) => `<div class="list-row" data-frow style="grid-template-columns:1fr 2fr 1fr 1fr auto">
        <div class="field"><label>المفتاح</label><input type="text" class="ltr" data-f="key" value="${esc(k)}"></div>
        <div class="field"><label>${fLabel}</label><input type="text" data-f="src" value="${esc(mode === 'table' ? f.column : mode === 'selectors' ? (f.locator?.value ?? f.locator) : f.label)}"></div>
        <div class="field"><label>قيم تعني «فارغ»</label><input type="text" data-f="empty" value="${esc((f.emptyValues || []).join(', '))}" placeholder="—, -"></div>
        <div class="field"><label>Regex (اختياري)</label><input type="text" class="ltr" data-f="regex" value="${esc(f.regex)}"></div>
        <button class="btn sm danger rm" data-frm>حذف</button></div>`).join('')}</div>
      <button class="btn sm" id="addField">＋ إضافة حقل نتيجة</button>
    </fieldset>
    <fieldset><legend>رسائل الأخطاء في الصفحة</legend>
      ${(r.errors || []).map((e, i) => `<div class="list-row" style="grid-template-columns:200px 1fr auto">
        ${fld('النوع', `results.errors.${i}.type`, { opts: [['captcha', 'رمز تحقق خاطئ (يُعاد)'], ['transient', 'خطأ مؤقت (يُعاد)'], ['validation', 'قيمة غير صالحة (لا يُعاد)'], ['unexpected', 'غير متوقع (يُعاد)']] })}
        <div class="field"><label>العنصر الدال على الخطأ</label>${locHtml(`results.errors.${i}.locator`, e.locator)}</div>
        <button class="btn sm danger rm" data-rm="results.errors.${i}">حذف</button></div>`).join('')}
      <button class="btn sm" data-add="results.errors">＋ إضافة رسالة خطأ</button>
    </fieldset>`;
  const a = d.api || {};
  T.api = !isApi ? '<div class="empty">هذا التبويب لمحوّل http-api فقط (غيّر نوع التكامل من تبويب «عام»).</div>' : `
    <div class="grid g3">
      ${fld('الطريقة', 'api.method', { opts: [['GET', 'GET'], ['POST', 'POST']] })}
      ${fld('مسار «تم العثور» في الاستجابة', 'api.foundPath', { ltr: true, hint: 'اتركه فارغاً إن لم يوجد' })}
      ${fld('مسار رسالة الخطأ', 'api.errorMessagePath', { ltr: true })}
      ${fld('حالات «لا توجد بيانات»', 'api.notFoundStatus', { type: 'numlist', ph: '404' })}
      ${fld('حالات قيمة غير صالحة', 'api.validationStatus', { type: 'numlist', ph: '400, 422' })}
      ${fld('حالات مؤقتة (يُعاد)', 'api.transientStatus', { type: 'numlist', ph: '429, 500, 503' })}
    </div>
    <div class="grid g2" style="margin-top:12px">
      <div class="field"><label>الترويسات (JSON) — ضع المفاتيح كـ \${env:NAME}</label><textarea rows="5" data-json="api.headers">${esc(JSON.stringify(a.headers || {}, null, 2))}</textarea></div>
      <div class="field"><label>جسم الطلب (JSON، لطلبات POST) — استخدم {idNumber}</label><textarea rows="5" data-json="api.body">${esc(a.body ? JSON.stringify(a.body, null, 2) : '')}</textarea></div>
      <div class="field"><label>مسارات الحقول (JSON): المفتاح ← المسار في الاستجابة</label><textarea rows="7" data-json="api.fields">${esc(JSON.stringify(a.fields || {}, null, 2))}</textarea></div>
    </div>`;
  T.json = `<p class="small muted">تحرير مباشر لإعدادات الموقع كما ستُحفظ في config/sites.json.</p>
    <textarea id="jsonEd" rows="28">${esc(JSON.stringify(d, null, 2))}</textarea>
    <div class="row" style="margin-top:8px"><button class="btn" id="jsonApply">تطبيق على النموذج</button><button class="btn" id="jsonValidate">تحقق من الصحة</button></div>`;
  $('#edBody').innerHTML = T[S.tab];
}

$('#edTabs').addEventListener('click', (e) => { const b = e.target.closest('button[data-tab]'); if (!b) return; S.tab = b.dataset.tab; renderEditor(); });
function parseVal(el) {
  if (el.dataset.type === 'bool') return el.checked;
  if (el.dataset.type === 'num') return el.value === '' ? undefined : Number(el.value);
  if (el.dataset.type === 'numlist') return el.value.split(/[,\s]+/).filter(Boolean).map(Number).filter((n) => !Number.isNaN(n));
  return el.value;
}
function collectFieldRows() {
  const mode = S.draft.results?.mode || 'keyValue';
  const out = {};
  $$('#fieldRows [data-frow]').forEach((row) => {
    const key = $('[data-f=key]', row).value.trim(); if (!key) return;
    const src = $('[data-f=src]', row).value.trim();
    const f = {};
    if (mode === 'table') f.column = src; else if (mode === 'selectors') f.locator = { by: 'css', value: src }; else f.label = src;
    const empty = $('[data-f=empty]', row).value.split(',').map((s) => s.trim()).filter(Boolean);
    if (empty.length) f.emptyValues = empty;
    const rx = $('[data-f=regex]', row).value.trim(); if (rx) f.regex = rx;
    out[key] = f;
  });
  setPath(S.draft, 'results.fields', out);
}
$('#edBody').addEventListener('input', (e) => {
  const el = e.target;
  if (el.dataset.path && !el.dataset.rerender) setPath(S.draft, el.dataset.path, parseVal(el));
  if (el.dataset.f) collectFieldRows();
  if (el.dataset.json) {
    try { const v = el.value.trim() ? JSON.parse(el.value) : null; setPath(S.draft, el.dataset.json, v); el.style.borderColor = ''; } catch { el.style.borderColor = 'var(--bad)'; }
  }
  if (el.dataset.path === 'name') $('#edTitle').textContent = (S.draftOrigId ? 'تحرير: ' : 'موقع جديد: ') + el.value;
});
$('#edBody').addEventListener('change', (e) => {
  const el = e.target;
  if (el.dataset.path && el.dataset.rerender) {
    const prevMode = S.draft.results?.mode;
    setPath(S.draft, el.dataset.path, parseVal(el));
    if (el.dataset.path === 'results.mode' && prevMode !== el.value) convertFieldMode(prevMode, el.value);
    renderEditor();
  }
});
function convertFieldMode(from, to) {
  const fields = S.draft.results.fields || {};
  for (const f of Object.values(fields)) {
    const src = from === 'table' ? f.column : from === 'selectors' ? f.locator?.value : f.label;
    delete f.column; delete f.label; delete f.locator;
    if (to === 'table') f.column = src; else if (to === 'selectors') f.locator = { by: 'css', value: src || '' }; else f.label = src;
  }
}
$('#edBody').addEventListener('click', (e) => {
  const t = e.target;
  if (t.dataset.rm) { const parts = t.dataset.rm.split('.'); const idx = Number(parts.pop()); getPath(S.draft, parts.join('.')).splice(idx, 1); renderEditor(); }
  if (t.dataset.add === 'inputs') { (S.draft.inputs ||= []).push({ key: 'field' + (S.draft.inputs.length + 1), label: '', source: 'static', value: '', type: 'text', locator: { by: 'label', value: '' } }); renderEditor(); }
  if (t.dataset.add === 'results.errors') { ((S.draft.results ||= {}).errors ||= []).push({ type: 'transient', locator: { by: 'text', value: '' } }); renderEditor(); }
  if (t.id === 'addField') { collectFieldRows(); const k = 'field' + (Object.keys(S.draft.results.fields).length + 1); S.draft.results.fields[k] = {}; convertFieldMode('keyValue', S.draft.results.mode); renderEditor(); }
  if (t.dataset.frm !== undefined) { t.closest('[data-frow]').remove(); collectFieldRows(); }
  if (t.id === 'jsonApply') { try { S.draft = JSON.parse($('#jsonEd').value); toast('تم التطبيق', 'ok'); renderEditor(); } catch (err) { toast('JSON غير صالح: ' + err.message, 'bad'); } }
  if (t.id === 'jsonValidate') { let d; try { d = JSON.parse($('#jsonEd').value); } catch (err) { return toast('JSON غير صالح', 'bad'); } api('POST', '/api/sites/validate', d).then((r) => r.errors.length ? toast(r.errors.join(' | '), 'bad') : toast('الإعدادات صالحة ✔', 'ok')); }
});
function syncJsonTab() { if (S.tab === 'json') { try { S.draft = JSON.parse($('#jsonEd').value); } catch { throw new Error('JSON غير صالح في تبويب JSON'); } } }
$('#siteSave').addEventListener('click', async () => {
  try {
    syncJsonTab();
    const saved = S.draftOrigId ? await api('PUT', '/api/sites/' + encodeURIComponent(S.draftOrigId), S.draft) : await api('POST', '/api/sites', S.draft);
    toast('تم حفظ إعدادات الموقع', 'ok');
    S.currentSite = saved.id; localStorage.setItem('site', saved.id);
    await loadSites(); await openSite(saved.id);
  } catch (e) { fail(e); }
});
$('#siteDelete').addEventListener('click', async () => {
  if (!S.draftOrigId || !confirm('حذف إعدادات هذا الموقع؟')) return;
  try { await api('DELETE', '/api/sites/' + encodeURIComponent(S.draftOrigId)); S.draft = null; S.draftOrigId = null; await loadSites(); renderSites(); toast('تم الحذف'); } catch (e) { fail(e); }
});
$('#siteTest').addEventListener('click', async (e) => {
  const btn = e.currentTarget; btn.disabled = true; const out = $('#testOut');
  out.classList.remove('hidden'); out.innerHTML = '<div class="muted">جارٍ الاختبار…</div>';
  try {
    syncJsonTab();
    const r = await api('POST', `/api/sites/${encodeURIComponent(S.draft.id)}/test`, { site: S.draft, sampleValue: $('#testValue').value.trim() || undefined });
    out.innerHTML = `<div class="badge ${r.ok ? 'success' : 'failed'}">${r.ok ? 'الاتصال والإعدادات سليمة' : 'توجد مشاكل'}</div><ul class="checks">${r.checks.map((c) => `<li><span class="st ${c.ok ? 'ok' : 'no'}">${c.ok ? '✔' : '✖'}</span><div><b>${esc(c.name)}</b> <span class="small muted">${c.ms ?? ''}ms</span><div class="small ${c.ok ? 'muted' : 'err'}">${esc(c.detail)}</div></div></li>`).join('')}</ul>`;
  } catch (err) { out.innerHTML = `<div class="err">${esc(err.message)}</div>`; } finally { btn.disabled = false; }
});
$('#siteTry').addEventListener('click', async (e) => {
  const v = $('#testValue').value.trim(); if (!v) return toast('أدخل قيمة تجريبية أولاً', 'bad');
  if (!S.draftOrigId) return toast('احفظ الموقع أولاً، أو استخدم «اختبار الاتصال» مع القيمة', 'bad');
  const btn = e.currentTarget; btn.disabled = true; const out = $('#testOut'); out.classList.remove('hidden'); out.innerHTML = '<div class="muted">جارٍ الاستعلام…</div>';
  try {
    const r = await api('POST', `/api/sites/${encodeURIComponent(S.draftOrigId)}/try`, { value: v });
    out.innerHTML = r.ok ? `<div class="badge ${r.outcome}">${STATUS_AR[r.outcome]}</div> <span class="small muted">${r.ms}ms</span>
      <table class="data" style="margin-top:8px">${Object.entries(r.data || {}).map(([k, val]) => `<tr><th class="mono">${esc(k)}</th><td>${esc(val)}</td></tr>`).join('')}${r.message ? `<tr><th>رسالة</th><td>${esc(r.message)}</td></tr>` : ''}</table>`
      : `<div class="badge failed">فشل</div> <span class="err">${esc(S.meta.errorLabels?.[r.errorType] || r.errorType)}: ${esc(r.error)}</span>`;
  } catch (err) { out.innerHTML = `<div class="err">${esc(err.message)}</div>`; } finally { btn.disabled = false; }
});

/* ======================= رفع Excel ======================= */
const drop = $('#drop');
['dragover', 'dragenter'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, () => drop.classList.remove('over')));
drop.addEventListener('drop', (e) => { e.preventDefault(); if (e.dataTransfer.files[0]) uploadFile(e.dataTransfer.files[0]); });
$('#fileInput').addEventListener('change', (e) => e.target.files[0] && uploadFile(e.target.files[0]));
async function uploadFile(file) {
  $('#fileInfo').textContent = `جارٍ قراءة ${file.name}…`;
  const fd = new FormData(); fd.append('file', file);
  try {
    S.upload = await api('POST', '/api/uploads', fd);
    $('#fileInfo').textContent = `${S.upload.fileName} — ${S.upload.sheets.map((s) => `${s.name}: ${s.rowCount} صف`).join('، ')}`;
    $('#sheetSel').innerHTML = S.upload.sheets.map((s) => `<option>${esc(s.name)}</option>`).join('');
    const best = S.upload.sheets.reduce((a, b) => (b.rowCount > a.rowCount ? b : a));
    $('#sheetSel').value = best.name;
    $('#jobName').value = S.upload.fileName.replace(/\.[^.]+$/, '');
    $('#mapPanel').classList.remove('hidden');
    renderMapping();
  } catch (e) { $('#fileInfo').textContent = 'فشل: ' + e.message; fail(e); }
}
function renderMapping(keepCol) {
  const sh = S.upload.sheets.find((s) => s.name === $('#sheetSel').value);
  if (!keepCol) {
    $('#colSel').innerHTML = sh.headers.map((h) => `<option>${esc(h)}</option>`).join('');
    if (sh.suggestedColumn) $('#colSel').value = sh.suggestedColumn;
    $('#colHint').textContent = sh.suggestedColumn ? `اقتراح تلقائي: «${sh.suggestedColumn}»` : '';
  }
  const col = $('#colSel').value;
  $('#rowCount').textContent = `${sh.rowCount} صف — أول ${sh.sample.length} صفوف`;
  $('#previewTbl').innerHTML = `<thead><tr><th>صف</th>${sh.headers.map((h) => `<th class="${h === col ? 'sel' : ''}">${esc(h)}</th>`).join('')}</tr></thead>
    <tbody>${sh.sample.map((r) => `<tr><td class="muted">${r.rowNumber}</td>${sh.headers.map((h) => `<td class="${h === col ? 'sel mono' : ''}">${esc(r[h])}</td>`).join('')}</tr>`).join('')}</tbody>`;
}
$('#sheetSel').addEventListener('change', () => renderMapping());
$('#colSel').addEventListener('change', () => renderMapping(true));
async function createJob(start) {
  try {
    const job = await api('POST', '/api/jobs', { uploadId: S.upload.uploadId, sheet: $('#sheetSel').value, idColumn: $('#colSel').value, siteId: $('#jobSite').value,
      name: $('#jobName').value.trim(), concurrency: $('#jobConc').value || undefined, reuseHours: Number($('#jobReuse').value || 0), autoStart: start });
    toast(`أُنشئت المهمة: ${job.total} سجل فريد، ${job.duplicates} مكرر`, 'ok');
    S.jobs.set(job.id, job); S.selectedJob = job.id; localStorage.setItem('job', job.id);
    await loadJobs(); go(start ? 'overview' : 'jobs');
  } catch (e) { fail(e); }
}
$('#createStart').addEventListener('click', () => createJob(true));
$('#createOnly').addEventListener('click', () => createJob(false));

/* ======================= المهام ======================= */
async function loadJobs() {
  const list = await api('GET', '/api/jobs');
  S.jobs = new Map(list.map((j) => [j.id, j]));
  if (!S.jobs.has(S.selectedJob)) S.selectedJob = list[0]?.id || '';
  renderJobSelects(); renderOverview(); if (S.view === 'jobs') renderJobs();
}
function renderJobSelects() {
  const opts = [...S.jobs.values()].map((j) => `<option value="${j.id}">${esc(j.name)} — ${STATUS_AR[j.status] || j.status} (${j.done}/${j.total})</option>`).join('');
  $('#ovJob').innerHTML = opts || '<option value="">لا توجد مهام — ارفع ملف Excel</option>'; $('#ovJob').value = S.selectedJob;
  const lv = $('#logJob').value;
  $('#logJob').innerHTML = '<option value="">كل المهام</option>' + [...S.jobs.values()].map((j) => `<option value="${j.id}">${esc(j.name)}</option>`).join('');
  $('#logJob').value = lv;
}
$('#ovJob').addEventListener('change', (e) => { S.selectedJob = e.target.value; localStorage.setItem('job', S.selectedJob); renderOverview(); });
const isActive = (j) => ['running', 'pausing', 'stopping'].includes(j.status);
function progressBar(j) {
  const p = (n) => (j.total ? (n / j.total) * 100 : 0);
  return `<span class="s" style="width:${p(j.counts.success)}%"></span><span class="n" style="width:${p(j.counts.not_found)}%"></span><span class="f" style="width:${p(j.counts.failed)}%"></span>`;
}
const rate = { last: null };
function renderOverview() {
  const j = S.jobs.get(S.selectedJob);
  const set = (id, v) => { $(id).textContent = v; };
  if (!j) { ['#kTotal', '#kSuccess', '#kNotFound', '#kFailed', '#kPending', '#kDup'].forEach((k) => set(k, 0)); $('#ovStatus').textContent = '—'; ['#ovRun', '#ovPause', '#ovStop'].forEach((b) => { $(b).disabled = true; }); return; }
  set('#kTotal', j.total); set('#kSuccess', j.counts.success); set('#kNotFound', j.counts.not_found); set('#kFailed', j.counts.failed);
  set('#kPending', j.counts.pending + j.counts.processing); set('#kDup', j.duplicates);
  $('#ovStatus').className = 'badge ' + j.status; $('#ovStatus').textContent = STATUS_AR[j.status] || j.status;
  $('#ovBar').innerHTML = progressBar(j);
  set('#ovProgressText', `${j.done} من ${j.total} (${j.progress}%) — الموقع: ${j.site_id}`);
  const active = isActive(j);
  $('#ovRun').disabled = active || (j.counts.pending + j.counts.processing === 0);
  $('#ovRun').textContent = j.started_at ? '▶ استكمال' : '▶ تشغيل';
  $('#ovPause').disabled = j.status !== 'running'; $('#ovStop').disabled = !active;
  $('#ovMsg').classList.toggle('hidden', !j.status_message); $('#ovMsg').textContent = j.status_message || '';
  // معدل الإنجاز والوقت المتبقي
  const now = Date.now();
  if (j.status === 'running') {
    if (!rate.last || rate.last.id !== j.id) rate.last = { id: j.id, t: now, done: j.done, r: 0 };
    else if (now - rate.last.t > 3000) { const r = ((j.done - rate.last.done) / (now - rate.last.t)) * 60000; rate.last = { id: j.id, t: now, done: j.done, r: rate.last.r ? rate.last.r * 0.5 + r * 0.5 : r }; }
    const left = j.counts.pending + j.counts.processing;
    set('#ovRate', rate.last.r ? `${rate.last.r.toFixed(0)} سجل/دقيقة — متبقٍ تقريباً ${Math.ceil(left / rate.last.r)} دقيقة` : '');
  } else set('#ovRate', '');
}
async function jobAction(id, action) {
  try {
    if (action === 'delete') { if (!confirm('حذف المهمة ونتائجها نهائياً؟')) return; await api('DELETE', '/api/jobs/' + id); }
    else await api('POST', `/api/jobs/${id}/${action}`);
    await loadJobs();
  } catch (e) { fail(e); }
}
$('#ovRun').addEventListener('click', () => jobAction(S.selectedJob, 'start'));
$('#ovPause').addEventListener('click', () => jobAction(S.selectedJob, 'pause'));
$('#ovStop').addEventListener('click', () => jobAction(S.selectedJob, 'stop'));

function renderJobs() {
  const list = [...S.jobs.values()];
  $('#jobList').innerHTML = list.length ? list.map((j) => `<div class="panel job-card" style="box-shadow:none">
    <div><div class="row"><b>${esc(j.name)}</b><span class="badge ${j.status}">${STATUS_AR[j.status] || j.status}</span><span class="small muted">${esc(j.site_id)} · ${esc(j.file_name || '')} · عمود «${esc(j.id_column)}» · ${fmtTime(j.created_at)}</span></div>
      <div class="progress" style="margin:8px 0">${progressBar(j)}</div>
      <div class="small muted">${j.done}/${j.total} · نجاح ${j.counts.success} · لا توجد بيانات ${j.counts.not_found} · فشل ${j.counts.failed} · مكرر ${j.duplicates}${j.reused ? ' · من نتائج سابقة ' + j.reused : ''}${j.status_message ? ' · ' + esc(j.status_message) : ''}</div></div>
    <div class="row">
      ${isActive(j) ? `<button class="btn sm warn" data-act="pause" data-id="${j.id}">⏸ إيقاف مؤقت</button><button class="btn sm danger" data-act="stop" data-id="${j.id}">■ إيقاف</button>`
        : `${j.counts.pending ? `<button class="btn sm ok" data-act="start" data-id="${j.id}">▶ ${j.started_at ? 'استكمال' : 'تشغيل'}</button>` : ''}${j.counts.failed ? `<button class="btn sm" data-act="retry-failed" data-id="${j.id}">↻ إعادة الفاشلة</button>` : ''}<button class="btn sm danger" data-act="delete" data-id="${j.id}">حذف</button>`}
      <button class="btn sm" data-view-res="${j.id}">النتائج</button>
      <a class="btn sm primary" href="/api/jobs/${j.id}/export">⤓ Excel</a>
    </div></div>`).join('') : '<div class="empty">لا توجد مهام بعد. ابدأ من «رفع ملف Excel».</div>';
  if (S.res.jobId && S.jobs.has(S.res.jobId)) loadResults();
}
$('#jobList').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.act) jobAction(b.dataset.id, b.dataset.act);
  if (b.dataset.viewRes) { S.res = { jobId: b.dataset.viewRes, status: '', q: '', page: 1 }; $('#resSearch').value = ''; $$('#resTabs button').forEach((x) => x.classList.toggle('active', !x.dataset.st)); loadResults(); $('#resultsPanel').scrollIntoView({ behavior: 'smooth' }); }
});
async function loadResults() {
  const { jobId, status, q, page } = S.res; if (!jobId) return;
  const j = S.jobs.get(jobId);
  $('#resultsPanel').classList.remove('hidden');
  $('#resTitle').textContent = 'النتائج: ' + (j?.name || '');
  $('#exportBtn').href = `/api/jobs/${jobId}/export`;
  const r = await api('GET', `/api/jobs/${jobId}/items?status=${status}&q=${encodeURIComponent(q)}&page=${page}&pageSize=100`);
  $('#resTbl tbody').innerHTML = r.items.map((it) => `<tr>
    <td>${it.row_number}</td><td class="mono">${esc(it.query_value)}</td><td>${esc(it.query_status)}</td><td>${esc(it.entity_name)}</td>
    <td class="mono">${esc(it.expiry_date)}</td><td class="small mono nowrap">${fmtTime(it.queried_at)}</td><td><span class="badge ${it.status}">${STATUS_AR[it.status] || it.status}</span></td>
    <td class="small ${it.status === 'failed' ? 'err' : 'muted'}">${it.status === 'failed' ? esc((S.meta.errorLabels?.[it.error_type] || it.error_type || '') + ': ' + (it.error_message || '')) : esc(it.status === 'not_found' ? '' : it.error_message || '')}</td>
    <td>${it.attempts || ''}</td></tr>`).join('') || '<tr><td colspan="9" class="empty">لا توجد سجلات</td></tr>';
  const pages = Math.max(1, Math.ceil(r.total / r.pageSize));
  $('#resInfo').textContent = `${r.total} سجل — صفحة ${r.page} من ${pages}`;
  $('#resPrev').disabled = r.page <= 1; $('#resNext').disabled = r.page >= pages;
}
$('#resTabs').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; $$('#resTabs button').forEach((x) => x.classList.toggle('active', x === b)); S.res.status = b.dataset.st; S.res.page = 1; loadResults(); });
let searchT; $('#resSearch').addEventListener('input', (e) => { clearTimeout(searchT); searchT = setTimeout(() => { S.res.q = e.target.value.trim(); S.res.page = 1; loadResults(); }, 300); });
$('#resPrev').addEventListener('click', () => { S.res.page--; loadResults(); });
$('#resNext').addEventListener('click', () => { S.res.page++; loadResults(); });

/* ======================= السجل ======================= */
const logLine = (l) => `<div class="${l.level}"><span class="t">${fmtTime(l.ts).slice(-8)}</span> ${l.worker ? `<span class="w">[${esc(l.worker)}]</span> ` : ''}${esc(l.message)}${l.meta?.screenshot ? ` <span class="t">(لقطة: ${esc(l.meta.screenshot.split('/').pop())})</span>` : ''}</div>`;
async function loadLogs(reset) {
  const params = new URLSearchParams({ jobId: $('#logJob').value, level: $('#logLevel').value, q: $('#logQ').value.trim(), limit: 300 });
  if (!reset && S.logs.length) params.set('beforeId', S.logs.at(-1).id);
  const rows = await api('GET', '/api/logs?' + params);
  S.logs = reset ? rows : S.logs.concat(rows);
  $('#logBox').innerHTML = S.logs.map(logLine).join('') || '<div class="t">لا توجد سجلات</div>';
}
['#logJob', '#logLevel'].forEach((s) => $(s).addEventListener('change', () => loadLogs(true)));
let logT; $('#logQ').addEventListener('input', () => { clearTimeout(logT); logT = setTimeout(() => loadLogs(true), 300); });
$('#logRefresh').addEventListener('click', () => loadLogs(true));
$('#logMore').addEventListener('click', () => loadLogs(false));
function onLiveLog(l) {
  const ov = $('#ovLog');
  if (!S.selectedJob || !l.jobId || l.jobId === S.selectedJob) {
    ov.insertAdjacentHTML('afterbegin', logLine(l));
    while (ov.children.length > 150) ov.lastChild.remove();
  }
  if (S.view === 'logs' && $('#logLive').checked) {
    const fj = $('#logJob').value, fl = $('#logLevel').value, fq = $('#logQ').value.trim();
    if ((!fj || l.jobId === fj) && (!fl || l.level === fl) && (!fq || l.message.includes(fq))) { S.logs.unshift(l); $('#logBox').insertAdjacentHTML('afterbegin', logLine(l)); }
  }
}

/* ======================= التحقق اليدوي ======================= */
function showCaptcha() {
  const c = S.captchas[0];
  $('#captchaModal').classList.toggle('show', !!c);
  if (!c) return;
  $('#capImg').src = c.image || ''; $('#capImg').classList.toggle('hidden', !c.image);
  $('#capInfo').textContent = `الموقع: ${c.siteId} — العامل: ${c.worker || '-'} — الصفحة: ${c.context === 'login' ? 'تسجيل الدخول' : 'الاستعلام'}`;
  $('#capQueue').textContent = S.captchas.length > 1 ? `${S.captchas.length - 1} طلب آخر بالانتظار` : '';
  $('#capAnswer').value = ''; $('#capAnswer').focus();
}
async function answerCaptcha(cancel) {
  const c = S.captchas[0]; if (!c) return;
  try { await api('POST', '/api/captcha/' + c.id, cancel ? { cancel: true } : { answer: $('#capAnswer').value }); } catch (e) { fail(e); }
  S.captchas = S.captchas.filter((x) => x.id !== c.id); showCaptcha();
}
$('#capSend').addEventListener('click', () => answerCaptcha(false));
$('#capCancel').addEventListener('click', () => answerCaptcha(true));
$('#capAnswer').addEventListener('keydown', (e) => { if (e.key === 'Enter') answerCaptcha(false); });

/* ======================= البث المباشر ======================= */
function connect() {
  const es = new EventSource('/api/events');
  const conn = $('#conn');
  es.onopen = () => { conn.className = 'conn on'; conn.lastElementChild.textContent = 'متصل — تحديث مباشر'; loadJobs().catch(() => {}); api('GET', '/api/captcha/pending').then((l) => { S.captchas = l; showCaptcha(); }); };
  es.onerror = () => { conn.className = 'conn off'; conn.lastElementChild.textContent = 'انقطع الاتصال — إعادة المحاولة…'; };
  es.addEventListener('log', (e) => onLiveLog(JSON.parse(e.data)));
  es.addEventListener('job', (e) => {
    const j = JSON.parse(e.data); const isNew = !S.jobs.has(j.id); S.jobs.set(j.id, j);
    if (isNew) renderJobSelects();
    else { const o = $(`#ovJob option[value="${j.id}"]`); if (o) o.textContent = `${j.name} — ${STATUS_AR[j.status] || j.status} (${j.done}/${j.total})`; }
    if (j.id === S.selectedJob) renderOverview();
    if (S.view === 'jobs') { clearTimeout(S._jt); S._jt = setTimeout(renderJobs, 250); }
  });
  es.addEventListener('captcha', (e) => { S.captchas.push(JSON.parse(e.data)); showCaptcha(); toast('مطلوب إدخال رمز تحقق يدوياً'); });
  es.addEventListener('captcha-resolved', (e) => { const { id } = JSON.parse(e.data); S.captchas = S.captchas.filter((c) => c.id !== id); showCaptcha(); });
}

(async function init() {
  try {
    S.meta = await api('GET', '/api/meta');
    await loadSites(); await loadJobs();
    const logs = await api('GET', '/api/logs?limit=80' + (S.selectedJob ? '&jobId=' + S.selectedJob : ''));
    $('#ovLog').innerHTML = logs.map(logLine).join('');
  } catch (e) { fail(e); }
  connect();
  go(TITLES[location.hash.slice(1)] ? location.hash.slice(1) : 'overview');
})();
