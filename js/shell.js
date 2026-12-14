/* Page shell: sidebar navigation between views, light/dark theme, top-bar file chip.
   It only shows and hides existing sections; all analysis stays in app.js / engine.js. */
(function () {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s);
  const TITLES = { dash: 'لوحة التحكم', upload: 'تحليل ملف جديد', data: 'قاعدة البيانات التفصيلية', ai: 'المساعد الذكي', report: 'التقارير والتصدير', cq: 'التحقق من التأمين الصحي (كابتشا)', admin: 'لوحة الإدارة', batch: 'مراقب العمليات الدفعية' };
  const FREE = ['upload', 'cq', 'admin', 'batch']; // views that do not need an analysed file
  const results = $('#results');
  const navBtns = [...document.querySelectorAll('#nav [data-view]')];
  const fmtN = (n) => Number(n || 0).toLocaleString('ar-SA-u-nu-latn');

  function go(view) {
    if (!FREE.includes(view) && results.hidden) view = 'upload';
    document.querySelectorAll('.view').forEach((v) => v.classList.toggle('on', v.id === 'v-' + view));
    navBtns.forEach((b) => { b.classList.toggle('on', b.dataset.view === view); b.setAttribute('aria-current', b.dataset.view === view ? 'page' : 'false'); });
    $('#viewTitle').textContent = TITLES[view];
    document.dispatchEvent(new CustomEvent('ui:view', { detail: view }));
  }
  const current = () => (document.querySelector('.view.on') || { id: 'v-upload' }).id.slice(2);
  navBtns.forEach((b) => b.addEventListener('click', () => { go(b.dataset.view); window.scrollTo({ top: 0 }); }));

  // results shown / hidden by app.js → enable result views and the report button
  new MutationObserver(() => {
    const has = !results.hidden;
    navBtns.forEach((b) => { if (!FREE.includes(b.dataset.view)) b.disabled = !has; });
    $('#btnReport').hidden = !has;
    $('#fileChip').hidden = !has;
    $('#navPatients').hidden = !has;
    if (!has && !FREE.includes(current())) go('upload');
  }).observe(results, { attributes: true, attributeFilter: ['hidden'] });

  document.addEventListener('ui:analysis', (e) => {
    const { fileName, stats } = e.detail;
    $('#fileName').textContent = fileName;
    $('#fileMeta').textContent = `${fmtN(stats.sheets)} أوراق · ${fmtN(stats.totalRows)} سجل`;
    $('#navPatients').textContent = fmtN(stats.patients);
  });

  /* ---------- theme ---------- */
  const themeBtn = $('#themeBtn');
  function setTheme(th, redraw) {
    document.documentElement.dataset.theme = th;
    themeBtn.querySelector('use').setAttribute('href', th === 'dark' ? '#i-sun' : '#i-moon');
    themeBtn.setAttribute('aria-label', th === 'dark' ? 'الوضع الفاتح' : 'الوضع الداكن');
    try { localStorage.setItem('nsp-theme', th); } catch (e) { /* storage unavailable */ }
    if (redraw) document.dispatchEvent(new CustomEvent('ui:redraw'));
  }
  setTheme(document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');
  themeBtn.addEventListener('click', () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark', true));

  window.UIShell = { go };
})();
