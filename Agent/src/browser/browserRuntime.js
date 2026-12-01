const fs = require('node:fs');
const path = require('node:path');
const { AgentError, SenderResourceError } = require('../core/errors');
const {COMPOSER_SELECTOR,bindConversationComposer}=require('./conversationComposer');

function resourceError(error,browser,signal) {
  // An abort belongs to lifecycle control. Navigation/selector timeouts can be
  // network failures and are never evidence of an unhealthy sender.
  if (!signal?.aborted && (browser?.connected === false || error?.name === 'TargetCloseError')) return new SenderResourceError('BROWSER_CLOSED');
  return error;
}

function detectChrome(env = process.env) {
  const candidates=[env.ProgramFiles,env['ProgramFiles(x86)'],env.LOCALAPPDATA].filter(Boolean).map(base=>path.join(base,'Google','Chrome','Application','chrome.exe'));
  return candidates.find(file=>fs.existsSync(file)) || null;
}
class BrowserRuntime {
  constructor({directory,config,puppeteer,detector=detectChrome,fetchImpl=globalThis.fetch,headless=false}) {
    this.directory=directory;this.config=config;this.driver=puppeteer;this.detector=detector;this.fetch=fetchImpl;this.headless=headless;
    this.connections=new Map();this.pages=new Set();this.closed=false;
  }
  async available(profile) {
    if (!profile) return false;
    if (profile.mode==='launch') return Boolean(this.detector());
    try {
      const data=await this.version(profile.port,1000);return typeof data.Browser==='string' && /^Chrome\//.test(data.Browser);
    } catch {return false;}
  }
  async version(port,timeoutMs) {
    const response=await this.fetch(`http://127.0.0.1:${port}/json/version`,{signal:AbortSignal.timeout(timeoutMs),redirect:'error'});
    if(!response.ok||!response.body||Number(response.headers.get('content-length')||0)>16384)throw new Error('CDP_RESPONSE_INVALID');
    const chunks=[];let bytes=0;
    for await(const chunk of response.body){bytes+=chunk.length;if(bytes>16384)throw new Error('CDP_RESPONSE_INVALID');chunks.push(Buffer.from(chunk));}
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  }
  async health() {
    const search=await this.available(this.config.search),numbers=Object.values(this.config.automation),automation=numbers.length>0 && (await Promise.all(numbers.map(p=>this.available(p)))).some(Boolean);
    return {lanes:[...(search?['search']:[]),...(automation?['automation']:[])],reason:!search?'CHROME_UNAVAILABLE':!automation?'SENDER_UNAVAILABLE':null};
  }
  getDriver() {
    if(!this.driver) {this.driver=require('puppeteer-extra');this.driver.use(require('puppeteer-extra-plugin-stealth')());}
    return this.driver;
  }
  async connection(profile) {
    if(this.closed)throw new AgentError('BROWSER_CLOSED');
    if(!profile)throw new AgentError('SENDER_UNAVAILABLE');
    const key=`${profile.mode}:${profile.profileKey}:${profile.port || ''}`;
    if(this.connections.has(key))return this.connections.get(key);
    const pending=(async()=>{
      try {
        const driver=this.getDriver();let browser;
        if(profile.mode==='connect') {
          // Discover through loopback, then validate the advertised websocket.
          const endpoint=new URL((await this.version(profile.port,3000)).webSocketDebuggerUrl);
          if(endpoint.protocol!=='ws:' || !['127.0.0.1','localhost','[::1]'].includes(endpoint.hostname) || endpoint.username || endpoint.password || endpoint.port!==String(profile.port))throw new AgentError('INVALID_RESPONSE');
          browser=await driver.connect({browserWSEndpoint:endpoint.href,defaultViewport:null,protocolTimeout:15000});
        } else {
          const executablePath=this.detector();if(!executablePath)throw new SenderResourceError('CHROME_UNAVAILABLE');
          const profiles=path.join(this.directory,'profiles'),userDataDir=path.join(profiles,profile.profileKey);
          fs.mkdirSync(userDataDir,{recursive:true});
          if(!fs.realpathSync(userDataDir).startsWith(path.resolve(profiles)+path.sep))throw new Error();
          browser=await driver.launch({executablePath,userDataDir,headless:this.headless,pipe:true,defaultViewport:null,timeout:15000,protocolTimeout:15000,args:['--no-first-run','--no-default-browser-check']});
        }
        browser.once('disconnected',()=>this.connections.delete(key));
        if(this.closed) {if(profile.mode==='launch')await browser.close();else await browser.disconnect();throw new AgentError('BROWSER_CLOSED');}
        return {browser,owned:profile.mode==='launch'};
      } catch(error) {
        this.connections.delete(key);
        // This refusal is specifically from the validated loopback CDP endpoint.
        if (!this.closed && profile.mode==='connect' && (error.code==='ECONNREFUSED' || error.cause?.code==='ECONNREFUSED')) throw new SenderResourceError('BROWSER_CLOSED');
        throw resourceError(error);
      }
    })();
    this.connections.set(key,pending);return pending;
  }
  async page(profile,signal) {
    const {browser}=await this.connection(profile);
    const page=await browser.newPage();this.pages.add(page);page.setDefaultTimeout(15000);page.setDefaultNavigationTimeout(30000);
    const close=()=>{page.close().catch(()=>{});};signal?.addEventListener('abort',close,{once:true});if(signal?.aborted)close();
    return {page,close:async()=>{signal?.removeEventListener('abort',close);this.pages.delete(page);await page.close().catch(()=>{});}};
  }
  async *search(context,{signal,live}) {
    const owned=await this.page(this.config.search,signal),page=owned.page;
    try {
      live();await page.goto(`https://www.google.com.br/maps/search/${encodeURIComponent(context.search.niche+' em '+context.search.location)}`,{waitUntil:'domcontentloaded'});
      let index=0,empty=0;
      while(index<250 && empty<5) {
        live();const items=await page.$$('a.hfpxzc');
        if(index>=items.length) {await page.evaluate(()=>document.querySelector('div[role="feed"]')?.scrollBy(0,1200));await new Promise(r=>setTimeout(r,1000));empty++;continue;}
        empty=0;await items[index++].click();await new Promise(r=>setTimeout(r,1000));live();
        const item=await page.evaluate(()=>{
          const nameEl=Array.from(document.querySelectorAll('h1')).find(h=>h.innerText.trim()&&!/Resultados|Patrocinado/.test(h.innerText));
          const panel=nameEl?.closest('div[role="main"]')||document;
          const ratingText=panel.querySelector('.F7nice')?.innerText||'';
          return {name:nameEl?.innerText||'',phone:panel.querySelector('button[data-tooltip="Copiar número de telefone"]')?.innerText||'',hasWebsite:Boolean(panel.querySelector('a[data-tooltip="Abrir website"]')),niche:panel.querySelector('button[data-item-id="category"]')?.innerText||'Geral',neighborhood:panel.querySelector('button[data-item-id="address"]')?.innerText?.split(',')[1]||'Centro',rating:parseFloat(ratingText.replace(',','.'))||0,reviewsCount:parseInt(/\(([\d.]+)\)/.exec(ratingText)?.[1]?.replace(/\D/g,''))||0};
        });
        item.phone=item.phone.replace(/\D/g,'');if(item.phone.length===11)item.phone='55'+item.phone;
        for(const key of ['name','niche','neighborhood'])item[key]=item[key].replace(/[\x00-\x1f]/g,' ').trim().slice(0,200);
        const p=context.search;
        if(item.name&&/^55\d{2}9\d{8}$/.test(item.phone)&&item.rating>=p.minRating&&item.reviewsCount>=p.minReviews&&item.reviewsCount<=1000000&&(p.websiteFilter==='any'||item.hasWebsite===(p.websiteFilter==='with')))yield item;
      }
    } finally {await owned.close();}
  }
  async conversation(context,{signal,live}) {
    if(typeof context.phone!=='string'||!/^\d{10,15}$/.test(context.phone))throw new AgentError('WHATSAPP_UNAVAILABLE');
    const owned=await this.page(this.config.automation[String(context.sendingNumberId)],signal),page=owned.page;
    let composer;
    try {live();await page.goto(`https://web.whatsapp.com/send?phone=${encodeURIComponent(context.phone)}`,{waitUntil:'domcontentloaded'});}
    catch(error) {await owned.close();throw resourceError(error,page.browser(),signal);}
    return {
      observe:async()=>{
        try {
          const ready=await page.waitForSelector(COMPOSER_SELECTOR,{visible:true});await ready?.dispose();
          live();composer=await bindConversationComposer(page,context.phone);
        }
        catch(error) {
          const classified=resourceError(error,page.browser(),signal);
          if (classified instanceof SenderResourceError || signal?.aborted) throw classified;
          if(error?.name!=='TimeoutError')throw classified;
          const invalid=await page.evaluate(()=>Array.from(document.querySelectorAll('[role="dialog"]')).some(el=>/número.*inválido|phone number.*invalid/i.test(el.innerText)));
          if(invalid)return 'invalid_number';throw new AgentError('WHATSAPP_UNAVAILABLE');
        }
        if(context.replied)return 'reply_detected';
        if(context.type==='followup'&&context.referenceAt) {
          const dates=await page.$$eval('div.message-in span.copyable-text',els=>els.filter(el=>Boolean(el.innerText.trim())).map(el=>el.getAttribute('data-pre-plain-text')||''));
          const replied=dates.some(text=>{const m=/\[(\d{1,2}):(\d{2}),\s(\d{1,2})\/(\d{1,2})\/(\d{4})\]/.exec(text);return m&&new Date(+m[5],+m[4]-1,+m[3],+m[1],+m[2])>new Date(context.referenceAt);});
          if(replied)return 'reply_detected';
        }
        return null;
      },
      send:async(text,admit)=>{
        try {
        admit();if(!composer)throw new AgentError('WHATSAPP_UNAVAILABLE');
        await composer.arm();await composer.editor.click();await composer.assert(true);const lines=text.split('\n');
        for(let i=0;i<lines.length;i++){
          admit();await composer.assert(true);await page.keyboard.type(lines[i]);await composer.assert(true);
          if(i<lines.length-1){await page.keyboard.down('Shift');try{admit();await composer.assert(true);await page.keyboard.press('Enter');}finally{await page.keyboard.up('Shift');}}
        }
        admit();await composer.assert(true);await page.keyboard.press('Enter');
        await composer.assertNotBlocked();
        } catch(error) {throw resourceError(error,page.browser(),signal);}
        finally {await composer?.disarm().catch(()=>{});}
      },close:async()=>{try{await composer?.close();}finally{await owned.close();}},
    };
  }
  async close() {
    this.closed=true;
    await Promise.allSettled([...this.pages].map(page=>page.close()));this.pages.clear();
    const entries=await Promise.allSettled(this.connections.values());this.connections.clear();
    await Promise.allSettled(entries.filter(r=>r.status==='fulfilled').map(async({value})=>value.owned?value.browser.close():value.browser.disconnect()));
  }
}
module.exports={BrowserRuntime,detectChrome};
