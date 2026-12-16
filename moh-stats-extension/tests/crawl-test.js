const { chromium } = require('playwright'); const path=require('path'); const fs=require('fs'); const crypto=require('crypto');
const EXT=process.env.EXT||path.resolve(__dirname,'..');
const extId=[...crypto.createHash('sha256').update(EXT).digest('hex').slice(0,32)].map(c=>String.fromCharCode(97+parseInt(c,16))).join('');
const UD=path.join(process.env.UDROOT||__dirname,'ud4');
let added=0, posts=[];
const menu=`<div id="topbar">مرحبا Test Person</div><ul id="menu"><li><a href="/HISS/Admin/Users.aspx">إدارة المستخدمين</a></li>
<li><a href="/HISS/Forms/frmEmergencyStL.aspx">احصائيات الطوارئ</a></li><li><a href="/HISS/Forms/frmDept.aspx">احصائيات العيادات</a></li>
<li><a href="/HISS/Forms/frmNoSearch.aspx">نموذج بدون بحث</a></li><li><a href="/HISS/Forms/frmBroken.aspx">نموذج معطل</a></li><li><a href="/HISS/Forms/frmMove.aspx">حركة المرضى المنومين اليومية</a></li><li><a href="/HISS/Forms/frmAdmin.aspx">إحصائية الوظائف الإدارية</a></li><li><a href="/HISS/Forms/frmDay.aspx">التدخلات الجراحية بمراكز جراحة اليوم الواحد</a></li></ul>`;
const page=(b)=>`<!DOCTYPE html><html dir="rtl"><head><meta charset="utf-8"></head><body>${menu}<form method="post"><input type="hidden" name="__VIEWSTATE" value="SECRET">${b}</form></body></html>`;
const subs={'1':['باطنة عامة','قلب'],'2':['جراحة عامة','عظام']};
(async()=>{
 fs.rmSync(UD,{recursive:true,force:true});
 const ctx=await chromium.launchPersistentContext(UD,{channel:'chromium',headless:true,args:[`--disable-extensions-except=${EXT}`,`--load-extension=${EXT}`]});
 await ctx.route('https://systems.moh.gov.sa/**',async route=>{const req=route.request();const u=new URL(req.url());const body=Object.fromEntries(new URLSearchParams(req.postData()||''));
  if(req.method()==='POST') posts.push(u.pathname+' '+Object.keys(body).filter(k=>k!=='__VIEWSTATE').join(','));
  if(body.add) added++;
  const searched=!!(body.search||body.main);
  const H=(b)=>route.fulfill({contentType:'text/html; charset=utf-8',body:page(b)});
  const p=u.pathname;
  if(p==='/HISS/Default.aspx') return H('<div>home</div>');
  if(p==='/HISS/Forms/frmEmergencyStL.aspx') return H(`<span>نموذج رقم (</span><span> 1 – 4 – GDSI </span><span>) الطوارئ المرضية والتسمم</span><table><tr><td>التاريخ</td><td><input name="g" value="16/12/2026"> ميلادي</td></tr></table><input type="submit" name="search" value="بحث">${searched?`<table><tr><td>مجموعة الامراض</td><td><select name="grp" onchange="__doPostBack('grp','')"><option>اختر</option><option>التسمم</option></select></td><td>عدد الزيارات</td><td><input name="v" value="0"></td></tr></table><input type="submit" name="add" value="اضافة">`:''}`);
  if(p==='/HISS/Forms/frmDept.aspx'){const main=body.main||'';return H(`<span>نموذج رقم ( GDSI - 9 - 9 )</span><input type="submit" name="search" value="بحث">${searched?`<table><tr><td>القسم الرئيسي</td><td><select id="ddlMain" name="main" onchange="javascript:setTimeout('__doPostBack(\\'main\\',\\'\\')', 0);this.form.submit()"><option value="">اختر</option><option value="1" ${main==='1'?'selected':''}>الباطنة</option><option value="2" ${main==='2'?'selected':''}>الجراحة</option></select></td><td>القسم الفرعي</td><td><select id="ddlSub" name="sub"><option value="">اختر</option>${(subs[main]||[]).map((t,i)=>`<option value="${i+1}">${t}</option>`).join('')}</select></td></tr></table><input type="submit" name="add" value="اضافة"><input type="submit" name="save" value="حفظ">`:''}`);}
  if(p==='/HISS/Forms/frmNoSearch.aspx') return H(`<span>إحصائيات العيادات الخارجية</span><span>نموذج رقم ( OPD ) العيادات الخارجية</span><table><tr><td>عدد</td><td><input name="n" value="0"></td></tr></table><input type="submit" name="add" value="اضافة">`);
  if(p==='/HISS/Forms/frmBroken.aspx') return route.fulfill({status:302,headers:{location:'/HISS/Error.aspx'}});
  if(p==='/HISS/Forms/frmMove.aspx') return H('<span>حركة المرضى المنومين اليومية</span>');
  if(p==='/HISS/Forms/frmAdmin.aspx') return H('<span>نموذج رقم ( 1 - 4 - GDSI ) إحصائية الوظائف الإدارية</span>');
  if(p==='/HISS/Forms/frmDay.aspx') return H('<span>نموذج رقم - GDSI 6-2 التدخلات الجراحية</span>');
  if(p==='/HISS/Error.aspx') return H('<div>خطأ</div>');
  return route.fulfill({status:404,body:'nf'});});
 const pop=await ctx.newPage(); await pop.goto(`chrome-extension://${extId}/popup.html`); await pop.check('#scanMode'); await pop.waitForTimeout(300);
 const tab=await ctx.newPage(); tab.on('dialog',d=>d.accept());  await tab.goto('https://systems.moh.gov.sa/HISS/Default.aspx'); await tab.waitForTimeout(1200);
 await tab.evaluate(()=>document.getElementById('__moh_scan').shadowRoot.getElementById('crawl').click());
 await tab.waitForTimeout(2500);
 console.log('picker:',await tab.evaluate(()=>[...document.getElementById('__moh_scan').shadowRoot.querySelectorAll('label')].map(l=>(l.querySelector('input').checked?'[x] ':'[ ] ')+l.textContent.trim()).join(' | ')));
 await tab.evaluate(()=>document.getElementById('__moh_scan').shadowRoot.getElementById('go').click());
 let msg='';for(let i=0;i<60;i++){await tab.waitForTimeout(1000);try{msg=await tab.evaluate(()=>document.getElementById('__moh_scan')?.shadowRoot.getElementById('msg')?.textContent||'');}catch{} if(msg.includes('انتهى فحص')) break;}
 console.log('final:',msg);
 await pop.reload(); await pop.waitForTimeout(400);
 const scans=await pop.evaluate(()=>new Promise(r=>chrome.storage.local.get('scans',x=>r(x.scans))));
 const t=JSON.stringify(scans);
 console.log('records:',scans.length,'| add clicked:',added,'| name leaked:',t.includes('Test Person'),'| viewstate:',t.includes('SECRET'),'| bytes:',t.length);
 for(const s of scans) console.log(' -',s.kind||'page','|',s.note,'|',s.controls?s.controls.length+' controls':'',s.selects?JSON.stringify(s.selects.map(x=>x.options.map(o=>o.text).join('/'))):'');
 console.log('POSTs:',posts);
 await ctx.close(); fs.rmSync(UD,{recursive:true,force:true});
})();
