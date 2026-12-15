/*
 * إعدادات المنصة — عدّل هذا الملف فقط عند تغيّر المنصة.
 *
 * كل حقل يُبحث عنه بطريقتين:
 *   1) selector  : محدد CSS ثابت (مثل '#ctl00_ContentPlaceHolder1_txtVisits'). إذا وضعته يُستخدم أولاً.
 *   2) label     : النص الظاهر بجانب الحقل في الصفحة. المطابقة تتجاهل التشكيل والهمزات والتاء المربوطة والمسافات والشرطات.
 *
 * ⚠️ كل المحددات (selector) فارغة حالياً لأني لم أرَ كود HTML للمنصة، والإضافة تعتمد على النص الظاهر.
 *    بعد أول تجربة، إذا لم يُعثر على حقل، ضع محدده هنا.
 */
globalThis.MOH_CONFIG = {
  baseUrl: 'https://systems.moh.gov.sa',

  // مسارات الصفحات (من لقطات الشاشة)
  pages: {
    login: '/PortalLogin.aspx',
    otp: '/ConfirmCode.aspx',
    apps: '/Applications/ApplicationsList.aspx',
    hissHome: '/HISS/Default.aspx',
  },

  // صفحة الدخول. فيها رمز صورة (CAPTCHA) تكتبه أنت بيدك، والإضافة لا تضغط زر «الدخول».
  login: {
    usernameLabel: 'اسم المستخدم', usernameSelector: null,
    passwordLabel: 'كلمة السر', passwordSelector: null,
    captchaLabel: 'كود الرمز', captchaSelector: null,
  },

  // صفحة رمز التحقق (SMS)
  otp: {
    codeLabel: 'أدخل الكود', codeSelector: null,
    continueButtonText: 'تابع', continueSelector: null,
  },

  // قائمة الأنظمة
  apps: { systemLinkText: 'النظام الاحصائي', systemLinkSelector: null },

  // صفحة النموذج (التاريخ + بحث + إضافة) — مشتركة بين كل النماذج
  formPage: {
    dateFormat: 'dd/mm/yyyy',            // شكل التاريخ الميلادي في المنصة: 16/12/2026
    gregorianSelector: null,             // إذا فارغ: أول خانة قيمتها تاريخ سنته > 1900
    hijriSelector: null,                 // إذا فارغ: أول خانة قيمتها تاريخ سنته بين 1300 و1600
    hijriCalendar: 'islamic-umalqura',   // تقويم أم القرى
    searchButtonText: 'بحث', searchSelector: null,
    submitButtonText: 'اضافة', submitSelector: null,

    // ⚠️ غير مؤكد: جدول السجلات المدخلة لليوم (يظهر بعد «بحث» إذا فيه بيانات).
    // لم أرَ شكله. إذا عرفت محدده ضعه هنا، مثل 'table[id*="gv"]'.
    existingRowsSelector: 'table[id*="gv" i] tr, table[id*="grid" i] tr',
    existingRowsHeaderCount: 1,

    // نصوص تعني أن اليوم مقفل أو فيه بيانات سابقة → توقف
    lockedTexts: ['مقفل', 'مغلق', 'تم الاغلاق', 'تم اعتماد', 'لا يمكن الاضافة', 'لا يمكن التعديل', 'غير مسموح', 'تم ادخال بيانات', 'البيانات موجودة', 'سبق ادخال', 'مدخلة مسبقا'],
    // نصوص تعني نجاح الإضافة / خطأ
    successTexts: ['تمت الاضافة', 'تم الحفظ', 'تم الاضافة', 'تمت عملية الحفظ'],
    errorTexts: ['خطأ', 'خطا', 'يجب ادخال', 'مطلوب', 'غير صحيح', 'لم تتم'],
    // عناصر الصفحة التي لا يُبحث فيها عن هذه النصوص (القائمة العلوية فيها نصوص كثيرة)
    ignoreTextIn: ['nav', 'ul', '.menu', '[id*="menu" i]'],

    postbackWaitMs: 4000, // مدة الانتظار بعد «بحث» أو «اضافة» إذا لم تُعِد الصفحة التحميل
  },

  // الأرقام الشاذة مقارنة بآخر يوم مُدخل: شاذ إذا الفرق ≥ minDiff والنسبة ≥ ratio
  outlier: { ratio: 3, minDiff: 10 },

  // أعمدة إكسل ممنوعة (بيانات شخصية) — إذا وُجد أحدها يُرفض الملف
  piiHeaders: ['اسم المريض', 'اسم المراجع', 'رقم الهوية', 'الهوية', 'الاقامة', 'السجل الطبي', 'رقم الملف', 'رقم الجوال', 'الجوال', 'الهاتف', 'تاريخ الميلاد', 'جواز', 'patient', 'national id', 'mrn'],
  // أسماء عمود التاريخ في الإكسل
  dateHeaders: ['التاريخ', 'تاريخ', 'اليوم', 'date'],
  // صفوف مجاميع في الإكسل تُتجاهل (لا تُرسل)
  totalRowNames: ['المجموع', 'الاجمالي', 'الإجمالي', 'total'],

  // ===== النماذج =====
  // أضف نموذجاً جديداً بنسخ الكتلة وتعديل: id, title, url, menuText, fields, checks
  forms: [
    {
      id: 'emergency',
      title: 'GDSI 4-1 الطوارئ المرضية والتسمم والأسباب غير المرتبطة بالحوادث',
      url: '/HISS/Forms/frmEmergencyStL.aspx',
      menuText: 'احصائيات الطوارى',
      // النموذج يُدخل سجلاً لكل «مجموعة أمراض» ثم «اضافة»، ويتكرر لكل مجموعة في نفس اليوم
      repeatKey: 'مجموعة الأمراض',
      fields: [
        { label: 'مجموعة الأمراض', type: 'select', selector: null, aliases: ['مجموعة المرض', 'المرض'] },
        { label: 'عدد الزيارات', type: 'number', selector: null, aliases: ['الزيارات', 'اجمالي الزيارات'] },

        { label: 'سعودي-ذكر', section: 'الجنس والجنسية', type: 'number', aliases: ['ذكر سعودي'] },
        { label: 'سعودي-أنثى', section: 'الجنس والجنسية', type: 'number', aliases: ['انثى سعودي', 'سعودي انثي'] },
        { label: 'غير سعودي-ذكر', section: 'الجنس والجنسية', type: 'number', aliases: ['ذكر غير سعودي'] },
        { label: 'غير سعودي-أنثى', section: 'الجنس والجنسية', type: 'number', aliases: ['انثى غير سعودي'] },

        { label: '0-', section: 'الفئات العمرية', type: 'number', aliases: ['0-4', 'اقل من 5'] },
        { label: '5-', section: 'الفئات العمرية', type: 'number', aliases: ['5-14'] },
        { label: '15-', section: 'الفئات العمرية', type: 'number', aliases: ['15-24'] },
        { label: '25-', section: 'الفئات العمرية', type: 'number', aliases: ['25-44'] },
        { label: '45-', section: 'الفئات العمرية', type: 'number', aliases: ['45-64'] },
        { label: '65 فأكثر', section: 'الفئات العمرية', type: 'number', aliases: ['65+', '65 فما فوق'] },

        { label: 'علاج بالطوارئ', section: 'الاجراءات', type: 'number' },
        { label: 'تنويم', section: 'الاجراءات', type: 'number' },
        { label: 'إحالة لمرفق صحي آخر', section: 'الاجراءات', type: 'number', aliases: ['احالة لمرفق صحي اخر'] },
        { label: 'إحالة الى العيادات الخارجية', section: 'الاجراءات', type: 'number', aliases: ['احالة للعيادات الخارجية'] },

        { label: 'وفاة بالطوارئ', type: 'number' },
      ],
      // فحوصات المجاميع: مجموع parts يجب أن يساوي total
      checks: [
        { name: 'الجنس والجنسية = عدد الزيارات', parts: ['سعودي-ذكر', 'سعودي-أنثى', 'غير سعودي-ذكر', 'غير سعودي-أنثى'], total: 'عدد الزيارات' },
        { name: 'الفئات العمرية = عدد الزيارات', parts: ['0-', '5-', '15-', '25-', '45-', '65 فأكثر'], total: 'عدد الزيارات' },
        // ⚠️ غير مؤكد — فعّله إذا كانت الإجراءات + الوفاة تساوي عدد الزيارات:
        // { name: 'الإجراءات + الوفاة = عدد الزيارات', parts: ['علاج بالطوارئ', 'تنويم', 'إحالة لمرفق صحي آخر', 'إحالة الى العيادات الخارجية', 'وفاة بالطوارئ'], total: 'عدد الزيارات' },
      ],
    },
  ],
};
