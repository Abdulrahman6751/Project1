'use strict';
/**
 * بيانات تجريبية ثابتة (حتمية) للموقع التجريبي.
 * تُولَّد بمولد أرقام عشوائية ذي بذرة ثابتة، فتبقى نفس السجلات في كل تشغيل،
 * مما يسمح للاختبارات بمعرفة النتائج المتوقعة مسبقاً.
 */

function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const FIRST = ['محمد', 'أحمد', 'عبدالله', 'خالد', 'فهد', 'سارة', 'نورة', 'ريم', 'يوسف', 'عمر', 'ليلى', 'هند', 'سلمان', 'مريم', 'إبراهيم', 'جواد', 'رانيا', 'كريم', 'أنس', 'دانة'];
const LAST = ['العتيبي', 'القحطاني', 'الشمري', 'المطيري', 'الحربي', 'الدوسري', 'الزهراني', 'الغامدي', 'السبيعي', 'العنزي', 'خان', 'حسن', 'سليمان', 'المصري', 'فرحات'];
const COMPANIES = ['شركة التعاونية للتأمين', 'بوبا العربية للتأمين التعاوني', 'ميدغلف للتأمين', 'الراجحي للتأمين التكافلي', 'ملاذ للتأمين', 'الدرع العربي للتأمين', 'سلامة للتأمين التعاوني', 'ولاء للتأمين'];
const STATUSES = [['ساري', 0.62], ['منتهي', 0.22], ['موقوف', 0.1], ['ملغى', 0.06]];
const CLASSES = ['VIP', 'A', 'B', 'C'];

function pickWeighted(rnd, list) {
  let r = rnd();
  for (const [v, w] of list) { if ((r -= w) <= 0) return v; }
  return list[list.length - 1][0];
}
const pick = (rnd, arr) => arr[Math.floor(rnd() * arr.length)];
const pad = (n, l) => String(n).padStart(l, '0');

function fmtDate(d) { return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1, 2)}-${pad(d.getUTCDate(), 2)}`; }

function buildBeneficiaries(count = 600) {
  const rnd = mulberry32(20261209);
  const byId = new Map();
  while (byId.size < count) {
    const prefix = rnd() < 0.55 ? '1' : '2';
    const id = prefix + pad(Math.floor(rnd() * 1e9), 9);
    if (byId.has(id)) continue;
    const status = pickWeighted(rnd, STATUSES);
    const base = Date.UTC(2026, 11, 9);
    const offsetDays = status === 'ساري' ? 20 + Math.floor(rnd() * 700) : -(5 + Math.floor(rnd() * 600));
    byId.set(id, {
      idNumber: id,
      name: `${pick(rnd, FIRST)} ${pick(rnd, FIRST)} ${pick(rnd, LAST)}`,
      nationality: prefix === '1' ? 'سعودي' : pick(rnd, ['مصري', 'هندي', 'باكستاني', 'يمني', 'سوداني', 'فلبيني', 'أردني']),
      status,
      company: pick(rnd, COMPANIES),
      policyNumber: `POL-${pad(Math.floor(rnd() * 1e7), 7)}`,
      coverageClass: pick(rnd, CLASSES),
      // بعض السجلات الملغاة لا تحمل تاريخ انتهاء (لاختبار "إن توفر")
      expiryDate: status === 'ملغى' && rnd() < 0.5 ? '' : fmtDate(new Date(base + offsetDays * 86400000)),
    });
  }
  return byId;
}

const CR_STATUSES = [['نشط', 0.7], ['منتهي', 0.2], ['معلّق', 0.1]];
const CR_PREFIX = ['مؤسسة', 'شركة', 'مصنع', 'مكتب'];
const CR_WORDS = ['النخبة', 'الريادة', 'الأفق', 'الجوف', 'الشمال', 'البناء الحديث', 'التقنية المتقدمة', 'الواحة', 'السنابل', 'الإتقان'];

function buildCommercialRecords(count = 250) {
  const rnd = mulberry32(777);
  const byId = new Map();
  while (byId.size < count) {
    const id = '7' + pad(Math.floor(rnd() * 1e9), 9);
    if (byId.has(id)) continue;
    const status = pickWeighted(rnd, CR_STATUSES);
    const offsetDays = status === 'نشط' ? 30 + Math.floor(rnd() * 900) : -(10 + Math.floor(rnd() * 400));
    byId.set(id, {
      crNumber: id,
      companyName: `${pick(rnd, CR_PREFIX)} ${pick(rnd, CR_WORDS)} ${pick(rnd, ['للتجارة', 'للمقاولات', 'للخدمات', 'للصناعة'])}`,
      status,
      city: pick(rnd, ['سكاكا', 'الرياض', 'جدة', 'الدمام', 'تبوك', 'القريات']),
      expiryDate: fmtDate(new Date(Date.UTC(2026, 11, 9) + offsetDays * 86400000)),
    });
  }
  return byId;
}

const beneficiaries = buildBeneficiaries();
const commercialRecords = buildCommercialRecords();

module.exports = { beneficiaries, commercialRecords, mulberry32 };
