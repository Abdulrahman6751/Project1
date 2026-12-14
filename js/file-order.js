/* Order of the uploaded numbers — shared by «التحقق من التأمين الصحي (كابتشا)» and «مراقب العمليات الدفعية».
 *  - every number keeps the sheet and the Excel row it first appears on (row 5 stays «5», not «1»);
 *  - the list follows the file (sheet by sheet, top to bottom) unless the employee sorts it by name or number.
 */
(function (root) {
  'use strict';
  /** Give each item its sheet / Excel row (from item.src) and put the list in file order. */
  function inFileOrder(items, R) {
    const sheetIdx = new Map((R.sheets || []).map((s, i) => [s.name, i]));
    for (const x of items) {
      const s = (x.src || [])[0] || {};
      x.sheet = s.sheet || ''; x.row = Number(s.row) || 0; x.sheetIdx = sheetIdx.has(x.sheet) ? sheetIdx.get(x.sheet) : 999;
    }
    return items.sort(byRow);
  }
  const byRow = (a, b) => a.sheetIdx - b.sheetIdx || a.row - b.row;
  const ar = new Intl.Collator('ar', { sensitivity: 'base', numeric: true });
  /** Sort in place: key 'row' | 'name' | 'id', dir 1 / -1. Empty names go last. */
  function sortItems(items, key, dir) {
    const d = dir === -1 ? -1 : 1;
    const cmp = key === 'name' ? (a, b) => (!a.name - !b.name) || d * ar.compare(a.name, b.name) || byRow(a, b)
      : key === 'id' ? (a, b) => d * String(a.id || '').localeCompare(String(b.id || ''), 'en', { numeric: true }) || byRow(a, b)
      : (a, b) => d * byRow(a, b);
    return items.sort(cmp);
  }
  /** «12» — or «Sheet2 · 12» when the file has numbers on more than one sheet. */
  const multiSheet = (items) => new Set(items.map((x) => x.sheet)).size > 1;
  const rowLabel = (x, multi) => (x.row ? (multi && x.sheet ? `${x.sheet} · ${x.row}` : String(x.row)) : '—');
  root.FileOrder = { inFileOrder, sortItems, multiSheet, rowLabel };
})(typeof window !== 'undefined' ? window : globalThis);
