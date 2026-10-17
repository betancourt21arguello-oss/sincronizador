const Module=require('module');const load=Module._load;Module._load=(r,p,i)=> r==='@supabase/supabase-js'?{createClient:()=>({from:()=>({upsert:async()=>({error:null})})})}:load.apply(Module,[r,p,i]);
const {login}=require('./unified_scraper');
const {chromium}=require('playwright');
(async()=>{
 const browser=await chromium.launch({headless:true});
 const page=await (await browser.newPage());
 await login(page);
 await page.waitForTimeout(3000);
 const info=await page.evaluate(() => {
   return {
     title: document.title,
     bodyText: document.body.innerText.slice(0,500),
     tabs: Array.from(document.querySelectorAll('[id^="epxTabBtn"]')).map(e=>e.id+'='+e.getAttribute('aria-selected')),
     rankButtons: Array.from(document.querySelectorAll('button[data-rankvista]')).map(e=>e.outerHTML.slice(0,120)),
     countRank: document.querySelectorAll('button[data-rankvista]').length
   };
 });
 console.log(JSON.stringify(info,null,2).slice(0,3000));
 await browser.close();
})();
