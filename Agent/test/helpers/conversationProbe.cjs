const {app,BrowserWindow,session}=require('electron');
const assert=require('node:assert/strict'),path=require('node:path'),os=require('node:os');
const {BrowserRuntime}=require('../../src/browser/browserRuntime');
const {createExecutors}=require('../../src/core/executors');
const {failureReport}=require('../../src/core/errors');
const directory=path.resolve(process.argv.find(arg=>arg.startsWith('--probe-dir=')).slice('--probe-dir='.length));
if(path.dirname(directory)!==path.resolve(os.tmpdir())||!path.basename(directory).startsWith('leadhunt-stage8-composer-'))throw new Error('UNSAFE_TEST_DIRECTORY');
app.setPath('userData',directory);
app.on('window-all-closed',()=>{});
const phone='5511900000001',origin='https://web.whatsapp.com',url=origin+'/send?phone='+phone;
const editor='<div id="composer" role="textbox" contenteditable="true"></div>';
const sidebar='<aside><div id="search" role="textbox" contenteditable="true"></div><div id="aux" contenteditable="true"></div></aside>';
const panel=(contents=editor)=>'<div id="main"><header>Fixture conversation</header><section>Fixture messages</section><footer>'+contents+'</footer></div>';
const scenarios=[];let externalRequests=0;

app.whenReady().then(async()=>{
  const isolated=session.fromPartition('composer-fixture');
  // Consume the URL inside this isolated protocol handler. No external request
  // is made; all documents are synthetic and nothing invokes Chromium networking.
  let html='';
  await isolated.protocol.handle('https',request=>{
    if(request.url!==url){externalRequests++;throw new Error('UNEXPECTED_FIXTURE_URL');}
    return new Response(html,{headers:{'Content-Type':'text/html','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'"}});
  });
  isolated.webRequest.onBeforeRequest((request,callback)=>{
    const allowed=request.url===url&&request.resourceType==='mainFrame';
    if(!allowed)externalRequests++;callback({cancel:!allowed});
  });
  async function scenario(name,{body=sidebar+panel(),prepare='',afterObserve='',beforeFinalEnter='',afterFinalEnter='',failure=false,multiline=false}={}){
    const window=new BrowserWindow({show:false,webPreferences:{session:isolated,nodeIntegration:false,contextIsolation:true,sandbox:true}});
    const run=source=>window.webContents.executeJavaScript(source);
    let next=0,closed=false;const effects=[];
    const argument=value=>value&&value.fixtureHandle?`window.__handles[${JSON.stringify(value.fixtureHandle)}]`:JSON.stringify(value);
    const call=(fn,args)=>`(${fn.toString()})(${args.map(argument).join(',')})`;
    function handle(id){return {fixtureHandle:id,evaluate:(fn,...args)=>run(call(fn,[{fixtureHandle:id},...args])),
      async getProperty(key){const child='h'+(++next);await run(`void(window.__handles[${JSON.stringify(child)}]=window.__handles[${JSON.stringify(id)}][${JSON.stringify(key)}])`);return handle(child);},
      asElement(){return this;},async click(){await run(`window.__handles[${JSON.stringify(id)}].focus();window.__handles[${JSON.stringify(id)}].click()`);},
      dispose:async()=>{if(!window.isDestroyed())await run(`delete window.__handles[${JSON.stringify(id)}]`);}};}
    const page={
      async goto(target){assert.equal(target,url);html='<!doctype html><style>body{margin:10px}header,section,footer,aside,[contenteditable]{display:block;min-height:24px;min-width:200px}</style>'+body;await window.loadURL(target);await run('window.__handles={};window.__typed=[];window.__enters=[];window.__shift=false;'+prepare);},
      async waitForSelector(selector){const exists=await run(`Boolean(document.querySelector(${JSON.stringify(selector)}))`);if(!exists)throw Object.assign(new Error('fixture timeout'),{name:'TimeoutError'});return {dispose:async()=>{}};},
      async evaluate(fn,...args){return run(call(fn,args));},
      async evaluateHandle(fn,...args){const id='h'+(++next);await run(`void(window.__handles[${JSON.stringify(id)}]=${call(fn,args)})`);return handle(id);},
      browser:()=>({connected:true}),
      keyboard:{
        async type(text){await run(`(()=>{for(const char of ${JSON.stringify(text)}){const el=document.activeElement;const event=new InputEvent('beforeinput',{bubbles:true,cancelable:true,inputType:'insertText',data:char});if(el.dispatchEvent(event)){window.__typed.push(el.id);el.textContent+=char;el.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:char}));}}})()`);},
        async down(key){assert.equal(key,'Shift');await run('window.__shift=true');},async up(key){assert.equal(key,'Shift');await run('window.__shift=false');},
        async press(key){assert.equal(key,'Enter');if(beforeFinalEnter&&await run('!window.__shift'))await run(beforeFinalEnter);await run('if(document.activeElement.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",shiftKey:window.__shift,bubbles:true,cancelable:true})))window.__enters.push({target:document.activeElement.id,shift:window.__shift})');if(afterFinalEnter&&await run('!window.__shift'))await run(afterFinalEnter);}
      }
    };
    const browser=new BrowserRuntime({directory,config:{automation:{1:{mode:'connect',profileKey:'fixture',port:12345}}}});
    browser.page=async()=>({page,close:async()=>{closed=true;}});
    const original=browser.conversation.bind(browser);
    browser.conversation=async(...args)=>{const conversation=await original(...args),observe=conversation.observe;return {...conversation,observe:async()=>{const result=await observe();if(afterObserve)await run(afterObserve);return result;}};};
    const api={async effect(_job,_ordinal,action){effects.push(action);return action==='begin'?{execute:true}:{status:'acknowledged'};}};
    try{
      const execution=createExecutors({api,browser}).automation({}, {phone,sendingNumberId:1,segments:[multiline?'first\nsecond':'fixture text']},()=>{});
      if(failure)await assert.rejects(execution,error=>{assert.equal(error.code,'WHATSAPP_UNAVAILABLE');assert.equal('localFailure' in failureReport(error),false);return true;});else await execution;
      const actual=await run('({typed:window.__typed,enters:window.__enters,search:document.querySelector("#search")?.textContent||""})');
      assert.equal(actual.search,'');assert.ok(actual.typed.every(id=>id==='composer'));
      if(failure){assert.ok(!effects.includes('ack'));assert.equal(actual.enters.length,0);}else{assert.deepEqual(effects,['begin','ack']);assert.ok(actual.typed.length>0);assert.ok(actual.enters.every(e=>e.target==='composer'));assert.equal(actual.enters.at(-1).shift,false);if(multiline)assert.equal(actual.enters[0].shift,true);}
      assert.equal(closed,true);scenarios.push({name,passed:true});
    }finally{window.destroy();}
  }
  await scenario('correct composer permits the existing multiline flow',{multiline:true});
  await scenario('generic contenteditable before the composer is ignored');
  await scenario('sidebar search never receives text');
  await scenario('two composer editors fail closed',{body:sidebar+panel(editor+'<div role="textbox" contenteditable="true"></div>'),failure:true});
  await scenario('missing composer fails closed',{body:sidebar+panel(''),failure:true});
  await scenario('wrong conversation route refuses typing',{prepare:'history.replaceState(null,"","/send?phone=5511900000002")',failure:true});
  await scenario('wrong page context refuses typing',{body:sidebar+'<div id="other"><header>Other</header><footer>'+editor+'</footer></div>',failure:true});
  await scenario('conversation changes after observation refuses typing',{afterObserve:'document.querySelector("#main header").textContent="Other conversation"',failure:true});
  await scenario('duplicate conversation panels fail closed',{body:sidebar+panel()+panel(),failure:true});
  await scenario('incompatible editor fails closed',{body:sidebar+panel('<textarea id="composer" role="textbox" contenteditable="true"></textarea>'),failure:true});
  await scenario('disabled composer fails closed',{body:sidebar+panel(editor.replace('role="textbox"','role="textbox" aria-disabled="true"')),failure:true});
  await scenario('focus redirected to sidebar fails before typing',{prepare:'document.querySelector("#composer").addEventListener("click",()=>document.querySelector("#search").focus())',failure:true});
  await scenario('focus stolen during typing cannot write remaining characters into search',{prepare:'document.querySelector("#composer").addEventListener("input",()=>document.querySelector("#search").focus(),{once:true})',failure:true});
  await scenario('focus stolen in final Enter window cannot ACK a cancelled event',{beforeFinalEnter:'document.querySelector("#search").focus()',failure:true});
  await scenario('context changed in final Enter window cannot ACK a cancelled event',{beforeFinalEnter:'document.querySelector("#main header").textContent="Other conversation"',failure:true});
  await scenario('legitimate DOM replacement after accepted Enter preserves ACK',{afterFinalEnter:'document.querySelector("#main footer").innerHTML='+JSON.stringify(editor)});
  await scenario('ambiguity introduced before send fails closed',{afterObserve:'document.querySelector("#main footer").insertAdjacentHTML("beforeend",\'<div contenteditable="true" role="textbox"></div>\')',failure:true});
  await scenario('hidden ancestor blocks the composer',{prepare:'document.body.style.opacity="0"',failure:true});
  await scenario('invalid dialog cannot turn a validation failure into invalid-number evidence',{prepare:'document.body.insertAdjacentHTML("beforeend",\'<div role="dialog">número inválido</div>\')',failure:true});
  assert.equal(externalRequests,0);console.log(JSON.stringify({passed:true,externalRequests,scenarios}));app.exit(0);
}).catch(error=>{console.log(JSON.stringify({passed:false,code:error.code||error.message,scenarios}));app.exit(1);});
