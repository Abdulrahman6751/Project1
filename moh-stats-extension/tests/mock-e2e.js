const { chromium } = require('playwright');
const crypto = require('crypto');
const path = require('path');
const EXT = path.resolve(__dirname, '..');
const extId = [...crypto.createHash('sha256').update(EXT).digest('hex').slice(0,32)].map(c=>String.fromCharCode(97+parseInt(c,16))).join('');
const FILE = process.argv[2] || 'multi.xlsx';
const state = { rows: {} , existing: JSON.parse(process.argv[3]||'{}') }; // date -> [{group,...}]
const groups = process.env.OPTS ? JSON.parse(process.env.OPTS) : ['امراض الجهاز التنفسي','التسمم','امراض القلب'];
const page = (body) => `<!DOCTYPE html><html dir="rtl"><head><meta charset="utf-8"></head><body><ul id="menu"><li><a href="/HISS/Forms/frmEmergencyStL.aspx">احصائيات الطوارئ</a></li><li>خطأ مقفل نص في القائمة</li></ul>${body}</body></html>`;
const F = [['الجنس والجنسية',['سعودي-ذكر','سعودي-أنثى','غير سعودي-ذكر','غير سعودي-أنثى']],['الفئات العمرية',['0-','5-','15-','25-','45-','65 فأكثر']],['الاجراءات',['علاج بالطوارئ','تنويم','إحالة لمرفق صحي آخر','إحالة الى العيادات الخارجية']]];
let n=0; const ids={};
const id=(l)=>ids[l]||(ids[l]='ctl00_txt'+(n++));
function formPage(p, msg){
  const g = p.g || '15/12/2026', h = p.h || '24/06/1448';
  let html = `<form method="post"><input type="hidden" name="__EVENTTARGET" id="et">
  <table><tr><td>التاريخ</td><td><input type="text" name="g" value="${g}"> ميلادي <input type="text" name="h" value="${h}" readonly> هجري</td></tr></table>
  <input type="submit" name="search" value="بحث">`;
  if (p.shown) {
    const vals = p.vals || {};
    html += `<table><tr><td>مجموعة الامراض</td><td><input type="text" name="code" size="2"></td><td><select name="grp" onchange="document.getElementById('et').value='grp';this.form.submit()"><option value="">اختر</option>${groups.map((x,i)=>`<option value="${i+1}" ${p.grp==String(i+1)?'selected':''}>${x}</option>`).join('')}</select></td><td>عدد الزيارات</td><td><input type="text" name="${id('عدد الزيارات')}" value="${vals['عدد الزيارات']??0}"></td></tr></table>`;
    for (const [sec, ls] of F) html += `<fieldset><legend>${sec}</legend><table><tr>${ls.map(l=>`<td>${l}</td><td><input type="text" name="${id(l)}" value="${vals[l]??0}"></td>`).join('')}</tr></table></fieldset>`;
    html += `<table><tr><td>وفاة بالطوارئ</td><td><input type="text" name="${id('وفاة بالطوارئ')}" value="${vals['وفاة بالطوارئ']??0}"></td></tr></table><input type="submit" name="add" value="اضافة">`;
    const rows = state.rows[g]||[];
    if (rows.length) html += `<table id="ctl00_gvData"><tr><th>المجموعة</th><th>الزيارات</th></tr>${rows.map(r=>`<tr><td>${r.grp}</td><td>${r['عدد الزيارات']}</td></tr>`).join('')}</table>`;
  }
  if (msg) html += `<div>${msg}</div>`;
  return page(html+'</form>');
}
const hij = (g)=>{const [d,m,y]=g.split('/').map(Number);const f=new Intl.DateTimeFormat('en-u-ca-islamic-umalqura-nu-latn',{day:'2-digit',month:'2-digit',year:'numeric',timeZone:'UTC'});const p={};for(const x of f.formatToParts(new Date(Date.UTC(y,m-1,d,12))))p[x.type]=x.value;return `${p.day}/${p.month}/${p.year}`;};
(async()=>{
  for (const [d, rs] of Object.entries(state.existing)) state.rows[d]=rs;
  const ctx = await (require('fs').rmSync('ud2',{recursive:true,force:true}), chromium.launchPersistentContext('ud2', { channel:'chromium', headless: true, args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`] }));
  await ctx.route('https://systems.moh.gov.sa/**', async (route) => {
    const req = route.request(); const u = new URL(req.url()); const p = u.pathname;
    const body = Object.fromEntries(new URLSearchParams(req.postData()||''));
    const html = (h)=>route.fulfill({contentType:'text/html; charset=utf-8', body:h});
    if (p==='/PortalLogin.aspx') {
      if (req.method()==='POST') return html('<script>location.replace("/ConfirmCode.aspx")</script>');
      return html(page(`<form method="post"><table><tr><td>* اسم المستخدم</td><td><input type="text" name="u"></td></tr><tr><td>* كلمة السر</td><td><input type="password" name="p"></td></tr><tr><td>* كود الرمز</td><td><img alt="captcha"><br><input type="text" name="c"></td></tr></table><input type="submit" value="الدخول"></form>`));
    }
    if (p==='/ConfirmCode.aspx') {
      if (req.method()==='POST') { console.log('OTP submitted:', body.code); return html('<script>location.replace("/Applications/ApplicationsList.aspx")</script>'); }
      return html(page(`<form method="post"><table><tr><td>* أدخل الكود</td><td><input type="text" name="code"></td></tr></table><input type="submit" value="تابع"> <input type="button" value="رجوع"></form>`));
    }
    if (p==='/Applications/ApplicationsList.aspx') return html(page(`<a href="/HISS/Default.aspx"><img alt=""></a><br><a href="/HISS/Default.aspx">النظام الاحصائي</a>`));
    if (p==='/HISS/Default.aspx') return html(page('<div>home</div>'));
    if (p==='/HISS/Forms/frmEmergencyStL.aspx') {
      if (req.method()==='POST' && process.env.SLOW) await new Promise(r=>setTimeout(r,Number(process.env.SLOW)));
      if (req.method()==='GET') return html(formPage({}));
      const g = body.g; const h = hij(g);
      const named = {}; for (const [l,i] of Object.entries(ids)) named[l]=body[i];
      if (body.add) {
        const grpName = groups[Number(body.grp)-1];
        (state.rows[g] ||= []).push({grp: grpName, ...named});
        console.log('ADDED', g, grpName, JSON.stringify(named));
        return html(formPage({g,h,shown:true, ...(process.env.KEEP ? {grp: body.grp, vals: named} : {})}, 'تمت الاضافة بنجاح'));
      }
      if (body.__EVENTTARGET==='grp') return html(formPage({g,h,shown:true,grp:body.grp}));
      return html(formPage({g,h,shown:true}));
    }
    return route.fulfill({status:404, body:'nf'});
  });
  const pop = await ctx.newPage();
  await pop.goto(`chrome-extension://${extId}/popup.html`);
  await pop.setInputFiles('#file', path.resolve(FILE));
  await pop.waitForTimeout(500);
  console.log('POPUP MSG:', (await pop.locator('#fileMsg').innerText()).replace(/\n+/g,' | '));
  await pop.fill('#username', 'testuser');
  await pop.evaluate(()=>document.getElementById('username').dispatchEvent(new Event('input')));
  for (const cb of await pop.locator('#days input:not([disabled])').all()) await cb.check();
  console.log('start disabled?', await pop.locator('#start').isDisabled(), (await pop.locator('#startMsg').innerText()).replace(/\n/g,' '));
  if (await pop.locator('#start').isDisabled()) { await ctx.close(); return; }
  const pagesBefore = ctx.pages().length;
  await pop.click('#start').catch(()=>{});
  await new Promise(r=>setTimeout(r,1500));
  const tab = ctx.pages().find(p=>p.url().includes('PortalLogin'));
  tab.on('console', m => m.text().startsWith('DBG') && console.log(m.text().slice(0,600))); tab.on('dialog', async d => { console.log('CONFIRM:', d.message().replace(/\n+/g,' | ')); await d.accept(); });
  const shadowText = async () => tab.evaluate(()=>document.getElementById('__moh_host')?.shadowRoot?.querySelector('.box')?.innerText.replace(/\s+/g,' ').trim()||'');
  console.log('LOGIN username:', await tab.inputValue('input[name=u]'), '| UI:', await shadowText());
  await tab.fill('input[name=p]','pw'); await tab.fill('input[name=c]','1234'); await tab.click('input[value=الدخول]');
  await tab.waitForURL(/ConfirmCode/); await tab.waitForTimeout(800);
  await tab.evaluate(()=>{const r=document.getElementById('__moh_host').shadowRoot;r.getElementById('otp').value='998877';r.getElementById('go').click();});
  for (let i=0;i<Number(process.env.ITER||40);i++){ if (process.env.SLOW) await tab.waitForTimeout(3000);
    await tab.waitForTimeout(1500);
    let t=''; try { t = await shadowText(); } catch { continue; } if(i%3==0) console.log('..', tab.url().split('/').pop(), t.slice(0,80));
    if (t.startsWith('تقرير')) {
      console.log('REPORT:', t.slice(0, Number(process.env.RLEN||600)));
      const dis = await tab.evaluate(()=>document.getElementById('__moh_host').shadowRoot.getElementById('send').disabled);
      if (dis && process.env.SKIP) { console.log('SKIP'); await tab.evaluate(()=>document.getElementById('__moh_host').shadowRoot.getElementById('skip').click()); await tab.waitForTimeout(500); continue; }
      if (dis) { console.log('SEND DISABLED -> stop test'); break; }
      await tab.evaluate(()=>document.getElementById('__moh_host').shadowRoot.getElementById('send').click());
      await tab.waitForTimeout(500);
    } else if (t.includes('انتهى')||t.includes('توقفت')) { console.log('END:', t); break; }
  }
  await ctx.close();
})();
