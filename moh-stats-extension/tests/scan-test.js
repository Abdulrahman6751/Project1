const { chromium } = require('playwright'); const path=require('path'); const fs=require('fs');
const EXT=path.resolve(__dirname,'..');
const crypto=require('crypto');const extId=[...crypto.createHash('sha256').update(EXT).digest('hex').slice(0,32)].map(c=>String.fromCharCode(97+parseInt(c,16))).join('');
const subs={'1':['باطنة عامة','قلب'],'2':['جراحة عامة','عظام','مسالك'],'3':['أطفال']};
let added=0;
(async()=>{
 fs.rmSync(path.join(__dirname,'ud3'),{recursive:true,force:true});
 const ctx=await chromium.launchPersistentContext(path.join(__dirname,'ud3'),{channel:'chromium',headless:true,args:[`--disable-extensions-except=${EXT}`,`--load-extension=${EXT}`]});
 await ctx.route('https://systems.moh.gov.sa/**',async route=>{const req=route.request();const body=Object.fromEntries(new URLSearchParams(req.postData()||''));
  if(body.add) added++;
  const main=body.main||'';
  const html=`<!DOCTYPE html><html dir="rtl"><head><meta charset="utf-8"></head><body><div id="topbar">مرحبا Test Person | خروج</div>
  <ul id="menu"><li><a href="/HISS/Forms/frmEmergencyStL.aspx">احصائيات الطوارئ</a></li><li><a href="/HISS/Forms/frmDept.aspx">احصائيات العيادات</a></li></ul>
  <span>نموذج رقم ( GDSI - 9 - 9 ) تجربة</span><form method="post"><input type="hidden" name="__VIEWSTATE" value="SECRETVIEWSTATE">
  <table><tr><td>القسم الرئيسي</td><td><select name="main" id="ddlMain" onchange="this.form.submit()"><option value="">اختر</option><option value="1" ${main==='1'?'selected':''}>الباطنة</option><option value="2" ${main==='2'?'selected':''}>الجراحة</option><option value="3" ${main==='3'?'selected':''}>الأطفال</option></select></td>
  <td>القسم الفرعي</td><td><select name="sub" id="ddlSub"><option value="">اختر</option>${(subs[main]||[]).map((t,i)=>`<option value="${i+1}">${t}</option>`).join('')}</select></td></tr></table>
  <fieldset><legend>الجنس</legend><table><tr><td>ذكر</td><td><input type="text" id="txtM" name="m" value="0"></td><td>أنثى</td><td><input type="text" id="txtF" name="f" value="0"></td></tr></table></fieldset>
  <input type="submit" name="add" value="اضافة"> <span style="color:red">تنبيه تجريبي</span></form></body></html>`;
  route.fulfill({contentType:'text/html; charset=utf-8',body:html});});
 const pop=await ctx.newPage(); await pop.goto(`chrome-extension://${extId}/popup.html`); await pop.check('#scanMode'); await pop.waitForTimeout(300);
 const tab=await ctx.newPage(); tab.on('dialog',d=>d.accept()); await tab.goto('https://systems.moh.gov.sa/HISS/Forms/frmDept.aspx'); await tab.waitForTimeout(1200);
 await tab.evaluate(()=>document.getElementById('__moh_scan').shadowRoot.getElementById('scan').click()); await tab.waitForTimeout(500);
 await tab.evaluate(()=>{const r=document.getElementById('__moh_scan').shadowRoot;r.getElementById('sel').value='0';r.getElementById('explore').click();});
 await tab.waitForTimeout(40000);
 console.log('panel:', await tab.evaluate(()=>document.getElementById('__moh_scan').shadowRoot.getElementById('msg').textContent));
 await pop.reload(); await pop.waitForTimeout(500);
 const scans=await pop.evaluate(()=>new Promise(r=>chrome.storage.local.get('scans',x=>r(x.scans))));
 const txt=JSON.stringify(scans);
 console.log('scans:',scans.length,'| leaked name?',txt.includes('Test Person'),'| viewstate?',txt.includes('SECRETVIEWSTATE'),'| add clicked:',added);
 for(const s of scans) console.log(' -',s.note||'(manual)','| title:',s.formTitle,'| sub options:',JSON.stringify((s.controls||s.selects).find(c=>c.id==='ddlSub').options.map(o=>o.text)),s.how||'');
 const c=scans[0].controls; console.log('controls:',c.map(x=>`${x.id}[${x.label}|${x.section}]`).join(', '),'| msgs:',scans[0].messages,'| menu:',scans[0].menu.length,'| legends:',scans[0].legends);
 await ctx.close();
})();
