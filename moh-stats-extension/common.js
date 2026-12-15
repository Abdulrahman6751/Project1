/* أدوات مشتركة بين النافذة المنبثقة وسكربت الصفحة. لا تعدّل هنا إلا عند الحاجة. */
(function () {
  const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';
  const FA_DIGITS = '۰۱۲۳۴۵۶۷۸۹';

  function latinDigits(s) {
    return String(s).replace(/[٠-٩۰-۹]/g, (ch) => {
      const i = AR_DIGITS.indexOf(ch);
      return String(i >= 0 ? i : FA_DIGITS.indexOf(ch));
    });
  }

  // توحيد النص للمطابقة: يحذف التشكيل والتطويل، يوحّد الهمزات والتاء المربوطة والياء، ويحذف المسافات والرموز
  function norm(s) {
    if (s === null || s === undefined) return '';
    return latinDigits(String(s))
      .toLowerCase()
      .replace(/[ً-ٰٟـ]/g, '')
      .replace(/[أإآٱ]/g, 'ا')
      .replace(/ة/g, 'ه')
      .replace(/ى/g, 'ي')
      .replace(/ؤ/g, 'و')
      .replace(/ئ/g, 'ي')
      .replace(/[^\p{L}\p{N}]+/gu, '');
  }

  const pad = (n) => String(n).padStart(2, '0');
  const isoOf = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
  const isoParts = (iso) => iso.split('-').map(Number);

  function todayISO() {
    const t = new Date();
    return isoOf(t.getFullYear(), t.getMonth() + 1, t.getDate());
  }

  function validISO(y, m, d) {
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
  }

  function formatGregorian(iso, fmt) {
    const [y, m, d] = isoParts(iso);
    return (fmt || 'dd/mm/yyyy').replace('dd', pad(d)).replace('mm', pad(m)).replace('yyyy', String(y));
  }

  function hijriParts(iso, calendar) {
    const [y, m, d] = isoParts(iso);
    const f = new Intl.DateTimeFormat(`en-u-ca-${calendar || 'islamic-umalqura'}-nu-latn`, {
      day: 'numeric', month: 'numeric', year: 'numeric', timeZone: 'UTC',
    });
    const p = {};
    for (const part of f.formatToParts(new Date(Date.UTC(y, m - 1, d, 12)))) p[part.type] = part.value;
    return { y: Number(p.year), m: Number(p.month), d: Number(p.day) };
  }

  function formatHijri(iso, calendar) {
    const h = hijriParts(iso, calendar);
    return `${pad(h.d)}/${pad(h.m)}/${h.y}`;
  }

  // تحويل هجري → ميلادي بالبحث حول تاريخ تقريبي
  function hijriToISO(hy, hm, hd, calendar) {
    const approxDays = (hy - 1) * 354.36707 + (hm - 1) * 29.530588 + (hd - 1);
    const base = Date.UTC(622, 6, 16) + approxDays * 86400000;
    for (let off = -45; off <= 45; off++) {
      const dt = new Date(base + off * 86400000);
      const iso = isoOf(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
      const h = hijriParts(iso, calendar);
      if (h.y === hy && h.m === hm && h.d === hd) return iso;
    }
    return null;
  }

  // يفهم: 16/12/2026 ، 16-12-2026 ، 2026-12-16 ، 07/07/1448 (هجري) . يرجع YYYY-MM-DD أو null
  function parseDateText(s, calendar) {
    if (s === null || s === undefined) return null;
    const t = latinDigits(String(s)).trim();
    const m = t.match(/(\d{1,4})\s*[\/\-.]\s*(\d{1,2})\s*[\/\-.]\s*(\d{1,4})/);
    if (!m) return null;
    let y, mo, d;
    if (m[1].length === 4) { y = +m[1]; mo = +m[2]; d = +m[3]; }
    else if (m[3].length === 4) { d = +m[1]; mo = +m[2]; y = +m[3]; }
    else return null;
    if (y >= 1300 && y <= 1600) return hijriToISO(y, mo, d, calendar);
    if (y < 1900 || y > 2200 || !validISO(y, mo, d)) return null;
    return isoOf(y, mo, d);
  }

  // قيمة خلية إكسل (Date أو رقم تسلسلي أو نص) → YYYY-MM-DD
  function parseDateCell(v, calendar) {
    if (v === null || v === undefined || v === '') return null;
    if (v instanceof Date && !isNaN(v)) {
      // SheetJS ينشئ التاريخ بالتوقيت المحلي؛ نقرّب لأقرب يوم
      const dt = new Date(v.getTime() + 12 * 3600000);
      return isoOf(dt.getFullYear(), dt.getMonth() + 1, dt.getDate());
    }
    if (typeof v === 'number' && v > 20000 && v < 80000) {
      const dt = new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 86400000);
      return isoOf(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
    }
    return parseDateText(v, calendar);
  }

  // فحص صيغة الرقم دون تعديله: يقبل أعداداً صحيحة ≥ 0 فقط
  function checkNumber(raw) {
    if (raw === null || raw === undefined || String(raw).trim() === '') return { ok: false, empty: true };
    if (typeof raw === 'number') {
      return Number.isInteger(raw) && raw >= 0 ? { ok: true, text: String(raw) } : { ok: false, reason: 'ليس عدداً صحيحاً موجباً' };
    }
    const t = latinDigits(String(raw)).trim();
    if (/^\d+$/.test(t)) return { ok: true, text: t.replace(/^0+(?=\d)/, '') };
    return { ok: false, reason: 'صيغة غير صحيحة' };
  }

  // اشتباه بيانات شخصية في قيمة: رقم هوية/إقامة (10 أرقام يبدأ بـ1 أو 2) أو جوال
  function looksPersonal(raw) {
    const t = latinDigits(String(raw ?? '')).replace(/\s/g, '');
    return /^[12]\d{9}$/.test(t) || /^(05|9665|\+9665)\d{8}$/.test(t);
  }

  globalThis.MOH_UTIL = {
    norm, latinDigits, isoOf, todayISO, formatGregorian, formatHijri, hijriParts,
    hijriToISO, parseDateText, parseDateCell, checkNumber, looksPersonal,
  };
})();
