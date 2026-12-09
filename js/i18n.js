/* Interface language: Arabic (source) ⇄ English.
   The page is written in Arabic. In English mode, interface text is swapped for its English
   phrase from the table below — exact phrases only, never word by word — so names and values
   that come from the user's Excel file are never altered. Elements marked data-keep (file
   data, the logo, the credit) are skipped entirely. */
(function () {
  'use strict';
  const DICT = window.I18N_EN || { full: {}, runs: {} }; // js/i18n.en.js
  const FULL = DICT.full, RUNS = DICT.runs;
  const AR_RUN = /[ء-غـ-ٰٟ-ۓ]+(?:[  ]+[ء-غـ-ٰٟ-ۓ]+)*/g;
  const PUNCT = { '،': ',', '؛': ';', '؟': '?', '«': '"', '»': '"' };
  const ATTRS = ['placeholder', 'title', 'aria-label'];
  const origText = new WeakMap(), setText = new WeakMap(), origAttr = new WeakMap();
  let lang = 'ar';

  function tr(text) {
    if (!text) return text;
    const key = text.replace(/\s+/g, ' ').trim();
    if (!key || !/[؀-ۿ]/.test(key)) return text;
    if (FULL[key]) return text.replace(key, FULL[key]);
    let changed = false;
    const out = text.replace(AR_RUN, (run) => (RUNS[run] ? ((changed = true), RUNS[run]) : run));
    return changed && !/[ء-ي]/.test(out) ? out.replace(/[،؛؟«»]/g, (c) => PUNCT[c]) : out;
  }
  const t = (s) => (lang === 'en' ? tr(s) : s);
  const skip = (el) => !el || !!el.closest('[data-keep], script, style, pre');

  function trTextNode(n) {
    const el = n.parentElement;
    if (skip(el)) return;
    if (!origText.has(n)) origText.set(n, n.nodeValue);
    const out = lang === 'en' ? tr(origText.get(n)) : origText.get(n);
    if (n.nodeValue !== out) { setText.set(n, out); n.nodeValue = out; }
  }
  function trAttrs(el) {
    if (skip(el)) return;
    let o = origAttr.get(el);
    for (const a of ATTRS) {
      if (!el.hasAttribute(a)) continue;
      if (!o) { o = {}; origAttr.set(el, o); }
      if (!(a in o)) o[a] = el.getAttribute(a);
      const v = lang === 'en' ? tr(o[a]) : o[a];
      if (el.getAttribute(a) !== v) el.setAttribute(a, v);
    }
  }
  function trTree(root) {
    if (root.nodeType === 3) return trTextNode(root);
    if (root.nodeType !== 1) return;
    trAttrs(root);
    root.querySelectorAll('*').forEach(trAttrs);
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = w.nextNode())) trTextNode(n);
  }
  new MutationObserver((muts) => {
    for (const m of muts) {
      if (m.type === 'characterData') {
        if (setText.get(m.target) === m.target.nodeValue) continue;
        origText.set(m.target, m.target.nodeValue); // the app wrote new source text
        trTextNode(m.target);
      } else if (m.type === 'attributes') {
        const o = origAttr.get(m.target);
        const cur = m.target.getAttribute(m.attributeName);
        if (cur === null) continue;
        if (!o) trAttrs(m.target); // attribute added to an element that had none
        else if (cur !== (lang === 'en' ? tr(o[m.attributeName] || '') : o[m.attributeName])) { o[m.attributeName] = cur; trAttrs(m.target); }
      } else m.addedNodes.forEach(trTree);
    }
  }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });

  const btn = document.getElementById('langBtn');
  const TITLE_AR = document.title;
  function setLang(l, redraw) {
    lang = l;
    document.documentElement.lang = l;
    document.documentElement.dir = l === 'en' ? 'ltr' : 'rtl';
    document.title = l === 'en' ? tr(TITLE_AR) : TITLE_AR;
    btn.querySelector('.lang-lbl').textContent = l === 'en' ? 'ع' : 'EN';
    btn.setAttribute('aria-label', l === 'en' ? 'التحويل إلى العربية' : 'Switch to English');
    trTree(document.body);
    try { localStorage.setItem('nsp-lang', l); } catch (e) { /* storage unavailable */ }
    if (redraw) document.dispatchEvent(new CustomEvent('ui:redraw'));
  }
  btn.addEventListener('click', () => setLang(lang === 'en' ? 'ar' : 'en', true));
  let saved = 'ar';
  try { saved = localStorage.getItem('nsp-lang') || 'ar'; } catch (e) { /* ignore */ }
  if (saved === 'en') setLang('en');

  window.I18N = { t, get lang() { return lang; } };
})();
