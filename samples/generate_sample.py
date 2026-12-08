#!/usr/bin/env python3
"""Generate a SYNTHETIC hospital-visits workbook for testing (all names/numbers are fake).

Writes samples/sample_hospital_visits.xlsx and samples/sample_expected.json (ground truth).
The workbook deliberately contains the messy cases the analyzer must handle:
  * several sheets with different header languages / orders
  * a title row above the header, empty rows, a repeated header row, a totals row
  * nationality spelling variants, "غير سعودي", blanks, ambiguous "مواطن"
  * insurer spelling variants, cash, blanks, missing policy numbers
  * the same patient (MRN) visiting several departments; two different patients sharing a name
"""
import json
import random
from datetime import datetime, timedelta
from pathlib import Path

from openpyxl import Workbook

random.seed(42)
OUT = Path(__file__).resolve().parent

FIRST = ['محمد', 'أحمد', 'علي', 'خالد', 'عمر', 'يوسف', 'فاطمة', 'مريم', 'سارة', 'نورة', 'عائشة', 'حسن', 'إبراهيم', 'زينب', 'سلمان', 'رامي', 'جوزيف', 'ماريا', 'راجيش', 'أنيل']
LAST = ['عبدالله', 'الحسن', 'محمود', 'كريم', 'صالح', 'إسماعيل', 'رحمن', 'خان', 'سانتوس', 'كومار', 'حسين', 'النور', 'عثمان', 'الأمين']

NAT_SAUDI = ['سعودي', 'سعودية', 'السعودية', 'Saudi', 'KSA', 'saudi arabia']
NAT_NON = {  # canonical -> variants
    'مصر': ['مصري', 'مصرية', 'Egyptian', 'EGYPT'],
    'الهند': ['هندي', 'Indian', 'الهند'],
    'باكستان': ['باكستاني', 'Pakistani'],
    'اليمن': ['يمني', 'يمنية', 'Yemeni'],
    'الفلبين': ['فلبينية', 'Filipino'],
    'السودان': ['سوداني', 'Sudanese'],
    'بنغلاديش': ['بنغلاديشي', 'بنجلاديشي', 'Bangladeshi'],
    'الأردن': ['أردني', 'Jordanian'],
}
INSURERS = {
    'بوبا العربية': ['بوبا', 'BUPA', 'Bupa Arabia'],
    'التعاونية': ['التعاونية', 'Tawuniya', 'التعاونية للتأمين'],
    'ميدغلف': ['ميدغلف', 'MedGulf', 'ميد غلف'],
    'ملاذ': ['ملاذ', 'Malath'],
    'الراجحي تكافل': ['الراجحي تكافل', 'Al Rajhi Takaful'],
}
CASH = ['كاش', 'نقدي', 'Cash']
DEPTS = [('الطوارئ', 'طوارئ'), ('العيادات الخارجية', 'عيادة الباطنية'), ('الجراحة', 'عيادة الجراحة العامة'), ('الأسنان', 'عيادة الأسنان'),
         ('النساء والولادة', 'عيادة النساء'), ('الأطفال', 'عيادة الأطفال'), ('العظام', 'عيادة العظام'), ('التنويم', 'جناح 3'), ('الأنف والأذن والحنجرة', 'عيادة ENT')]
DOCTORS = ['د. سامي', 'د. هالة', 'د. Kumar', 'د. منى', 'د. فهد', 'د. Grace']
CLASSES = ['VIP', 'A', 'B', 'C']
STATUS = ['ساري', 'Active', 'منتهي']


def make_patients(n):
    pats = []
    for i in range(n):
        r = random.random()
        if r < 0.40:
            kind = 'saudi'
        elif r < 0.92:
            kind = 'non'
        else:
            kind = 'unknown'
        canon = random.choice(list(NAT_NON)) if kind == 'non' else None
        if kind == 'saudi':
            nat_values = NAT_SAUDI
            idn = '1' + ''.join(random.choice('0123456789') for _ in range(9))
        elif kind == 'non':
            nat_values = NAT_NON[canon]
            idn = '2' + ''.join(random.choice('0123456789') for _ in range(9))
        else:
            nat_values = ['', 'مواطن']
            idn = random.choice(['1', '2']) + ''.join(random.choice('0123456789') for _ in range(9))
        ins_r = random.random()
        if ins_r < 0.70:
            ins_canon = random.choice(list(INSURERS))
            ins_values = INSURERS[ins_canon]
            ins_kind = 'insured'
        elif ins_r < 0.85:
            ins_canon, ins_values, ins_kind = None, CASH, 'cash'
        else:
            ins_canon, ins_values, ins_kind = None, [''], 'missing'
        pats.append({
            'mrn': f'{100000 + i:07d}',  # leading zero on purpose
            'name': f'{random.choice(FIRST)} {random.choice(LAST)} {random.choice(LAST)}',
            'kind': kind, 'nat_canon': canon, 'nat_values': nat_values, 'id': idn,
            'age': random.randint(0, 85), 'gender': random.choice(['ذكر', 'أنثى']),
            'mobile': '05' + ''.join(random.choice('0123456789') for _ in range(8)),
            'ins_canon': ins_canon, 'ins_values': ins_values, 'ins_kind': ins_kind,
            'policy': f'P-{random.randint(10000, 99999)}' if ins_kind == 'insured' and random.random() > 0.15 else '',
            'class': random.choice(CLASSES) if ins_kind == 'insured' else '',
            'status': random.choice(STATUS) if ins_kind == 'insured' else '',
        })
    return pats


def main():
    pats = make_patients(120)
    # two different patients with the SAME name (must not be merged)
    pats[5]['name'] = pats[6]['name'] = 'أحمد محمد علي'
    pats[5]['kind'] = pats[6]['kind'] = 'non'
    pats[5]['nat_values'], pats[6]['nat_values'] = ['مصري'], ['يمني']
    pats[5]['nat_canon'], pats[6]['nat_canon'] = 'مصر', 'اليمن'
    pats[5]['ins_kind'] = pats[6]['ins_kind'] = 'insured'
    pats[5]['ins_values'] = pats[6]['ins_values'] = ['بوبا']
    pats[5]['ins_canon'] = pats[6]['ins_canon'] = 'بوبا العربية'
    pats[5]['policy'], pats[6]['policy'] = 'P-11111', 'P-22222'
    # one explicit "غير سعودي"
    pats[7].update(kind='non', nat_values=['غير سعودي'], nat_canon='غير سعودي (الدولة غير محددة)')

    base = datetime(2026, 1, 1)
    visits = []  # (sheet, patient, dept, clinic, date, visit_type)
    for p in pats:
        for _ in range(random.choice([1, 1, 1, 2, 3])):
            dept, clinic = random.choice(DEPTS)
            sheet = 'الطوارئ' if dept == 'الطوارئ' else ('Inpatient' if dept == 'التنويم' else 'العيادات')
            vt = {'الطوارئ': 'طوارئ', 'Inpatient': 'تنويم', 'العيادات': 'عيادة خارجية'}[sheet]
            visits.append((sheet, p, dept, clinic, base + timedelta(days=random.randint(0, 300)), vt))

    wb = Workbook()
    wb.remove(wb.active)
    ar_headers = ['م', 'اسم المريض', 'رقم الملف الطبي', 'رقم الهوية/الإقامة', 'الجنسية', 'العمر', 'تاريخ الميلاد', 'الجنس', 'رقم الجوال',
                  'القسم', 'العيادة', 'اسم الطبيب', 'تاريخ الزيارة', 'نوع الزيارة', 'شركة التأمين', 'رقم البوليصة', 'فئة التأمين', 'حالة التأمين', 'ملاحظات']
    en_headers = ['Patient Name', 'MRN', 'Iqama/ID', 'Nationality', 'Age', 'DOB', 'Gender', 'Mobile', 'Department', 'Ward', 'Doctor Name',
                  'Admission Date', 'Visit Type', 'Insurance Company', 'Policy No', 'Insurance Class', 'Insurance Status', 'Room']
    sheets = {}
    for name in ['العيادات', 'الطوارئ', 'Inpatient']:
        ws = wb.create_sheet(name)
        if name == 'Inpatient':
            ws.append(en_headers)
        else:
            ws.append([f'تقرير مراجعي {name} — مستشفى تجريبي'])  # title row above header
            ws.append([])
            ws.append(ar_headers)
        sheets[name] = ws

    expected = {'total_rows': 0, 'saudi_rows': 0, 'non_saudi_rows': 0, 'unknown_rows': 0, 'non_saudi_mrns': set(), 'by_nat_patients': {}, 'by_ins_patients': {}, 'cash_or_missing_mrns': set()}
    counters = {k: 0 for k in sheets}
    for i, (sheet, p, dept, clinic, date, vt) in enumerate(visits):
        nat = random.choice(p['nat_values'])
        ins = random.choice(p['ins_values'])
        dob = datetime(2026 - p['age'], random.randint(1, 12), random.randint(1, 28))
        ws = sheets[sheet]
        counters[sheet] += 1
        if sheet == 'Inpatient':
            ws.append([p['name'], p['mrn'], p['id'], nat, p['age'], dob, 'M' if p['gender'] == 'ذكر' else 'F', p['mobile'], dept, clinic,
                       random.choice(DOCTORS), date, vt, ins, p['policy'], p['class'], p['status'], f'R{random.randint(100, 400)}'])
        else:
            ws.append([counters[sheet], p['name'], p['mrn'], p['id'], nat, p['age'], dob, p['gender'], p['mobile'], dept, clinic,
                       random.choice(DOCTORS), date, vt, ins, p['policy'], p['class'], p['status'], ''])
        # format MRN as text to keep the leading zero
        ws.cell(row=ws.max_row, column=2 if sheet == 'Inpatient' else 3).number_format = '@'
        expected['total_rows'] += 1
        kind = p['kind']
        if kind == 'unknown':
            expected['unknown_rows'] += 1
        elif kind == 'saudi':
            expected['saudi_rows'] += 1
        else:
            expected['non_saudi_rows'] += 1
            expected['non_saudi_mrns'].add(p['mrn'])
        if counters[sheet] == 10:
            ws.append([])  # an empty row in the middle
    # repeated header row in the middle of the clinics sheet + a totals row at the end
    sheets['العيادات'].append(ar_headers)
    sheets['العيادات'].append(['', 'المجموع', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', f'{counters["العيادات"]} زيارة'])
    expected['total_rows'] += 1      # the totals row is a non-empty record...
    expected['unknown_rows'] += 1    # ...with no nationality, so it must land in "unknown" (not silently dropped)

    for p in pats:
        if p['kind'] != 'non' or p['mrn'] not in expected['non_saudi_mrns']:
            continue
        expected['by_nat_patients'][p['nat_canon']] = expected['by_nat_patients'].get(p['nat_canon'], 0) + 1
        if p['ins_kind'] == 'insured':
            expected['by_ins_patients'][p['ins_canon']] = expected['by_ins_patients'].get(p['ins_canon'], 0) + 1
        else:
            expected['cash_or_missing_mrns'].add(p['mrn'])

    for ws in wb.worksheets:
        for col in ws.columns:
            ws.column_dimensions[col[0].column_letter].width = 16
    wb.save(OUT / 'sample_hospital_visits.xlsx')
    expected['non_saudi_patients'] = len(expected['non_saudi_mrns'])
    expected['non_saudi_mrns'] = sorted(expected['non_saudi_mrns'])
    expected['cash_or_missing_mrns'] = sorted(expected['cash_or_missing_mrns'])
    expected['same_name_mrns'] = [pats[5]['mrn'], pats[6]['mrn']]
    (OUT / 'sample_expected.json').write_text(json.dumps(expected, ensure_ascii=False, indent=2), encoding='utf-8')
    print('rows:', expected['total_rows'], 'non-saudi rows:', expected['non_saudi_rows'], 'non-saudi patients:', expected['non_saudi_patients'])


if __name__ == '__main__':
    main()
