/*
 * محرك تحليل مراجعي المستشفى — استخراج المرضى غير السعوديين
 * Pure analysis engine. Works in the browser (window.PatientEngine) and in Node (module.exports).
 * No data leaves the machine: everything runs locally on the parsed workbook.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PatientEngine = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* ------------------------------------------------------------------ *
   * Text normalisation
   * ------------------------------------------------------------------ */
  function normText(v) {
    if (v === null || v === undefined) return '';
    return String(v)
      .normalize('NFKC')
      .replace(/[ً-ٰٟـ]/g, '') // tashkeel + tatweel
      .replace(/[أإآٱ]/g, 'ا')
      .replace(/ى/g, 'ي')
      .replace(/ة/g, 'ه')
      .replace(/ؤ/g, 'و')
      .replace(/ئ/g, 'ي')
      .toLowerCase()
      .replace(/[‌-‏‪-‮]/g, '')
      .replace(/[.,،؛;:_\-–—/\\|()\[\]{}"'`#*+&!؟?]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function cleanDisplay(v) {
    if (v === null || v === undefined) return '';
    return String(v).replace(/[‌-‏‪-‮]/g, '').replace(/\s+/g, ' ').trim();
  }

  // Values that mean "no data" — never treated as real data.
  const EMPTY_VALUES = new Set(
    ['', '-', '--', '---', '_', 'na', 'n a', 'null', 'none', 'nil', 'nan', 'undefined',
      'غير محدد', 'غير معروف', 'غير معروفه', 'لا يوجد', 'لايوجد', 'unknown', 'not available', 'غير متوفر', 'x', '?', '.']
      .map(normText)
  );
  // normText('-') === '' so the dash variants collapse to empty already.
  function isEmptyVal(v) {
    if (v === null || v === undefined) return true;
    if (v instanceof Date) return isNaN(v.getTime());
    return EMPTY_VALUES.has(normText(v));
  }

  /* ------------------------------------------------------------------ *
   * Field definitions (column detection)
   * ------------------------------------------------------------------ */
  const FIELDS = [
    { key: 'name', label: 'اسم المريض', syn: ['اسم المريض', 'الاسم', 'الاسم الكامل', 'اسم المراجع', 'المريض', 'اسم المريض الكامل', 'الاسم الرباعي', 'الاسم الثلاثي', 'patient name', 'name', 'full name', 'patient', 'patient full name', 'pt name', 'patient name ar', 'patient name en', 'الاسم عربي', 'الاسم انجليزي'] },
    { key: 'mrn', label: 'رقم الملف الطبي (MRN)', syn: ['mrn', 'رقم الملف', 'رقم الملف الطبي', 'الملف الطبي', 'الملف', 'file no', 'file number', 'file', 'medical record number', 'medical record no', 'medical record', 'mr no', 'mrn no', 'mr', 'رقم السجل الطبي', 'patient id', 'patient no', 'patient number', 'رقم المريض', 'hospital number', 'hospital no', 'mr number'] },
    { key: 'idNumber', label: 'رقم الهوية / الإقامة', syn: ['رقم الهويه', 'الهويه', 'رقم الاقامه', 'الاقامه', 'رقم الهويه او الاقامه', 'الهويه الاقامه', 'رقم الهويه الاقامه', 'الهويه او الاقامه', 'رقم الهويه الوطنيه', 'الهويه الوطنيه', 'السجل المدني', 'رقم السجل المدني', 'national id', 'id', 'id no', 'id number', 'iqama', 'iqama no', 'iqama number', 'iqama id', 'civil id', 'document number', 'document no', 'رقم الوثيقه', 'passport', 'passport no', 'رقم الجواز', 'رقم جواز السفر', 'رقم الحدود', 'رقم حدود', 'border number', 'border no', 'border id'] },
    { key: 'nationality', label: 'الجنسية', syn: ['الجنسيه', 'جنسيه', 'جنسيه المريض', 'nationality', 'nation', 'country', 'الدوله', 'nat', 'patient nationality', 'citizenship'] },
    { key: 'age', label: 'العمر', syn: ['العمر', 'السن', 'age', 'age years', 'العمر بالسنوات', 'age y', 'patient age'] },
    { key: 'dob', label: 'تاريخ الميلاد', syn: ['تاريخ الميلاد', 'الميلاد', 'date of birth', 'dob', 'birth date', 'birthdate', 'birthday'] },
    { key: 'gender', label: 'الجنس', syn: ['الجنس', 'النوع', 'gender', 'sex', 'ذكر انثي'] },
    { key: 'mobile', label: 'رقم الجوال', syn: ['الجوال', 'رقم الجوال', 'الهاتف', 'رقم الهاتف', 'mobile', 'phone', 'mobile no', 'mobile number', 'phone number', 'phone no', 'tel', 'telephone', 'contact', 'رقم التواصل', 'contact number', 'contact no', 'cell', 'cell phone', 'الموبايل', 'رقم الموبايل'] },
    { key: 'department', label: 'القسم الطبي', syn: ['القسم', 'القسم الطبي', 'department', 'dept', 'speciality', 'specialty', 'التخصص', 'section', 'unit', 'الوحده', 'department name', 'اسم القسم', 'service', 'الخدمه'] },
    { key: 'clinic', label: 'العيادة', syn: ['العياده', 'clinic', 'clinic name', 'اسم العياده', 'location', 'الموقع', 'العيادات'] },
    { key: 'doctor', label: 'الطبيب المعالج', syn: ['الطبيب', 'اسم الطبيب', 'الطبيب المعالج', 'doctor', 'doctor name', 'physician', 'consultant', 'الاستشاري', 'attending physician', 'attending', 'dr', 'dr name', 'treating doctor', 'الطبيب الاستشاري'] },
    { key: 'visitDate', label: 'تاريخ الزيارة', syn: ['تاريخ الزياره', 'تاريخ المراجعه', 'التاريخ', 'visit date', 'date', 'admission date', 'تاريخ الدخول', 'تاريخ التنويم', 'appointment date', 'تاريخ الموعد', 'encounter date', 'visit date time', 'تاريخ ووقت الزياره', 'service date', 'تاريخ الخدمه'] },
    { key: 'visitType', label: 'نوع الزيارة', syn: ['نوع الزياره', 'نوع المراجعه', 'visit type', 'encounter type', 'patient type', 'نوع المريض', 'type', 'نوع الحاله', 'case type', 'نوع الخدمه'] },
    { key: 'insurer', label: 'شركة التأمين', syn: ['شركه التامين', 'التامين', 'اسم شركه التامين', 'insurance', 'insurance company', 'payer', 'payor', 'الجهه الضامنه', 'company', 'الشركه', 'insurance name', 'جهه الدفع', 'sponsor', 'insurance provider', 'insurer', 'شركه التامين الصحي', 'payer name', 'الجهه الدافعه'] },
    { key: 'policyNo', label: 'رقم بوليصة التأمين', syn: ['رقم البوليصه', 'رقم بوليصه التامين', 'البوليصه', 'بوليصه التامين', 'policy', 'policy no', 'policy number', 'رقم الوثيقه التامينيه', 'رقم العضويه', 'member id', 'membership no', 'membership number', 'رقم بطاقه التامين', 'insurance card', 'insurance card no', 'insurance no', 'insurance number', 'رقم التامين', 'card no', 'رقم الكرت'] },
    { key: 'insClass', label: 'فئة التأمين', syn: ['فئه التامين', 'الفئه', 'class', 'insurance class', 'category', 'درجه التامين', 'plan', 'network', 'فئه', 'class name', 'policy class', 'الدرجه'] },
    { key: 'insStatus', label: 'حالة التأمين', syn: ['حاله التامين', 'status', 'insurance status', 'eligibility', 'eligibility status', 'حاله الموافقه', 'الحاله', 'حاله الاهليه', 'الاهليه', 'approval status'] },
  ];
  FIELDS.forEach((f) => { f.nsyn = f.syn.map(normText); });
  const FIELD_BY_KEY = Object.fromEntries(FIELDS.map((f) => [f.key, f]));
  const ID_LIKE = new Set(['mrn', 'idNumber', 'mobile', 'policyNo']);
  const DATE_WORDS = ['تاريخ', 'date', 'expiry', 'انتهاء', 'dob', 'الميلاد'];

  function scoreHeader(header) {
    // returns [{key, score}] best-first
    const h = normText(header);
    if (!h) return [];
    const isDateish = DATE_WORDS.some((w) => h.includes(normText(w)));
    const out = [];
    for (const f of FIELDS) {
      let best = 0;
      for (const s of f.nsyn) {
        if (!s) continue;
        if (h === s) best = Math.max(best, 1000 + s.length);
        else if (s.length >= 5 && (` ${h} `).includes(` ${s} `)) {
          if (isDateish && f.key !== 'visitDate' && f.key !== 'dob') continue;
          best = Math.max(best, s.length * 10);
        } else if (s.length >= 6 && h.includes(s)) {
          if (isDateish && f.key !== 'visitDate' && f.key !== 'dob') continue;
          best = Math.max(best, s.length * 5);
        }
      }
      if (best > 0) out.push({ key: f.key, score: best });
    }
    out.sort((a, b) => b.score - a.score);
    return out;
  }

  /** Map one sheet's headers to fields. Returns {fieldKey: colIndex} */
  function detectMapping(headers) {
    const candidates = []; // {key, col, score}
    headers.forEach((h, col) => {
      const scores = scoreHeader(h);
      if (scores.length) candidates.push({ key: scores[0].key, col, score: scores[0].score });
    });
    const mapping = {};
    const scoreOf = {};
    candidates.sort((a, b) => b.score - a.score);
    for (const c of candidates) {
      if (mapping[c.key] === undefined) { mapping[c.key] = c.col; scoreOf[c.key] = c.score; }
    }
    return mapping;
  }

  /* ------------------------------------------------------------------ *
   * Nationality
   * ------------------------------------------------------------------ */
  const SAUDI_VALUES = new Set(['سعودي', 'سعوديه', 'السعوديه', 'السعودي', 'المملكه العربيه السعوديه', 'مملكه العربيه السعوديه', 'المملكه', 'saudi', 'saudi arabia', 'saudi arabian', 'ksa', 'sa', 'sau', 'saudia', 'saudi national', 'kingdom of saudi arabia', 'سعودي الجنسيه', 'سعوديه الجنسيه'].map(normText));
  const NON_SAUDI_GENERIC = new Set(['غير سعودي', 'غير سعوديه', 'non saudi', 'nonsaudi', 'not saudi', 'expat', 'expatriate', 'وافد', 'وافده', 'مقيم', 'مقيمه', 'اجنبي', 'اجنبيه', 'foreign', 'foreigner', 'non ksa', 'غير مواطن'].map(normText));
  // Values that must be reviewed by a person (could mean Saudi) — never auto-classified.
  const NEEDS_REVIEW = new Set(['مواطن', 'مواطنه', 'citizen', 'national', 'خليجي', 'خليجيه', 'gcc', 'other', 'others', 'اخري', 'اخرى', 'اخر', 'زائر', 'visitor', 'بدون', 'بدون جنسيه', 'stateless', 'قبائل نازحه', 'نازح'].map(normText));
  const NON_SAUDI_LABEL = 'غير سعودي (الدولة غير محددة)';

  const NAT_TABLE = [
    ['مصر', ['مصري', 'مصر', 'جمهوريه مصر العربيه'], ['egypt', 'egyptian', 'egy']],
    ['اليمن', ['يمني', 'اليمن', 'يمن'], ['yemen', 'yemeni', 'yem']],
    ['باكستان', ['باكستاني', 'باكستان'], ['pakistan', 'pakistani', 'pak']],
    ['الهند', ['هندي', 'الهند', 'هند'], ['india', 'indian', 'ind']],
    ['بنغلاديش', ['بنغلاديشي', 'بنجلاديشي', 'بنغالي', 'بنقالي', 'بنجالي', 'بنغلاديش', 'بنجلاديش', 'بنقلاديش', 'بنقلاديشي'], ['bangladesh', 'bangladeshi', 'bengali', 'bgd']],
    ['السودان', ['سوداني', 'السودان'], ['sudan', 'sudanese', 'sdn']],
    ['سوريا', ['سوري', 'سوريا', 'سوريه'], ['syria', 'syrian', 'syr']],
    ['الأردن', ['اردني', 'الاردن', 'اردن'], ['jordan', 'jordanian', 'jor']],
    ['فلسطين', ['فلسطيني', 'فلسطين'], ['palestine', 'palestinian', 'pse']],
    ['لبنان', ['لبناني', 'لبنان'], ['lebanon', 'lebanese', 'lbn']],
    ['العراق', ['عراقي', 'العراق'], ['iraq', 'iraqi', 'irq']],
    ['الفلبين', ['فلبيني', 'فلبين', 'الفلبين', 'فليبيني'], ['philippines', 'filipino', 'filipina', 'philippine', 'phl']],
    ['إندونيسيا', ['اندونيسي', 'اندونيسيا', 'اندنوسي'], ['indonesia', 'indonesian', 'idn']],
    ['نيبال', ['نيبالي', 'نيبال'], ['nepal', 'nepali', 'nepalese', 'npl']],
    ['سريلانكا', ['سريلانكي', 'سريلانكا', 'سيرلانكي', 'سيريلانكي'], ['sri lanka', 'sri lankan', 'srilanka', 'srilankan', 'lka']],
    ['إثيوبيا', ['اثيوبي', 'اثيوبيا', 'حبشي'], ['ethiopia', 'ethiopian', 'eth']],
    ['إريتريا', ['اريتري', 'ارتيري', 'اريتريا', 'ارتيريا'], ['eritrea', 'eritrean', 'eri']],
    ['الصومال', ['صومالي', 'الصومال'], ['somalia', 'somali', 'som']],
    ['أفغانستان', ['افغاني', 'افغانستان'], ['afghanistan', 'afghan', 'afg']],
    ['نيجيريا', ['نيجيري', 'نيجيريا'], ['nigeria', 'nigerian', 'nga']],
    ['تشاد', ['تشادي', 'تشاد'], ['chad', 'chadian', 'tcd']],
    ['المغرب', ['مغربي', 'المغرب'], ['morocco', 'moroccan']],
    ['تونس', ['تونسي', 'تونس'], ['tunisia', 'tunisian']],
    ['الجزائر', ['جزائري', 'الجزائر'], ['algeria', 'algerian']],
    ['ليبيا', ['ليبي', 'ليبيا'], ['libya', 'libyan']],
    ['الكويت', ['كويتي', 'الكويت'], ['kuwait', 'kuwaiti']],
    ['البحرين', ['بحريني', 'البحرين'], ['bahrain', 'bahraini']],
    ['قطر', ['قطري', 'قطر'], ['qatar', 'qatari']],
    ['الإمارات', ['اماراتي', 'الامارات', 'الامارات العربيه المتحده'], ['uae', 'emirati', 'united arab emirates']],
    ['عُمان', ['عماني', 'سلطنه عمان'], ['oman', 'omani']],
    ['تركيا', ['تركي', 'تركيا'], ['turkey', 'turkish', 'turkiye']],
    ['إيران', ['ايراني', 'ايران'], ['iran', 'iranian']],
    ['موريتانيا', ['موريتاني', 'موريتانيا'], ['mauritania', 'mauritanian']],
    ['جيبوتي', ['جيبوتي'], ['djibouti', 'djiboutian']],
    ['جزر القمر', ['قمري', 'جزر القمر'], ['comoros', 'comorian']],
    ['ميانمار', ['بورمي', 'ميانمار', 'بورما', 'روهينجا', 'روهنجي', 'روهينجي'], ['myanmar', 'burmese', 'burma', 'rohingya']],
    ['كينيا', ['كيني', 'كينيا'], ['kenya', 'kenyan']],
    ['أوغندا', ['اوغندي', 'اوغندا'], ['uganda', 'ugandan']],
    ['تنزانيا', ['تنزاني', 'تنزانيا'], ['tanzania', 'tanzanian']],
    ['غانا', ['غاني', 'غانا'], ['ghana', 'ghanaian']],
    ['النيجر', ['النيجر'], ['niger', 'nigerien']],
    ['السنغال', ['سنغالي', 'السنغال'], ['senegal', 'senegalese']],
    ['الكاميرون', ['كاميروني', 'الكاميرون'], ['cameroon', 'cameroonian']],
    ['الصين', ['صيني', 'الصين'], ['china', 'chinese']],
    ['ماليزيا', ['ماليزي', 'ماليزيا'], ['malaysia', 'malaysian']],
    ['تايلاند', ['تايلندي', 'تايلاندي', 'تايلاند'], ['thailand', 'thai']],
    ['فيتنام', ['فيتنامي', 'فيتنام'], ['vietnam', 'vietnamese']],
    ['الولايات المتحدة', ['امريكي', 'امريكا', 'الولايات المتحده', 'الولايات المتحده الامريكيه'], ['usa', 'american', 'united states', 'united states of america']],
    ['بريطانيا', ['بريطاني', 'بريطانيا', 'المملكه المتحده', 'انجليزي'], ['uk', 'british', 'united kingdom', 'england']],
    ['كندا', ['كندي', 'كندا'], ['canada', 'canadian']],
    ['أستراليا', ['استرالي', 'استراليا'], ['australia', 'australian']],
    ['فرنسا', ['فرنسي', 'فرنسا'], ['france', 'french']],
    ['ألمانيا', ['الماني', 'المانيا'], ['germany', 'german']],
    ['جنوب أفريقيا', ['جنوب افريقي', 'جنوب افريقيا'], ['south africa', 'south african']],
    ['أوزبكستان', ['اوزبكي', 'اوزبكستان'], ['uzbekistan', 'uzbek']],
    ['روسيا', ['روسي', 'روسيا'], ['russia', 'russian']],
    ['البوسنة', ['بوسني', 'البوسنه'], ['bosnia', 'bosnian']],
    ['كازاخستان', ['كازاخي', 'كازاخستان'], ['kazakhstan', 'kazakh']],
    ['طاجيكستان', ['طاجيكي', 'طاجيكستان'], ['tajikistan', 'tajik']],
  ];
  const NAT_LOOKUP = new Map();
  for (const [canon, ar, en] of NAT_TABLE) {
    for (const v of ar) {
      const n = normText(v);
      const forms = new Set([n]);
      if (!n.startsWith('ال')) forms.add('ال' + n);
      if (n.endsWith('ي')) { forms.add(n + 'ه'); if (!n.startsWith('ال')) forms.add('ال' + n + 'ه'); }
      forms.forEach((x) => NAT_LOOKUP.set(x, canon));
    }
    for (const v of en) NAT_LOOKUP.set(normText(v), canon);
  }
  const NAT_STRIP = ['الجنسيه', 'جنسيه', 'nationality', 'national', 'citizen'].map(normText);

  function canonicalNationality(n) {
    if (NAT_LOOKUP.has(n)) return NAT_LOOKUP.get(n);
    let s = ' ' + n + ' ';
    NAT_STRIP.forEach((w) => { s = s.replace(' ' + w + ' ', ' '); });
    s = s.trim();
    if (NAT_LOOKUP.has(s)) return NAT_LOOKUP.get(s);
    return null;
  }

  /**
   * Classify a raw nationality value.
   * @returns {{cls:'saudi'|'nonsaudi'|'unknown', canon:string, reason:string, norm:string}}
   */
  function classifyNationality(raw) {
    const n = normText(raw);
    if (isEmptyVal(raw)) return { cls: 'unknown', canon: '', reason: 'خانة الجنسية فارغة', norm: n };
    if (SAUDI_VALUES.has(n)) return { cls: 'saudi', canon: 'السعودية', reason: 'قيمة سعودية معروفة', norm: n };
    if (NON_SAUDI_GENERIC.has(n)) return { cls: 'nonsaudi', canon: NON_SAUDI_LABEL, reason: 'قيمة تدل صراحة على غير سعودي', norm: n };
    if (NEEDS_REVIEW.has(n)) return { cls: 'unknown', canon: '', reason: 'قيمة غامضة تحتاج مراجعة يدوية', norm: n };
    const neg = /(^| )(غير|non|not|لا)( |$)/.test(n);
    if (/سعود|saudi|(^| )ksa( |$)/.test(n)) {
      if (neg) return { cls: 'nonsaudi', canon: NON_SAUDI_LABEL, reason: 'قيمة تنفي الجنسية السعودية', norm: n };
      return { cls: 'saudi', canon: 'السعودية', reason: 'تحتوي على كلمة سعودي', norm: n };
    }
    const c = canonicalNationality(n);
    if (c) return { cls: 'nonsaudi', canon: c, reason: 'جنسية معروفة (موحدة)', norm: n };
    // try parts e.g. "Egyptian / مصري"
    const parts = String(raw).split(/[\/|,،\-]+/).map(normText).filter(Boolean);
    if (parts.length > 1) {
      const cs = new Set(parts.map(canonicalNationality));
      if (cs.size === 1 && !cs.has(null)) return { cls: 'nonsaudi', canon: [...cs][0], reason: 'جنسية معروفة (موحدة)', norm: n };
    }
    if (/^\d+$/.test(n)) return { cls: 'unknown', canon: '', reason: 'قيمة رقمية في خانة الجنسية', norm: n };
    return { cls: 'nonsaudi', canon: cleanDisplay(raw), reason: 'قيمة غير سعودية غير موجودة في قاموس التوحيد (تُعرض كما هي)', norm: n };
  }

  /* ------------------------------------------------------------------ *
   * Insurance
   * ------------------------------------------------------------------ */
  const CASH_VALUES = new Set(['كاش', 'نقدي', 'نقدا', 'نقد', 'cash', 'self pay', 'selfpay', 'self paying', 'self', 'private pay', 'دفع ذاتي', 'دفع نقدي', 'على حسابه', 'علي حسابه', 'حساب خاص', 'حسابه الخاص', 'بدون تامين', 'لا يوجد تامين', 'لايوجد تامين', 'غير مؤمن', 'غير مومن', 'uninsured', 'no insurance', 'not insured', 'cash patient', 'مريض نقدي', 'نقدي كاش'].map(normText));
  const NO_INSURANCE_LABEL = 'بدون تأمين (نقدي/كاش)';
  const MISSING_INSURANCE_LABEL = 'لا توجد بيانات تأمين';

  const INS_TABLE = [
    ['بوبا العربية', ['بوبا', 'بوبا العربيه', 'bupa', 'bupa arabia', 'bupa arabia for cooperative insurance']],
    ['التعاونية', ['التعاونيه', 'التعاونيه للتامين', 'tawuniya', 'tawunia', 'tawuniyah', 'al tawuniya', 'altawuniya', 'the company for cooperative insurance']],
    ['ميدغلف', ['ميدغلف', 'ميد غلف', 'ميدقلف', 'ميد قلف', 'medgulf', 'med gulf', 'mediterranean and gulf', 'mediterranean & gulf']],
    ['ملاذ', ['ملاذ', 'ملاذ للتامين', 'malath']],
    ['الراجحي تكافل', ['الراجحي تكافل', 'تكافل الراجحي', 'الراجحي', 'al rajhi takaful', 'alrajhi takaful', 'rajhi takaful', 'al rajhi', 'alrajhi']],
    ['سلامة', ['سلامه', 'salama']],
    ['الدرع العربي', ['الدرع العربي', 'arabian shield']],
    ['ولاء', ['ولاء', 'walaa']],
    ['الخليجية العامة (GIG)', ['gig', 'الخليجيه العامه', 'اكسا', 'axa', 'axa cooperative', 'gulf insurance group', 'gig saudi']],
    ['الاتحاد للتأمين', ['الاتحاد', 'الاتحاد للتامين', 'tuci', 'al etihad', 'etihad']],
    ['أمانة', ['امانه', 'amana']],
    ['سايكو', ['سايكو', 'saico', 'العربيه السعوديه للتامين التعاوني']],
    ['المتحدة للتأمين التعاوني (UCA)', ['المتحده للتامين', 'uca', 'united cooperative assurance']],
    ['بروج', ['بروج', 'buruj']],
    ['التأمين العربية', ['التامين العربيه', 'arabia insurance']],
    ['الصقر', ['الصقر', 'al sagr', 'alsagr']],
    ['عناية', ['عنايه', 'enaya']],
    ['ليفا', ['ليفا', 'liva']],
    ['الجزيرة تكافل', ['الجزيره تكافل', 'jazira takaful']],
    ['الإنماء طوكيو مارين', ['الانماء طوكيو مارين', 'alinma tokio marine', 'tokio marine']],
    ['وقاية', ['وقايه', 'wiqaya']],
    ['اتحاد الخليج الأهلية', ['اتحاد الخليج', 'gulf union']],
    ['الوطنية للتأمين', ['الوطنيه للتامين', 'wataniya']],
  ];
  const INS_NOISE = ['شركه', 'للتامين', 'التامين', 'تامين', 'التعاوني', 'تعاوني', 'التعاونيه للتامين التعاوني', 'insurance', 'ins', 'co', 'company', 'cooperative', 'coop', 'ltd', 'limited', 'for', 'the', 'and'].map(normText);
  function stripInsNoise(n) {
    const toks = n.split(' ').filter((t) => !INS_NOISE.includes(t));
    return toks.join(' ').trim();
  }
  const INS_LOOKUP = new Map();
  const INS_CONTAINS = [];
  for (const [canon, vars] of INS_TABLE) {
    for (const v of vars) {
      const n = normText(v);
      INS_LOOKUP.set(n, canon);
      const s = stripInsNoise(n);
      if (s && !INS_LOOKUP.has(s)) INS_LOOKUP.set(s, canon);
      if (n.length >= 4) INS_CONTAINS.push([n, canon]);
    }
  }
  INS_CONTAINS.sort((a, b) => b[0].length - a[0].length);

  /**
   * @returns {{kind:'insured'|'cash'|'missing', key:string, canon:string|null, norm:string}}
   * canon is null for unknown insurers (display decided later by most frequent spelling)
   */
  function classifyInsurer(raw) {
    const n = normText(raw);
    if (isEmptyVal(raw) || /^0+$/.test(n)) return { kind: 'missing', key: '__missing__', canon: MISSING_INSURANCE_LABEL, norm: n };
    if (CASH_VALUES.has(n) || /(^| )(cash|كاش|نقدي)( |$)/.test(n)) return { kind: 'cash', key: '__cash__', canon: NO_INSURANCE_LABEL, norm: n };
    if (INS_LOOKUP.has(n)) { const c = INS_LOOKUP.get(n); return { kind: 'insured', key: 'K:' + c, canon: c, norm: n }; }
    const s = stripInsNoise(n);
    if (s && INS_LOOKUP.has(s)) { const c = INS_LOOKUP.get(s); return { kind: 'insured', key: 'K:' + c, canon: c, norm: n }; }
    const padded = ' ' + n + ' ';
    for (const [v, c] of INS_CONTAINS) {
      if (padded.includes(' ' + v + ' ')) return { kind: 'insured', key: 'K:' + c, canon: c, norm: n };
    }
    return { kind: 'insured', key: 'U:' + (s || n), canon: null, norm: n };
  }

  /* ------------------------------------------------------------------ *
   * Department categories
   * ------------------------------------------------------------------ */
  const DEPT_CATS = [
    ['العناية المركزة', ['icu', 'nicu', 'picu', 'ccu', 'عنايه مركزه', 'العنايه المركزه', 'العنايه', 'intensive care', 'critical care']],
    ['الطوارئ', ['طوارئ', 'الطوارئ', 'طوارى', 'emergency', 'er', 'ed', 'اسعاف', 'الاسعاف', 'casualty', 'urgent care']],
    ['الأسنان', ['اسنان', 'الاسنان', 'dental', 'dentist', 'dentistry', 'orthodontics', 'تقويم', 'لثه', 'endodontics', 'periodontics', 'oral']],
    ['النساء والولادة', ['نساء', 'النساء', 'ولاده', 'الولاده', 'obgyn', 'ob gyn', 'gyn', 'obstetrics', 'gynecology', 'gynaecology', 'maternity', 'توليد', 'obs']],
    ['الأطفال', ['اطفال', 'الاطفال', 'pediatric', 'pediatrics', 'paediatric', 'paediatrics', 'peds', 'child', 'children', 'حديثي الولاده', 'neonatal']],
    ['العظام', ['عظام', 'العظام', 'ortho', 'orthopedic', 'orthopedics', 'orthopaedic', 'orthopaedics']],
    ['الجراحة', ['جراحه', 'الجراحه', 'جراحي', 'surgery', 'surgical', 'surg', 'general surgery']],
    ['الباطنية', ['باطنه', 'الباطنه', 'باطنيه', 'الباطنيه', 'internal medicine', 'internal', 'medicine', 'im']],
    ['التنويم', ['تنويم', 'التنويم', 'منوم', 'inpatient', 'in patient', 'ipd', 'admission', 'admitted', 'ward', 'جناح', 'الاجنحه']],
    ['العيادات الخارجية', ['عيادات خارجيه', 'العيادات الخارجيه', 'عياده خارجيه', 'outpatient', 'out patient', 'opd', 'clinic', 'clinics', 'عياده', 'عيادات', 'العيادات', 'op']],
  ].map(([cat, words]) => [cat, words.map(normText)]);
  const OTHER_CAT = 'أقسام أخرى';

  function deptCategoryOf(...texts) {
    for (const t of texts) {
      const n = normText(t);
      if (!n) continue;
      const padded = ' ' + n + ' ';
      for (const [cat, words] of DEPT_CATS) {
        for (const w of words) {
          if (w.length <= 3 ? padded.includes(' ' + w + ' ') : n.includes(w)) return cat;
        }
      }
    }
    return OTHER_CAT;
  }

  /* ------------------------------------------------------------------ *
   * Dates
   * ------------------------------------------------------------------ */
  function pad(n) { return String(n).padStart(2, '0'); }
  function fmtDate(d) {
    if (!(d instanceof Date) || isNaN(d.getTime())) return '';
    // SheetJS creates dates in local time; use local getters.
    const base = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const hh = d.getHours(), mm = d.getMinutes();
    return hh || mm ? `${base} ${pad(hh)}:${pad(mm)}` : base;
  }
  /** Parse a visit-date value for sorting only. Returns epoch ms or null. Hijri dates are not converted. */
  function parseDateValue(v) {
    if (v instanceof Date) return isNaN(v.getTime()) ? null : v.getTime();
    if (typeof v === 'number' && v > 20000 && v < 80000) return Math.round((v - 25569) * 86400000);
    if (typeof v !== 'string') return null;
    const s = v.trim().replace(/[٠-٩]/g, (c) => '٠١٢٣٤٥٦٧٨٩'.indexOf(c));
    let m = s.match(/^(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})/);
    if (m) {
      const y = +m[1];
      if (y < 1700) return null; // Hijri — not converted (no guessing)
      return Date.UTC(y, +m[2] - 1, +m[3]);
    }
    m = s.match(/^(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{4})/);
    if (m) {
      const y = +m[3];
      if (y < 1700) return null;
      let d = +m[1], mo = +m[2];
      if (mo > 12 && d <= 12) [d, mo] = [mo, d];
      return Date.UTC(y, mo - 1, d);
    }
    return null;
  }

  /* ------------------------------------------------------------------ *
   * Workbook reading
   * ------------------------------------------------------------------ */
  function cellText(cell) {
    if (!cell) return '';
    if (cell.v instanceof Date) return fmtDate(cell.v);
    if (cell.t === 'd') return fmtDate(new Date(cell.v));
    if (cell.w !== undefined && cell.w !== null) return cleanDisplay(cell.w);
    if (cell.v === undefined || cell.v === null) return '';
    return cleanDisplay(cell.v);
  }

  /**
   * Read every sheet into a neutral structure.
   * @param {object} XLSX SheetJS library
   * @param {object} wb   workbook from XLSX.read(..., {cellDates:true})
   */
  function readWorkbook(XLSX, wb) {
    const sheets = [];
    const hidden = new Set(((wb.Workbook && wb.Workbook.Sheets) || []).filter((s) => s.Hidden).map((s) => s.name));
    for (const name of wb.SheetNames) {
      const ws = wb.Sheets[name];
      const info = { name, hidden: hidden.has(name), headerRow: null, headers: [], rows: [], note: '' };
      if (!ws || !ws['!ref']) { info.note = 'ورقة فارغة'; sheets.push(info); continue; }
      const range = XLSX.utils.decode_range(ws['!ref']);
      const grid = [];
      for (let r = range.s.r; r <= range.e.r; r++) {
        const vals = [], texts = [];
        for (let c = range.s.c; c <= range.e.c; c++) {
          const cell = ws[XLSX.utils.encode_cell({ r, c })];
          let v = cell ? cell.v : null;
          if (cell && cell.t === 'd' && !(v instanceof Date)) v = new Date(v);
          vals.push(v === undefined ? null : v);
          texts.push(cellText(cell));
        }
        grid.push({ r: r + 1, vals, texts });
      }
      // header detection: best-scoring row among first 30 non-empty rows
      let best = null, bestScore = 0, seen = 0;
      for (let i = 0; i < grid.length && seen < 30; i++) {
        const nonEmpty = grid[i].texts.filter((t) => t !== '');
        if (!nonEmpty.length) continue;
        seen++;
        const fieldsHit = new Set();
        grid[i].texts.forEach((t) => { const s = scoreHeader(t); if (s.length) fieldsHit.add(s[0].key); });
        const score = fieldsHit.size;
        if (score > bestScore) { bestScore = score; best = i; }
      }
      if (best === null || bestScore < 2) {
        // fall back to first non-empty row
        best = grid.findIndex((g) => g.texts.some((t) => t !== ''));
        info.note = bestScore < 2 ? 'لم يتم التعرف على صف العناوين بثقة — استُخدم أول صف غير فارغ' : '';
      }
      if (best < 0) { info.note = 'ورقة فارغة'; sheets.push(info); continue; }
      const hdrTexts = grid[best].texts;
      const used = new Map();
      info.headers = hdrTexts.map((t, i) => {
        let h = t || `عمود ${XLSX.utils.encode_col(range.s.c + i)}`;
        if (used.has(h)) { used.set(h, used.get(h) + 1); h = `${h} (${used.get(h)})`; } else used.set(h, 1);
        return h;
      });
      info.headerRow = grid[best].r;
      info.skippedAbove = grid.slice(0, best).filter((g) => g.texts.some((t) => t !== '')).length;
      info.rows = grid.slice(best + 1);
      sheets.push(info);
    }
    return { sheets };
  }

  /* ------------------------------------------------------------------ *
   * Analysis
   * ------------------------------------------------------------------ */
  function mostFrequent(counter) {
    let best = null, n = -1;
    for (const [k, v] of counter) if (v > n) { best = k; n = v; }
    return best;
  }
  function inc(map, key, by = 1) { map.set(key, (map.get(key) || 0) + by); }
  function idDigits(s) { return String(s || '').replace(/[٠-٩]/g, (c) => '٠١٢٣٤٥٦٧٨٩'.indexOf(c)).replace(/\D/g, ''); }

  /**
   * @param {{sheets:Array}} book result of readWorkbook
   * @param {object} opts { natOverrides: {norm:'saudi'|'nonsaudi'|'unknown'}, mappingOverrides: {field: header|'__none__'}, useIdFallback: bool }
   */
  function analyze(book, opts = {}) {
    const natOverrides = opts.natOverrides || {};
    const mapOv = opts.mappingOverrides || {};
    const useIdFallback = !!opts.useIdFallback;

    const columns = []; // union of original headers, first-appearance order
    const colSet = new Set();
    const sheetReports = [];
    const visits = []; // non-saudi visit rows
    const unknownRows = []; // nationality unknown
    const natValues = new Map(); // norm -> {raw counter, count, cls, canon, reason, overridden}
    const warnings = [];
    let totalRows = 0, emptyRows = 0, repeatedHeaderRows = 0, saudiRows = 0, nonSaudiRows = 0, unknownNatRows = 0, idInferredRows = 0;

    for (const sh of book.sheets) {
      const rep = { name: sh.name, hidden: sh.hidden, headerRow: sh.headerRow, note: sh.note || '', dataRows: 0, empty: 0, repeatedHeader: 0, saudi: 0, nonSaudi: 0, unknown: 0, mapping: {} };
      sheetReports.push(rep);
      if (!sh.headers.length) continue;
      const auto = detectMapping(sh.headers);
      const mapping = {};
      for (const f of FIELDS) {
        const ov = mapOv[f.key];
        if (ov === '__none__') continue;
        if (ov && sh.headers.includes(ov)) mapping[f.key] = sh.headers.indexOf(ov);
        else if (auto[f.key] !== undefined) mapping[f.key] = auto[f.key];
      }
      for (const k in mapping) rep.mapping[k] = sh.headers[mapping[k]];
      // unified column names: recognised key fields share one column across sheets (original header kept in the mapping sheet)
      const colOf = {};
      for (const k in mapping) colOf[mapping[k]] = FIELD_BY_KEY[k].label;
      const colNames = sh.headers.map((h, i) => colOf[i] || (FIELDS.some((f) => f.label === h) ? h + ' (أصلي)' : h));
      colNames.forEach((h) => { if (!colSet.has(h)) { colSet.add(h); columns.push(h); } });
      if (mapping.nationality === undefined) warnings.push(`الورقة «${sh.name}» لا تحتوي على عمود جنسية معروف — ${useIdFallback ? 'سيُستخدم رقم الهوية للتصنيف عند توفره' : 'سجلاتها ستظهر في «جنسية غير محددة» إلا إذا حددت العمود يدوياً'}.`);
      const hdrNorm = sh.headers.map(normText);

      for (const row of sh.rows) {
        const nonEmpty = row.texts.filter((t) => t !== '').length;
        if (!nonEmpty) { emptyRows++; rep.empty++; continue; }
        const same = row.texts.filter((t, i) => t !== '' && normText(t) === hdrNorm[i]).length;
        if (same >= Math.max(2, Math.ceil(nonEmpty * 0.6))) { repeatedHeaderRows++; rep.repeatedHeader++; continue; }
        totalRows++; rep.dataRows++;

        const f = {}; const fRaw = {};
        for (const fk in mapping) { f[fk] = row.texts[mapping[fk]] || ''; fRaw[fk] = row.vals[mapping[fk]]; }
        const cells = {}; const texts = {};
        colNames.forEach((h, i) => { cells[h] = row.vals[i]; texts[h] = row.texts[i]; });

        // nationality
        const natRawValue = mapping.nationality !== undefined ? row.texts[mapping.nationality] : '';
        let nat = classifyNationality(natRawValue);
        let natSource = 'عمود الجنسية';
        const ovCls = natOverrides[nat.norm];
        const nv = natValues.get(nat.norm) || { raws: new Map(), count: 0, auto: nat.cls, canon: nat.canon, reason: nat.reason, norm: nat.norm };
        inc(nv.raws, cleanDisplay(natRawValue) || '(فارغ)'); nv.count++; natValues.set(nat.norm, nv);
        if (ovCls && ovCls !== nat.cls) {
          nat = { ...nat, cls: ovCls, canon: ovCls === 'saudi' ? 'السعودية' : ovCls === 'nonsaudi' ? (nat.canon && nat.canon !== 'السعودية' ? nat.canon : (cleanDisplay(natRawValue) || NON_SAUDI_LABEL)) : '', reason: 'تصنيف يدوي من المستخدم' };
          natSource = 'تصنيف يدوي';
        }
        const idd = idDigits(f.idNumber);
        const flags = [];
        if (nat.cls === 'unknown' && useIdFallback && idd.length === 10 && (idd[0] === '1' || idd[0] === '2')) {
          nat = { ...nat, cls: idd[0] === '1' ? 'saudi' : 'nonsaudi', canon: idd[0] === '1' ? 'السعودية' : NON_SAUDI_LABEL, reason: 'مستنتج من رقم الهوية (يبدأ بـ ' + idd[0] + ')' };
          natSource = 'رقم الهوية (استنتاج اختياري)';
          idInferredRows++;
          flags.push('الجنسية مستنتجة من رقم الهوية وليست مكتوبة في الملف');
        }
        if (idd.length === 10) {
          if (nat.cls === 'nonsaudi' && idd[0] === '1' && natSource === 'عمود الجنسية') flags.push('تعارض: الجنسية غير سعودية لكن رقم الهوية يبدأ بـ 1 (نمط الهوية الوطنية)');
          if (nat.cls === 'saudi' && idd[0] === '2') flags.push('تعارض: الجنسية سعودية لكن رقم الهوية يبدأ بـ 2 (نمط الإقامة)');
        }

        const rec = { sheet: sh.name, rowNum: row.r, cells, texts, f, fRaw, nat, natSource, natRaw: cleanDisplay(natRawValue), flags, mappingKeys: Object.keys(mapping) };

        if (nat.cls === 'saudi') { saudiRows++; rep.saudi++; if (flags.length) rec.saudiFlag = true; continue; }
        if (nat.cls === 'unknown') { unknownNatRows++; rep.unknown++; unknownRows.push(rec); continue; }
        nonSaudiRows++; rep.nonSaudi++;
        visits.push(rec);
      }
    }

    // insurance display names for unknown insurers: most frequent original spelling per key
    const insSpell = new Map(); // key -> Map(raw->count)
    for (const v of visits) {
      v.ins = classifyInsurer(v.f.insurer);
      v.insRaw = cleanDisplay(v.f.insurer);
      if (!insSpell.has(v.ins.key)) insSpell.set(v.ins.key, new Map());
      if (v.insRaw) inc(insSpell.get(v.ins.key), v.insRaw);
    }
    const insName = (ins) => ins.canon || mostFrequent(insSpell.get(ins.key)) || ins.norm;

    // departments: group by normalised value; display most frequent spelling
    const deptSpell = new Map();
    for (const v of visits) {
      const raw = cleanDisplay(v.f.department) || cleanDisplay(v.f.clinic);
      v.deptKey = raw && !isEmptyVal(raw) ? normText(raw) : '__none__';
      if (!deptSpell.has(v.deptKey)) deptSpell.set(v.deptKey, new Map());
      if (raw) inc(deptSpell.get(v.deptKey), raw);
    }
    for (const v of visits) {
      v.insName = insName(v.ins);
      v.dept = v.deptKey === '__none__' ? '(قسم غير محدد)' : mostFrequent(deptSpell.get(v.deptKey));
      v.deptCat = v.deptKey === '__none__' && !v.f.visitType ? OTHER_CAT : deptCategoryOf(v.f.department, v.f.clinic, v.f.visitType);
      v.dateMs = parseDateValue(v.fRaw.visitDate) ?? parseDateValue(v.f.visitDate);
      // missing data checks (only for fields whose column exists in this sheet)
      const missing = [];
      for (const fk of v.mappingKeys) {
        if (['insurer', 'policyNo', 'insClass', 'insStatus'].includes(fk)) continue;
        if (isEmptyVal(v.f[fk])) missing.push(FIELD_BY_KEY[fk].label);
      }
      v.missing = missing;
      const insMissing = [];
      if (v.mappingKeys.includes('insurer') && v.ins.kind === 'missing') insMissing.push('شركة التأمين');
      if (v.ins.kind === 'insured') {
        for (const fk of ['policyNo', 'insClass', 'insStatus']) {
          if (v.mappingKeys.includes(fk) && isEmptyVal(v.f[fk])) insMissing.push(FIELD_BY_KEY[fk].label);
        }
      }
      v.insMissing = insMissing;
    }

    // patient grouping — MRN first, then ID, else the row itself (never by name)
    const patients = new Map();
    for (const v of visits) {
      const mrn = cleanDisplay(v.f.mrn).replace(/^'+/, '').replace(/\s+/g, '');
      const idn = cleanDisplay(v.f.idNumber).replace(/^'+/, '').replace(/\s+/g, '');
      let key, keySource;
      if (mrn && !isEmptyVal(mrn)) { key = 'MRN:' + mrn; keySource = 'رقم الملف الطبي'; }
      else if (idn && !isEmptyVal(idn)) { key = 'ID:' + idn; keySource = 'رقم الهوية/الإقامة (لا يوجد MRN)'; }
      else { key = `ROW:${v.sheet}:${v.rowNum}`; keySource = 'سجل مستقل (لا يوجد MRN ولا هوية)'; }
      v.patientKey = key;
      if (!patients.has(key)) patients.set(key, { key, keySource, visits: [] });
      patients.get(key).visits.push(v);
    }

    const patientList = [];
    let idx = 0;
    for (const p of patients.values()) {
      idx++;
      p.id = idx;
      p.visits.sort((a, b) => (a.dateMs ?? -Infinity) - (b.dateMs ?? -Infinity));
      const latest = p.visits[p.visits.length - 1];
      p.latest = latest;
      const uniq = (arr) => [...new Set(arr.filter((x) => x !== '' && x !== null && x !== undefined))];
      p.names = uniq(p.visits.map((v) => cleanDisplay(v.f.name)));
      p.name = p.names[0] || '';
      p.mrn = uniq(p.visits.map((v) => cleanDisplay(v.f.mrn))).join(' | ');
      p.idNumber = uniq(p.visits.map((v) => cleanDisplay(v.f.idNumber))).join(' | ');
      p.nationalities = uniq(p.visits.map((v) => v.nat.canon));
      p.nationality = p.nationalities.join(' | ');
      p.insurers = uniq(p.visits.map((v) => v.insName));
      p.insuredNames = uniq(p.visits.filter((v) => v.ins.kind === 'insured').map((v) => v.insName));
      p.hasInsurance = p.insuredNames.length > 0;
      p.insKinds = uniq(p.visits.map((v) => v.ins.kind));
      p.depts = uniq(p.visits.map((v) => v.dept));
      p.deptCats = uniq(p.visits.map((v) => v.deptCat));
      p.dates = uniq(p.visits.map((v) => v.f.visitDate || ''));
      p.sheets = uniq(p.visits.map((v) => v.sheet));
      p.visitCount = p.visits.length;
      p.missing = uniq(p.visits.flatMap((v) => v.missing));
      p.insMissing = uniq(p.visits.flatMap((v) => v.insMissing));
      p.flags = uniq(p.visits.flatMap((v) => v.flags));
      if (p.names.length > 1 && p.key.startsWith('MRN:')) p.flags.push('نفس رقم الملف الطبي مسجل بأكثر من اسم: ' + p.names.join(' / '));
      if (p.nationalities.length > 1) p.flags.push('أكثر من جنسية مسجلة لنفس المريض: ' + p.nationalities.join(' / '));
      // merged original columns: distinct values joined; latest visit first
      p.merged = {};
      for (const col of columns) {
        const ordered = [latest, ...p.visits.slice(0, -1).reverse()];
        const vals = uniq(ordered.map((v) => v.texts[col] ?? ''));
        if (!vals.length) p.merged[col] = '';
        else if (vals.length > 1) p.merged[col] = vals.join(' | ');
        else { const src = ordered.find((v) => (v.texts[col] ?? '') !== ''); const raw = src.cells[col]; p.merged[col] = raw === null || raw === undefined ? vals[0] : raw; }
      }
      patientList.push(p);
    }

    // Patients whose MRN also appears on rows classified Saudi -> flag
    // (kept simple: we only know non-saudi rows here)

    // Insurance summary
    const insMap = new Map();
    for (const v of visits) {
      const k = v.ins.kind === 'insured' ? v.ins.key : v.ins.key;
      if (!insMap.has(k)) insMap.set(k, { key: k, name: v.insName, kind: v.ins.kind, patients: new Set(), visits: 0, depts: new Map(), spellings: new Map(), nats: new Map() });
      const e = insMap.get(k);
      e.patients.add(v.patientKey); e.visits++; inc(e.depts, v.dept); if (v.insRaw) inc(e.spellings, v.insRaw); inc(e.nats, v.nat.canon);
    }
    const insurance = [...insMap.values()].map((e) => ({
      ...e,
      patientCount: e.patients.size,
      patientNames: [...e.patients].map((k) => patients.get(k)).map((p) => p.name || p.mrn || p.key),
      patientKeys: [...e.patients],
    })).sort((a, b) => (a.kind === 'insured' ? 0 : 1) - (b.kind === 'insured' ? 0 : 1) || b.patientCount - a.patientCount || b.visits - a.visits);

    // Department summary
    const deptMap = new Map();
    for (const v of visits) {
      if (!deptMap.has(v.deptKey)) deptMap.set(v.deptKey, { key: v.deptKey, name: v.dept, cats: new Map(), patients: new Set(), visits: 0, insurers: new Map(), spellings: new Map() });
      const e = deptMap.get(v.deptKey);
      e.patients.add(v.patientKey); e.visits++; inc(e.cats, v.deptCat); inc(e.insurers, v.insName);
      const raw = cleanDisplay(v.f.department) || cleanDisplay(v.f.clinic); if (raw) inc(e.spellings, raw);
    }
    const departments = [...deptMap.values()].map((e) => ({ ...e, cat: mostFrequent(e.cats), patientCount: e.patients.size, patientKeys: [...e.patients] }))
      .sort((a, b) => b.patientCount - a.patientCount || b.visits - a.visits);

    const catMap = new Map();
    for (const v of visits) {
      if (!catMap.has(v.deptCat)) catMap.set(v.deptCat, { name: v.deptCat, patients: new Set(), visits: 0, depts: new Set() });
      const e = catMap.get(v.deptCat); e.patients.add(v.patientKey); e.visits++; e.depts.add(v.dept);
    }
    const categories = [...catMap.values()].map((e) => ({ ...e, patientCount: e.patients.size })).sort((a, b) => b.patientCount - a.patientCount);

    // Nationality summary (by patient)
    const natMap = new Map();
    for (const p of patientList) {
      for (const n of p.nationalities) {
        if (!natMap.has(n)) natMap.set(n, { name: n, patients: 0, visits: 0 });
        natMap.get(n).patients++;
      }
    }
    for (const v of visits) natMap.get(v.nat.canon).visits++;
    const nationalities = [...natMap.values()].sort((a, b) => b.patients - a.patients);

    const natReview = [...natValues.values()].map((nv) => ({
      norm: nv.norm, sample: mostFrequent(nv.raws), spellings: [...nv.raws.keys()], count: nv.count,
      auto: nv.auto, canon: nv.canon, reason: nv.reason, override: natOverrides[nv.norm] || null,
      effective: natOverrides[nv.norm] || nv.auto,
    })).sort((a, b) => b.count - a.count);

    const insuredPatients = patientList.filter((p) => p.hasInsurance).length;
    const topIns = insurance.find((e) => e.kind === 'insured') || null;
    const topDept = departments.find((d) => d.key !== '__none__') || null;

    const stats = {
      sheets: sheetReports.length,
      totalRows, emptyRows, repeatedHeaderRows, saudiRows, nonSaudiRows, unknownNatRows, idInferredRows,
      patients: patientList.length,
      visits: visits.length,
      insuredPatients,
      uninsuredPatients: patientList.length - insuredPatients,
      cashPatients: patientList.filter((p) => !p.hasInsurance && p.insKinds.includes('cash')).length,
      missingInsPatients: patientList.filter((p) => !p.hasInsurance && !p.insKinds.includes('cash')).length,
      incompletePatients: patientList.filter((p) => p.missing.length || p.insMissing.length).length,
      incompleteInsPatients: patientList.filter((p) => p.hasInsurance && p.insMissing.length).length,
      flaggedPatients: patientList.filter((p) => p.flags.length).length,
      nationalityCount: nationalities.length,
      insurerCount: insurance.filter((e) => e.kind === 'insured').length,
      deptCount: departments.length,
      topInsurer: topIns ? { name: topIns.name, patients: topIns.patientCount, visits: topIns.visits } : null,
      topDept: topDept ? { name: topDept.name, patients: topDept.patientCount, visits: topDept.visits } : null,
      reconciled: saudiRows + nonSaudiRows + unknownNatRows === totalRows,
    };
    if (!stats.reconciled) warnings.push('تحذير: مجموع التصنيفات لا يطابق عدد السجلات!');
    if (!book.sheets.some((s) => s.headers.length)) warnings.push('لم يتم العثور على بيانات في الملف.');
    const noIns = sheetReports.filter((r) => r.dataRows && !r.mapping.insurer).map((r) => r.name);
    if (noIns.length) warnings.push(`لا يوجد عمود شركة تأمين معروف في: ${noIns.join('، ')}.`);
    const noMrn = sheetReports.filter((r) => r.dataRows && !r.mapping.mrn).map((r) => r.name);
    if (noMrn.length) warnings.push(`لا يوجد عمود رقم ملف طبي (MRN) في: ${noMrn.join('، ')} — سيُستخدم رقم الهوية، وإلا يُعامل كل سجل كمريض مستقل (لا دمج بالأسماء).`);

    // column order for patient table: mapped key fields first, then other originals
    const keyCols = FIELDS.map((f) => f.label).filter((l) => colSet.has(l));
    const orderedColumns = [...keyCols, ...columns.filter((c) => !keyCols.includes(c))];
    const colField = {};
    for (const f of FIELDS) if (colSet.has(f.label)) colField[f.label] = f.key;

    return { stats, sheetReports, warnings, columns: orderedColumns, colField, visits, unknownRows, patients: patientList, patientMap: patients, insurance, departments, categories, nationalities, natReview, options: { useIdFallback } };
  }

  /* ------------------------------------------------------------------ *
   * Report (Excel) builder
   * ------------------------------------------------------------------ */
  const MAX_CELL = 32000;
  function cap(s) { s = String(s ?? ''); return s.length > MAX_CELL ? s.slice(0, MAX_CELL) + ' … (مقتطع — انظر أوراق التفاصيل)' : s; }

  function outVal(v, isId) {
    if (v === null || v === undefined) return '';
    if (v instanceof Date) return isNaN(v.getTime()) ? '' : v;
    if (isId) return String(v);
    if (typeof v === 'number' || typeof v === 'boolean') return v;
    return cap(v);
  }

  const HDR_STYLE = { font: { bold: true, color: { rgb: 'FFFFFF' }, name: 'Arial' }, fill: { patternType: 'solid', fgColor: { rgb: '1F5FAD' } }, alignment: { horizontal: 'center', vertical: 'center', wrapText: true, readingOrder: 2 }, border: { top: { style: 'thin', color: { rgb: 'BFBFBF' } }, bottom: { style: 'thin', color: { rgb: 'BFBFBF' } }, left: { style: 'thin', color: { rgb: 'BFBFBF' } }, right: { style: 'thin', color: { rgb: 'BFBFBF' } } } };
  const COMP_HDR_STYLE = { ...HDR_STYLE, fill: { patternType: 'solid', fgColor: { rgb: '0E7C66' } } };
  const TITLE_STYLE = { font: { bold: true, sz: 14, name: 'Arial', color: { rgb: '1F5FAD' } }, alignment: { horizontal: 'right', readingOrder: 2 } };
  const SUB_STYLE = { font: { bold: true, sz: 12, name: 'Arial' }, fill: { patternType: 'solid', fgColor: { rgb: 'E8EEF7' } }, alignment: { horizontal: 'right', readingOrder: 2 } };
  const CELL_STYLE = { font: { name: 'Arial' }, alignment: { vertical: 'top', horizontal: 'right', readingOrder: 2 }, border: { bottom: { style: 'hair', color: { rgb: 'D9D9D9' } } } };
  const WARN_STYLE = { ...CELL_STYLE, fill: { patternType: 'solid', fgColor: { rgb: 'FFF4E5' } } };

  /**
   * Build a sheet from a table. headers: [{h, comp?}] ; rows: arrays.
   */
  function tableSheet(XLSX, headers, rows, opt = {}) {
    const aoa = [];
    const pre = opt.pre || [];
    pre.forEach((r) => aoa.push(r));
    const hdrRow = aoa.length;
    aoa.push(headers.map((h) => h.h));
    rows.forEach((r) => aoa.push(r));
    const ws = XLSX.utils.aoa_to_sheet(aoa, { cellDates: true, dateNF: 'yyyy-mm-dd' });
    // styles
    pre.forEach((r, ri) => r.forEach((_, ci) => { const a = XLSX.utils.encode_cell({ r: ri, c: ci }); if (ws[a]) ws[a].s = { ...(ri === 0 ? TITLE_STYLE : CELL_STYLE) }; }));
    headers.forEach((h, ci) => { const a = XLSX.utils.encode_cell({ r: hdrRow, c: ci }); if (ws[a]) ws[a].s = { ...(h.comp ? COMP_HDR_STYLE : HDR_STYLE) }; });
    for (let ri = 0; ri < rows.length; ri++) {
      const warn = opt.warnRow && opt.warnRow(ri);
      for (let ci = 0; ci < headers.length; ci++) {
        const a = XLSX.utils.encode_cell({ r: hdrRow + 1 + ri, c: ci });
        if (!ws[a]) continue;
        const base = warn ? WARN_STYLE : CELL_STYLE;
        // fresh style objects: the writer must never share a date format with plain number cells
        if (ws[a].t === 'd' || ws[a].v instanceof Date) { ws[a].z = 'yyyy-mm-dd'; ws[a].s = { ...base, numFmt: 'yyyy-mm-dd' }; }
        else ws[a].s = { ...base };
        if (headers[ci].id && ws[a].t !== 's') { ws[a].t = 's'; ws[a].v = String(ws[a].v); }
      }
    }
    ws['!cols'] = headers.map((h, ci) => {
      let w = String(h.h).length;
      for (let ri = 0; ri < Math.min(rows.length, 300); ri++) { const v = rows[ri][ci]; const l = v instanceof Date ? 10 : String(v ?? '').length; if (l > w) w = l; }
      return { wch: Math.min(Math.max(w + 2, 8), h.max || 45) };
    });
    if (rows.length) ws['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: hdrRow, c: 0 }, e: { r: hdrRow + rows.length, c: headers.length - 1 } }) };
    return ws;
  }

  function kvSheet(XLSX, blocks) {
    // blocks: [{title, rows:[[k,v],...], header?:[...]}]
    const aoa = []; const styles = [];
    for (const b of blocks) {
      if (b.title) { aoa.push([b.title]); styles.push(['sub']); }
      if (b.header) { aoa.push(b.header); styles.push(b.header.map(() => 'hdr')); }
      for (const r of b.rows) { aoa.push(r); styles.push(r.map(() => 'cell')); }
      aoa.push([]); styles.push([]);
    }
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    styles.forEach((r, ri) => r.forEach((s, ci) => { const a = XLSX.utils.encode_cell({ r: ri, c: ci }); if (ws[a]) ws[a].s = { ...(s === 'sub' ? SUB_STYLE : s === 'hdr' ? HDR_STYLE : CELL_STYLE) }; }));
    ws['!cols'] = [{ wch: 48 }, { wch: 22 }, { wch: 18 }, { wch: 18 }, { wch: 40 }];
    return ws;
  }

  function catLabel(cls) { return cls === 'saudi' ? 'سعودي' : cls === 'nonsaudi' ? 'غير سعودي' : 'غير محدد'; }
  function insKindLabel(k) { return k === 'insured' ? 'مؤمَّن' : k === 'cash' ? 'نقدي/كاش' : 'لا توجد بيانات تأمين'; }

  /* Column specs shared by the UI tables and the Excel report */
  function insStateLabel(p) { return p.hasInsurance ? 'مؤمَّن' : (p.insKinds.includes('cash') ? 'نقدي/كاش' : 'لا توجد بيانات تأمين'); }
  function joinA(a) { return (a || []).join('، '); }
  function patientColumnSpec(res, extra = []) {
    const isId = (c) => ID_LIKE.has(res.colField[c]);
    const nameCol = res.columns.find((c) => res.colField[c] === 'name');
    const orig = (c) => ({ label: c, id: isId(c), field: res.colField[c], get: (p) => p.merged[c] });
    const comp = (label, get, o = {}) => ({ label, comp: true, get, ...o });
    const list = [];
    if (nameCol) list.push(orig(nameCol));
    list.push(
      comp('الجنسية (موحدة)', (p) => p.nationality),
      comp('شركة التأمين (موحدة)', (p) => joinA(p.insurers)),
      comp('وضع التأمين', insStateLabel),
      comp('عدد الزيارات', (p) => p.visitCount, { num: true }),
      comp('الأقسام المراجَعة', (p) => joinA(p.depts)),
    );
    res.columns.filter((c) => c !== nameCol).forEach((c) => list.push(orig(c)));
    list.push(
      comp('فئة القسم', (p) => joinA(p.deptCats)),
      comp('تواريخ الزيارات', (p) => joinA(p.dates)),
      comp('أوراق المصدر', (p) => joinA(p.sheets)),
      comp('صفوف المصدر', (p) => p.visits.map((v) => `${v.sheet}:${v.rowNum}`).join('، ')),
      comp('أساس تعريف المريض', (p) => p.keySource),
      ...extra,
    );
    return list;
  }
  function patientQualityCols() {
    return [
      { label: 'بيانات ناقصة', comp: true, get: (p) => joinA(p.missing) },
      { label: 'بيانات تأمين ناقصة', comp: true, get: (p) => joinA(p.insMissing) },
      { label: 'ملاحظات للتدقيق', comp: true, get: (p) => p.flags.join(' ؛ ') },
    ];
  }
  function visitColumnSpec(res, extra) {
    const isId = (c) => ID_LIKE.has(res.colField[c]);
    const comp = (label, get, o = {}) => ({ label, comp: true, get, ...o });
    const list = res.columns.map((c) => ({ label: c, id: isId(c), field: res.colField[c], get: (v) => v.cells[c] ?? '' }));
    if (extra) return [...list, ...extra];
    return [...list,
      comp('معرّف المريض', (v) => v.patientKey.replace(/^(MRN|ID):/, '')),
      comp('الجنسية (موحدة)', (v) => v.nat.canon),
      comp('مصدر تصنيف الجنسية', (v) => v.natSource),
      comp('شركة التأمين (موحدة)', (v) => v.insName),
      comp('وضع التأمين', (v) => insKindLabel(v.ins.kind)),
      comp('القسم (للتحليل)', (v) => v.dept),
      comp('فئة القسم', (v) => v.deptCat),
      comp('الورقة', (v) => v.sheet),
      comp('رقم الصف في الملف الأصلي', (v) => v.rowNum, { num: true }),
    ];
  }
  function unknownColumnSpec(res) {
    return visitColumnSpec(res, [
      { label: 'سبب عدم التصنيف', comp: true, get: (v) => v.nat.reason },
      { label: 'القيمة الأصلية للجنسية', comp: true, get: (v) => v.natRaw || '(فارغ)' },
      { label: 'الورقة', comp: true, get: (v) => v.sheet },
      { label: 'رقم الصف في الملف الأصلي', comp: true, get: (v) => v.rowNum, num: true },
    ]);
  }
  function specSheet(XLSX, spec, rows, opt = {}) {
    const headers = [{ h: 'م' }, ...spec.map((c) => ({ h: c.label, comp: c.comp, id: c.id }))];
    const data = rows.map((r, i) => [i + 1, ...spec.map((c) => outVal(c.get(r), c.id))]);
    return tableSheet(XLSX, headers, data, opt);
  }

  function buildReport(XLSX, res, meta = {}) {
    const wb = XLSX.utils.book_new();
    wb.Workbook = { Views: [{ RTL: true }] };
    const add = (ws, name) => XLSX.utils.book_append_sheet(wb, ws, name.slice(0, 31));
    const join = joinA;

    // 1. all non-saudi patients (one row per patient)
    add(specSheet(XLSX, patientColumnSpec(res, patientQualityCols()), res.patients, { warnRow: (ri) => res.patients[ri].flags.length > 0 }), '1-المرضى غير السعوديين');
    // 2. by insurance: summary + detail
    {
      const headers = ['شركة التأمين', 'النوع', 'عدد المرضى', 'عدد الزيارات', 'الأقسام', 'الصيغ الأصلية في الملف', 'أسماء المرضى'].map((h) => ({ h, max: 60 }));
      const rows = res.insurance.map((e) => [e.name, insKindLabel(e.kind), e.patientCount, e.visits, cap([...e.depts.entries()].map(([d, n]) => `${d} (${n})`).join('، ')), cap([...e.spellings.keys()].join(' | ')), cap(e.patientNames.join('، '))]);
      add(tableSheet(XLSX, headers, rows, { pre: [['تصنيف المرضى غير السعوديين حسب شركات التأمين'], ['المريض الذي راجع بأكثر من شركة يُحسب ضمن كل شركة.']] }), '2-حسب شركة التأمين');

      const dh = ['شركة التأمين (موحدة)', 'القيمة الأصلية', 'وضع التأمين', 'اسم المريض', 'رقم الملف الطبي', 'رقم الهوية/الإقامة', 'الجنسية', 'القسم', 'تاريخ الزيارة', 'رقم البوليصة', 'فئة التأمين', 'حالة التأمين', 'بيانات تأمين ناقصة', 'الورقة', 'رقم الصف'];
      const sorted = [...res.visits].sort((a, b) => a.insName.localeCompare(b.insName, 'ar') || String(a.f.name).localeCompare(String(b.f.name), 'ar'));
      const drows = sorted.map((v) => [v.insName, v.insRaw, insKindLabel(v.ins.kind), v.f.name || '', v.f.mrn || '', v.f.idNumber || '', v.nat.canon, v.dept, v.f.visitDate || '', v.f.policyNo || '', v.f.insClass || '', v.f.insStatus || '', join(v.insMissing), v.sheet, v.rowNum]);
      add(tableSheet(XLSX, dh.map((h) => ({ h, id: ['رقم الملف الطبي', 'رقم الهوية/الإقامة', 'رقم البوليصة'].includes(h) })), drows, { warnRow: (ri) => sorted[ri].insMissing.length > 0 }), '2ب-تفاصيل التأمين');
    }
    // 3. by department
    {
      const headers = ['القسم / العيادة', 'الفئة العامة', 'عدد المرضى', 'عدد الزيارات', 'شركات التأمين', 'الصيغ الأصلية'].map((h) => ({ h, max: 60 }));
      const rows = res.departments.map((d) => [d.name, d.cat, d.patientCount, d.visits, cap([...d.insurers.entries()].map(([n, c]) => `${n} (${c})`).join('، ')), cap([...d.spellings.keys()].join(' | '))]);
      const catRows = res.categories.map((c) => [c.name, '', c.patientCount, c.visits, cap([...c.depts].join('، ')), '']);
      const pre = [['تصنيف المرضى غير السعوديين حسب الأقسام الطبية'], ['الفئات العامة (ملخص):'], ['الفئة', '', 'عدد المرضى', 'عدد الزيارات', 'الأقسام ضمن الفئة'], ...catRows, [], ['الأقسام كما وردت في الملف:']];
      add(tableSheet(XLSX, headers, rows, { pre }), '3-حسب القسم');

      const dh = ['القسم', 'الفئة العامة', 'العيادة', 'اسم المريض', 'رقم الملف الطبي', 'الجنسية', 'الطبيب المعالج', 'تاريخ الزيارة', 'نوع الزيارة', 'شركة التأمين', 'الورقة', 'رقم الصف'];
      const sorted = [...res.visits].sort((a, b) => a.dept.localeCompare(b.dept, 'ar') || String(a.f.name).localeCompare(String(b.f.name), 'ar'));
      const drows = sorted.map((v) => [v.dept, v.deptCat, v.f.clinic || '', v.f.name || '', v.f.mrn || '', v.nat.canon, v.f.doctor || '', v.f.visitDate || '', v.f.visitType || '', v.insName, v.sheet, v.rowNum]);
      add(tableSheet(XLSX, dh.map((h) => ({ h, id: h === 'رقم الملف الطبي' })), drows), '3ب-تفاصيل الأقسام');
    }
    // 4. all visits detail
    add(specSheet(XLSX, visitColumnSpec(res), res.visits), '4-تفاصيل الزيارات');
    // 5. no insurance
    {
      const list = res.patients.filter((p) => !p.hasInsurance);
      const extra = [
        { label: 'سبب التصنيف', comp: true, get: (p) => (p.insKinds.includes('cash') ? 'مسجل كنقدي/كاش' : 'خانة التأمين فارغة أو العمود غير موجود') },
        { label: 'القيمة الأصلية في خانة التأمين', comp: true, get: (p) => join([...new Set(p.visits.map((v) => v.insRaw).filter(Boolean))]) || '(فارغ)' },
      ];
      add(specSheet(XLSX, patientColumnSpec(res, extra), list), '5-بدون تأمين');
    }
    // 6. incomplete data
    {
      const list = res.patients.filter((p) => p.missing.length || p.insMissing.length || p.flags.length);
      add(specSheet(XLSX, patientColumnSpec(res, patientQualityCols()), list, { warnRow: (ri) => list[ri].flags.length > 0 }), '6-بيانات ناقصة');
    }
    // 7. statistics
    {
      const s = res.stats;
      const blocks = [
        { title: 'إحصائيات المرضى غير السعوديين', rows: [['اسم الملف', meta.fileName || ''], ['تاريخ التحليل', meta.date || fmtDate(new Date())]] },
        { title: 'مطابقة السجلات (التحقق من عدم إهمال أي سجل)', rows: [
          ['عدد أوراق العمل', s.sheets], ['إجمالي السجلات التي تمت مراجعتها', s.totalRows], ['سجلات مرضى سعوديين (مستبعدة)', s.saudiRows],
          ['سجلات مرضى غير سعوديين (مستخرجة)', s.nonSaudiRows], ['سجلات بجنسية غير محددة (للمراجعة — ورقة 9)', s.unknownNatRows],
          ['المجموع (سعودي + غير سعودي + غير محدد)', s.saudiRows + s.nonSaudiRows + s.unknownNatRows], ['المطابقة', s.reconciled ? 'مطابق ✔' : 'غير مطابق ✖'],
          ['صفوف فارغة تم تخطيها', s.emptyRows], ['صفوف عناوين مكررة تم تخطيها', s.repeatedHeaderRows],
          ['سجلات صُنفت جنسيتها من رقم الهوية (اختياري)', s.idInferredRows]] },
        { title: 'المؤشرات الرئيسية', rows: [
          ['إجمالي المرضى غير السعوديين (بدون تكرار)', s.patients], ['إجمالي الزيارات', s.visits], ['عدد الجنسيات', s.nationalityCount],
          ['مرضى لديهم تأمين', s.insuredPatients], ['مرضى بدون تأمين', s.uninsuredPatients], ['— منهم نقدي/كاش', s.cashPatients], ['— منهم بلا بيانات تأمين', s.missingInsPatients],
          ['مرضى ببيانات ناقصة', s.incompletePatients], ['مرضى مؤمَّنون ببيانات تأمين ناقصة', s.incompleteInsPatients], ['مرضى عليهم ملاحظات تدقيق', s.flaggedPatients],
          ['عدد شركات التأمين', s.insurerCount], ['عدد الأقسام', s.deptCount],
          ['أكثر شركة تأمين استقبالاً', s.topInsurer ? `${s.topInsurer.name} — ${s.topInsurer.patients} مريض / ${s.topInsurer.visits} زيارة` : '—'],
          ['أكثر قسم استقبالاً', s.topDept ? `${s.topDept.name} — ${s.topDept.patients} مريض / ${s.topDept.visits} زيارة` : '—']] },
        { title: 'حسب الجنسية', header: ['الجنسية', 'عدد المرضى', 'عدد الزيارات'], rows: res.nationalities.map((n) => [n.name, n.patients, n.visits]) },
        { title: 'حسب شركة التأمين', header: ['شركة التأمين', 'عدد المرضى', 'عدد الزيارات'], rows: res.insurance.map((e) => [e.name, e.patientCount, e.visits]) },
        { title: 'حسب الفئة العامة للقسم', header: ['الفئة', 'عدد المرضى', 'عدد الزيارات'], rows: res.categories.map((c) => [c.name, c.patientCount, c.visits]) },
        { title: 'حسب القسم', header: ['القسم', 'عدد المرضى', 'عدد الزيارات'], rows: res.departments.map((d) => [d.name, d.patientCount, d.visits]) },
        { title: 'حسب ورقة العمل', header: ['الورقة', 'السجلات', 'سعودي', 'غير سعودي', 'غير محدد'], rows: res.sheetReports.map((r) => [r.name + (r.hidden ? ' (مخفية)' : ''), r.dataRows, r.saudi, r.nonSaudi, r.unknown]) },
      ];
      if (res.warnings.length) blocks.push({ title: 'تنبيهات', rows: res.warnings.map((w) => [w]) });
      add(kvSheet(XLSX, blocks), '7-الإحصائيات');
    }
    // 8. by nationality detail
    {
      const headers = ['الجنسية (موحدة)', 'عدد المرضى', 'عدد الزيارات'].map((h) => ({ h }));
      add(tableSheet(XLSX, headers, res.nationalities.map((n) => [n.name, n.patients, n.visits])), '8-حسب الجنسية');
    }
    // 9. unknown nationality rows
    add(specSheet(XLSX, unknownColumnSpec(res), res.unknownRows, { warnRow: () => true }), '9-جنسية غير محددة');
    // 10. nationality value review
    {
      const headers = ['القيمة كما وردت', 'جميع الصيغ', 'عدد السجلات', 'التصنيف التلقائي', 'التصنيف المعتمد', 'الجنسية الموحدة', 'السبب'].map((h) => ({ h, max: 50 }));
      const rows = res.natReview.map((n) => [n.sample, n.spellings.join(' | '), n.count, catLabel(n.auto), catLabel(n.effective) + (n.override ? ' (يدوي)' : ''), n.canon, n.reason]);
      add(tableSheet(XLSX, headers, rows), '10-مراجعة قيم الجنسية');
    }
    // 11. column mapping
    {
      const headers = [{ h: 'الورقة' }, { h: 'صف العناوين' }, ...FIELDS.map((f) => ({ h: f.label })), { h: 'ملاحظة' }];
      const rows = res.sheetReports.map((r) => [r.name, r.headerRow ?? '', ...FIELDS.map((f) => r.mapping[f.key] || '—'), r.note]);
      add(tableSheet(XLSX, headers, rows), '11-خريطة الأعمدة');
    }
    return wb;
  }


  /* ------------------------------------------------------------------ *
   * AI assistant support (privacy: aggregates only, queries run locally)
   * ------------------------------------------------------------------ */
  const AI_FILTERS = {
    nationality: { label: 'الجنسية', level: 'visit', get: (v) => v.nat.canon, values: (r) => r.nationalities.map((n) => n.name) },
    insurer: { label: 'شركة التأمين', level: 'visit', get: (v) => v.insName, values: (r) => r.insurance.map((e) => e.name) },
    department: { label: 'القسم', level: 'visit', get: (v) => v.dept, values: (r) => r.departments.map((d) => d.name) },
    deptCategory: { label: 'فئة القسم', level: 'visit', get: (v) => v.deptCat, values: (r) => r.categories.map((c) => c.name) },
    sheet: { label: 'الورقة', level: 'visit', get: (v) => v.sheet, values: (r) => r.sheetReports.map((x) => x.name) },
    insuranceState: { label: 'وضع التأمين', level: 'patient', get: (p) => insStateLabel(p), values: () => ['مؤمَّن', 'نقدي/كاش', 'لا توجد بيانات تأمين'] },
    dataQuality: { label: 'جودة البيانات', level: 'patient', get: (p) => (p.missing.length || p.insMissing.length || p.flags.length ? 'ناقصة أو عليها ملاحظات' : 'مكتملة'), values: () => ['ناقصة أو عليها ملاحظات', 'مكتملة'] },
  };

  /** Everything the AI model may see: aggregate counts and category names only — no names, MRNs, IDs, phones or dates of individuals. */
  function aiContext(res, limit = 80) {
    const top = (arr) => arr.slice(0, limit);
    const cross = new Map();
    for (const p of res.patients) for (const n of p.nationalities) for (const i of p.insurers) { const k = n + '||' + i; cross.set(k, (cross.get(k) || 0) + 1); }
    const s = res.stats;
    return {
      ملاحظة: 'بيانات مجمعة فقط. الأعداد بالمرضى (بدون تكرار) ما لم يُذكر الزيارات.',
      الإحصائيات: {
        السجلات_المراجعة: s.totalRows, سجلات_سعودية_مستبعدة: s.saudiRows, سجلات_غير_سعودية: s.nonSaudiRows, سجلات_جنسية_غير_محددة: s.unknownNatRows,
        المرضى_غير_السعوديين: s.patients, الزيارات: s.visits, مرضى_مؤمنون: s.insuredPatients, مرضى_بدون_تأمين: s.uninsuredPatients,
        منهم_نقدي: s.cashPatients, منهم_بلا_بيانات_تأمين: s.missingInsPatients, مرضى_ببيانات_ناقصة: s.incompletePatients,
        مؤمنون_ببيانات_تأمين_ناقصة: s.incompleteInsPatients, مرضى_عليهم_ملاحظات_تدقيق: s.flaggedPatients,
      },
      حسب_الجنسية: top(res.nationalities.map((n) => ({ الجنسية: n.name, مرضى: n.patients, زيارات: n.visits }))),
      حسب_شركة_التأمين: top(res.insurance.map((e) => ({ الشركة: e.name, النوع: insKindLabel(e.kind), مرضى: e.patientCount, زيارات: e.visits }))),
      حسب_القسم: top(res.departments.map((d) => ({ القسم: d.name, الفئة: d.cat, مرضى: d.patientCount, زيارات: d.visits }))),
      حسب_فئة_القسم: res.categories.map((c) => ({ الفئة: c.name, مرضى: c.patientCount, زيارات: c.visits })),
      الجنسية_مع_شركة_التأمين: top([...cross.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => { const [a, b] = k.split('||'); return { الجنسية: a, الشركة: b, مرضى: n }; })),
      أوراق_العمل: res.sheetReports.map((r) => ({ الورقة: r.name, سجلات: r.dataRows, سعودي: r.saudi, غير_سعودي: r.nonSaudi, غير_محدد: r.unknown })),
      الأعمدة_الأصلية: res.columns,
      تنبيهات: res.warnings,
    };
  }

  function aiSystemPrompt(res) {
    const allowed = {};
    for (const k in AI_FILTERS) allowed[k] = AI_FILTERS[k].values(res).slice(0, 200);
    return [
      'أنت مساعد تحليل بيانات لمستشفى، تجيب بالعربية بإيجاز ودقة عن المرضى غير السعوديين.',
      'ترى فقط إحصائيات مجمعة (JSON أدناه)، ولا ترى بيانات أي مريض. لا تخترع أي رقم أو معلومة غير موجودة في البيانات.',
      'إذا احتاج السؤال إلى عدّ أو قائمة بشروط مركبة غير موجودة مباشرة في الإحصائيات (مثل: جنسية معينة في قسم معين، أو أسماء المرضى)، فلا تحسب بنفسك: أرجع استعلاماً في الحقل "query" وسيُنفَّذ محلياً على البيانات الكاملة ويُعرض الرقم الدقيق للمستخدم. في هذه الحالة لا تذكر رقماً في "answer" بل قل إن النتيجة المحسوبة تظهر أدناه.',
      'أجب دائماً بكائن JSON فقط بهذا الشكل: {"answer": "نص الإجابة", "query": null أو {"اسم_المرشح": "قيمة"}}.',
      'أسماء المرشحات المسموحة وقيمها الصحيحة فقط (استخدم القيمة حرفياً كما هي):',
      JSON.stringify(allowed),
      'الإحصائيات المجمعة:',
      JSON.stringify(aiContext(res)),
    ].join('\n');
  }

  /** Validate and run an AI-proposed filter set locally. */
  function runAiQuery(res, query) {
    const errors = [], applied = {};
    for (const k in query || {}) {
      const def = AI_FILTERS[k];
      const val = query[k];
      if (!def) { errors.push(`مرشح غير معروف: ${k}`); continue; }
      if (val === null || val === undefined || val === '') continue;
      const vals = def.values(res);
      const hit = vals.find((x) => x === String(val)) || vals.find((x) => normText(x) === normText(val));
      if (!hit) { errors.push(`القيمة «${val}» غير موجودة في ${def.label}`); continue; }
      applied[k] = hit;
    }
    const vKeys = Object.keys(applied).filter((k) => AI_FILTERS[k].level === 'visit');
    const pKeys = Object.keys(applied).filter((k) => AI_FILTERS[k].level === 'patient');
    const visits = res.visits.filter((v) => vKeys.every((k) => AI_FILTERS[k].get(v) === applied[k]));
    const keys = new Set(visits.map((v) => v.patientKey));
    let patients = res.patients.filter((p) => keys.has(p.key));
    patients = patients.filter((p) => pKeys.every((k) => AI_FILTERS[k].get(p) === applied[k]));
    const pk = new Set(patients.map((p) => p.key));
    const finalVisits = visits.filter((v) => pk.has(v.patientKey));
    const desc = Object.keys(applied).map((k) => `${AI_FILTERS[k].label}: ${applied[k]}`).join(' ، ') || 'بدون شروط';
    return { applied, errors, patients, visits: finalVisits, desc };
  }

  /** Extract the JSON object from a model reply (tolerates code fences / extra text). */
  function parseAiReply(text) {
    const t = String(text || '').trim();
    const tryParse = (x) => { try { return JSON.parse(x); } catch (e) { return null; } };
    let obj = tryParse(t);
    if (!obj) { const m = t.match(/\{[\s\S]*\}/); if (m) obj = tryParse(m[0]); }
    if (!obj || typeof obj !== 'object') return { answer: t, query: null };
    const q = obj.query && typeof obj.query === 'object' && Object.keys(obj.query).length ? obj.query : null;
    return { answer: String(obj.answer ?? ''), query: q };
  }

  return {
    normText, isEmptyVal, classifyNationality, classifyInsurer, deptCategoryOf, detectMapping, scoreHeader,
    readWorkbook, analyze, buildReport, patientColumnSpec, patientQualityCols, visitColumnSpec, unknownColumnSpec, insStateLabel, parseDateValue, fmtDate, FIELDS, FIELD_BY_KEY, ID_LIKE,
    AI_FILTERS, aiContext, aiSystemPrompt, runAiQuery, parseAiReply,
    NO_INSURANCE_LABEL, MISSING_INSURANCE_LABEL, NON_SAUDI_LABEL, catLabel, insKindLabel,
  };
});
