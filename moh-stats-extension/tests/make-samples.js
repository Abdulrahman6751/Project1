const XLSX=require('xlsx');
const H=['التاريخ','مجموعة الامراض','عدد الزيارات','سعودي ذكر','سعودي انثى','غير سعودي ذكر','غير سعودي انثى','0-','5-','15-','25-','45-','65 فاكثر','علاج بالطوارئ','تنويم','احالة لمرفق صحي اخر','احالة الى العيادات الخارجية','وفاة بالطوارئ'];
const rows=[H,
 ['14/12/2026','امراض الجهاز التنفسي',10,4,3,2,1,1,2,3,2,1,1,8,1,1,0,0],
 [null,'التسمم',3,1,1,1,0,0,0,1,1,1,0,3,0,0,0,0],
 ['15/12/2026','امراض الجهاز التنفسي',12,5,4,2,1,1,2,3,3,2,1,10,1,1,0,0],
 [null,'المجموع',15,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
];
const wb=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet(rows),'بيانات');
XLSX.writeFile(wb,'multi.xlsx');
const bad=rows.map(r=>r.slice(1));bad[2][2]=5; // sum mismatch on التسمم
const wb2=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb2,XLSX.utils.aoa_to_sheet(bad.slice(0,3)),'اليوم');
XLSX.writeFile(wb2,'single_bad.xlsx');
const pii=[['اسم المريض',...H.slice(1)],['x',...rows[1].slice(1)]];
const wb3=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb3,XLSX.utils.aoa_to_sheet(pii),'s');XLSX.writeFile(wb3,'pii.xlsx');
