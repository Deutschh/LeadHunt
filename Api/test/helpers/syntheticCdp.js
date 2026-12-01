// Test-only CDP peer: no eval, Chrome, HTTP client or actual navigation.
const http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const {createHash}=require('node:crypto');
const {WebSocketServer}=require('ws');
const canonical=s=>String(s).replace(/\/\/# sourceURL=.*$/gm,'').replace(/\s+/g,'');
// Inert registration of the pinned Puppeteer/stealth initialization scripts.
// A dependency/script change requires explicit review of this test fixture.
const initializationHashes=new Set([
  'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855','917dde3dacb2e2c8057fae3450de6ec5ab8b94b3d7066181799e6dbc08f4d46a',
  '6aeb77d76417d587770d5e47324264f434559e2d2fd4976860941c312f2c3d42','31b2d7a437d1508b53757337b0e0ab2e388daf9579e1542c63ba15d89091d53e',
  'e3978f0b7defeebaf214d2481ec5f945e68ffafae0201863a4f6280ed8e352bb','33d1f9dd92051e2c830622852dc503e1258e6a20cedd74b35a8972f1cdd5a909',
  '87c823e0df5cf1be97889e5552c8265675cef606986fd7bcfbf443b7ebcd42bb','de459c9f83415d3971ea0b5a079df95afd5772dfb9d512a7e96ff9064891ecfe',
  '9d693004961a7726d86c7360c7578e6c452eb6689606e7e83094c1aaa8bd32ac','d495cc9c3f704da52bb8825739c98e0ea167b86a03cd6967ed6fcf5318849f77',
  '7aa335ce6414c862cbae7c13695f2291976f1214a4927c20b6349927c8383e71','596bae030a442b0e22ee6c7d67a3ce12c0b51096b7a1b97f90a3231df484c887',
  '32eb72f5c2bbc50e584989fda967ff279235fde3ff783e4f4b831f2882572615','7760c775325d0cfc6ad56c554609226af1c8fac74faf3d546b18499a8e3c15b7'
]);
// Top-level contracts for the pinned client. Unknown flags cannot silently turn
// an implemented command into another operation. No generic success handler.
const parameterKeys={
  'Target.getBrowserContexts':[],'Browser.getVersion':[],'Browser.getBrowserCommandLine':[],
  'Target.createTarget':['url','browserContextId','background'],'Target.attachToTarget':['targetId','flatten'],
  'Target.setDiscoverTargets':['discover','filter'],'Target.setAutoAttach':['autoAttach','waitForDebuggerOnStart','flatten','filter'],
  'Target.closeTarget':['targetId'],'Page.getFrameTree':[],'Page.enable':[],'Runtime.enable':[],
  'Page.createIsolatedWorld':['frameId','worldName','grantUniveralAccess'],
  'Page.addScriptToEvaluateOnNewDocument':['source','worldName','includeCommandLineAPI','runImmediately'],
  'Page.navigate':['url','referrer','frameId','referrerPolicy'],'Page.setLifecycleEventsEnabled':['enabled'],
  'Runtime.evaluate':['expression','contextId','returnByValue','awaitPromise','userGesture','includeCommandLineAPI','silent','objectGroup','disableBreaks','throwOnSideEffect','timeout','replMode','allowUnsafeEvalBlockedByCSP','uniqueContextId'],
  'Runtime.callFunctionOn':['functionDeclaration','executionContextId','arguments','returnByValue','awaitPromise','userGesture','silent','objectId','objectGroup','throwOnSideEffect','uniqueContextId'],
  'Runtime.getProperties':['objectId','ownProperties','accessorPropertiesOnly','generatePreview','nonIndexedPropertiesOnly'],
  'Runtime.releaseObject':['objectId'],'Runtime.addBinding':['name','executionContextId','executionContextName'],'Runtime.runIfWaitingForDebugger':[],
  'DOM.describeNode':['objectId','nodeId','backendNodeId','depth','pierce'],'DOM.resolveNode':['backendNodeId','nodeId','executionContextId','objectGroup'],
  'Input.dispatchMouseEvent':['type','x','y','modifiers','timestamp','button','buttons','clickCount','force','pointerType'],
  'Network.enable':['maxTotalBufferSize','maxResourceBufferSize','maxPostDataSize','enableDurableMessages'],
  'Network.setCacheDisabled':['cacheDisabled'],'Network.setBypassServiceWorker':['bypass'],
  'Network.setUserAgentOverride':['userAgent','acceptLanguage','platform','userAgentMetadata'],
  'Security.setIgnoreCertificateErrors':['ignore'],'Performance.enable':['timeDomain'],'Log.enable':[],
  'Emulation.setFocusEmulationEnabled':['enabled'],'Emulation.setIdleOverride':['isUserActive','isScreenUnlocked'],
  'Emulation.setEmulatedMedia':['media','features']
};
function operationCatalog(){
  const catalog=new Map(),add=(key,source)=>catalog.set(canonical(source),key);
  const core=path.resolve(__dirname,'../../../Agent/node_modules/puppeteer-core/lib/cjs/puppeteer');
  const {ScriptInjector}=require(path.join(core,'common/ScriptInjector.js'));
  new ScriptInjector().inject(s=>add('utility',s),true);
  add('binding',require(path.join(core,'cdp/utils.js')).addPageBinding.toString());
  add('query',require(path.join(core,'common/CSSQueryHandler.js')).CSSQueryHandler.querySelectorAll.toString());
  add('document','document');
  add('document','() => { return document; }');
  add('iterator','iterable => { return (async function* () { yield* iterable; })(); }');
  add('array','async (iterator, size) => { const results = []; while (results.length < size) { const result = await iterator.next(); if (result.done) { break; } results.push(result.value); } return results; }');
  add('connected',"async (element) => { if (!element.isConnected) { return 'Node is detached from document'; } if (element.nodeType !== Node.ELEMENT_NODE) { return 'Node is not of type HTMLElement'; } return; }");
  add('svg','element => { return element instanceof SVGElement; }');
  add('visible','async (element, threshold) => { const visibleRatio = await new Promise(resolve => { const observer = new IntersectionObserver(entries => { resolve(entries[0].intersectionRatio); observer.disconnect(); }); observer.observe(element); }); return threshold === 1 ? visibleRatio === 1 : visibleRatio > threshold; }');
  add('rects','element => { if (!(element instanceof Element)) { return null; } return [...element.getClientRects()].map(rect => { return { x: rect.x, y: rect.y, width: rect.width, height: rect.height }; }); }');
  add('viewport','() => { return { documentWidth: document.documentElement.clientWidth, documentHeight: document.documentElement.clientHeight, }; }');
  const browser=fs.readFileSync(path.resolve(__dirname,'../../../Agent/src/browser/browserRuntime.js'),'utf8').replace(/\r/g,'');
  const extract=browser.split('const item=await page.evaluate(')[1]?.split(');\n        item.phone=')[0];
  if(!extract)throw new Error('CDP_EXECUTOR_CONTRACT_CHANGED');add('extract',extract);
  add('scroll','()=>document.querySelector(\'div[role="feed"]\')?.scrollBy(0,1200)');
  return catalog;
}
async function startSyntheticCdp(){
  const methods=[],violations=[],extractions=[],extractionRequests=[],navigations=[],scriptHashes=new Set(),catalog=operationCatalog();
  const server=http.createServer(),wss=new WebSocketServer({noServer:true}),timers=new Set();
  const extractionTasks=new Set();let ordinal=0,scenario=null,closed=false,round=0,createdTargets=0;
  const fail=(code,method,source)=>violations.push({code,method,...(source?{operationHash:createHash('sha256').update(canonical(source)).digest('hex')}:{})});
  const assertHealthy=()=>{if(violations.length)throw new Error('SYNTHETIC_CDP_VIOLATION');};
  function setScenario(value){
    assertHealthy();const {id,candidates,url,extractionDelayMs=0,beforeExtract}=value;
    if(!id||!Array.isArray(candidates)||candidates.length>250||!url?.startsWith('https://www.google.com.br/maps/search/')||!Number.isInteger(extractionDelayMs)||extractionDelayMs<0||extractionDelayMs>2000)throw new Error('INVALID_CDP_SCENARIO');
    if(beforeExtract!==undefined&&typeof beforeExtract!=='function')throw new Error('INVALID_CDP_SCENARIO');
    scenario={id,candidates:structuredClone(candidates),url,extractionDelayMs,beforeExtract};
  }
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  const port=server.address().port;
  server.on('request',(req,res)=>{
    if(req.method!=='GET'||req.url!=='/json/version'){fail('UNEXPECTED_HTTP','HTTP');res.writeHead(404).end();return;}
    res.setHeader('Content-Type','application/json');res.end(JSON.stringify({Browser:'Chrome/142.0.0.0',webSocketDebuggerUrl:`ws://127.0.0.1:${port}/devtools/browser/synthetic`}));
  });
  server.on('upgrade',(req,socket,head)=>{
    if(req.url!=='/devtools/browser/synthetic'||!['127.0.0.1','::ffff:127.0.0.1'].includes(socket.remoteAddress)){fail('UNEXPECTED_UPGRADE','HTTP');socket.destroy();return;}
    wss.handleUpgrade(req,socket,head,ws=>wss.emit('connection',ws));
  });
  wss.on('connection',socket=>{
    socket.on('error',()=>{});
    const targets=new Map(),retiredTargets=new Set(),sessions=new Map(),objects=new Map();let selected=null,clicked=false;
    const send=v=>{if(socket.readyState===1)socket.send(JSON.stringify(v));};
    const event=(method,params,sessionId)=>send({method,params,...(sessionId?{sessionId}:{})});
    const object=(kind,value)=>{const objectId=kind+'-'+(++ordinal);objects.set(objectId,{kind,value});return {type:'object',...(['node','document'].includes(kind)?{subtype:'node',className:kind==='node'?'HTMLAnchorElement':'HTMLDocument'}:{}),objectId};};
    socket.on('message',raw=>{
      let message;try{message=JSON.parse(raw);}catch{fail('INVALID_JSON','CDP');socket.close();return;}
      const {id,method,params={},sessionId}=message;methods.push(method);
      const result=v=>send({id,result:v||{},...(sessionId?{sessionId}:{})});
      const reject=(code,source)=>{fail(code,method,source);send({id,error:{code:-32601,message:code},...(sessionId?{sessionId}:{})});};
      if(parameterKeys[method]&&(!params||typeof params!=='object'||Array.isArray(params)||Object.keys(params).some(key=>!parameterKeys[method].includes(key))))return reject('UNSUPPORTED_PARAMETERS');
      if(sessionId&&!sessions.has(sessionId))return reject('UNKNOWN_SESSION');
      const frameId=sessions.get(sessionId)||'frame',args=params.arguments||[],ref=i=>objects.get(args[i]?.objectId);
      switch(method){
        case 'Target.getBrowserContexts':result({browserContextIds:[]});break;
        case 'Browser.getVersion':result({protocolVersion:'1.3',product:'Chrome/142.0.0.0',revision:'synthetic',userAgent:'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36',jsVersion:'synthetic'});break;
        case 'Browser.getBrowserCommandLine':result({arguments:[]});break;
        case 'Target.createTarget':{
          if(params.url!=='about:blank')return reject('UNEXPECTED_TARGET');
          const targetId='page-'+(++ordinal),sid='session-'+ordinal,info={targetId,type:'page',title:'Synthetic',url:'about:blank',attached:true,canAccessOpener:false};targets.set(targetId,info);sessions.set(sid,targetId);
          createdTargets++;
          result({targetId});event('Target.targetCreated',{targetInfo:info});event('Target.attachedToTarget',{sessionId:sid,targetInfo:info,waitingForDebugger:false});break;
        }
        case 'Target.attachToTarget':{const info=targets.get(params.targetId);if(!info)return reject('UNKNOWN_TARGET');const sid='attached-'+(++ordinal);sessions.set(sid,params.targetId);result({sessionId:sid});event('Target.attachedToTarget',{sessionId:sid,targetInfo:info,waitingForDebugger:false});break;}
        case 'Page.getFrameTree':result({frameTree:{frame:{id:frameId,loaderId:'initial',url:'about:blank',securityOrigin:'null',mimeType:'text/html'}}});break;
        case 'Runtime.enable':result();event('Runtime.executionContextCreated',{context:{id:1,origin:'null',name:'',uniqueId:frameId+'-main',auxData:{isDefault:true,type:'default',frameId}}},sessionId);break;
        case 'Page.createIsolatedWorld':result({executionContextId:2});event('Runtime.executionContextCreated',{context:{id:2,origin:'null',name:params.worldName||'',uniqueId:frameId+'-isolated',auxData:{isDefault:false,type:'isolated',frameId}}},sessionId);break;
        case 'Page.addScriptToEvaluateOnNewDocument':{const hash=createHash('sha256').update(canonical(params.source)).digest('hex');if(!initializationHashes.has(hash))return reject('UNIMPLEMENTED_INITIALIZATION');scriptHashes.add(hash);result({identifier:'script-'+(++ordinal)});break;} // Never evaluated.
        case 'Page.navigate':{
          const page=targets.get(frameId);if(!page)return reject('UNKNOWN_TARGET');
          if(params.url==='about:blank'&&page.navigated)return reject('UNEXPECTED_NAVIGATION');page.navigated=true;
          if(params.url!=='about:blank'&&(scenario?params.url!==scenario.url:params.url!=='https://www.google.com.br/maps/search/Synthetic%20em%20Synthetic'))return reject('UNEXPECTED_NAVIGATION');
          if(params.url!=='about:blank'){page.round=++round;page.scenario=scenario;}
          navigations.push({scenarioId:scenario?.id||'empty',round:page.round||0,targetId:frameId,syntheticOnly:true,blank:params.url==='about:blank'});const loaderId='navigation-'+(++ordinal);result({frameId,loaderId});
          event('Page.frameStartedLoading',{frameId},sessionId);event('Page.frameNavigated',{frame:{id:frameId,loaderId,url:params.url,securityOrigin:'https://synthetic.invalid',mimeType:'text/html'}},sessionId);
          for(const [name,timestamp] of [['init',1],['DOMContentLoaded',2],['load',3]])event('Page.lifecycleEvent',{frameId,loaderId,name,timestamp},sessionId);
          event('Page.frameStoppedLoading',{frameId},sessionId);break;
        }
        case 'Runtime.evaluate':case 'Runtime.callFunctionOn':{
          const source=params.expression||params.functionDeclaration,op=catalog.get(canonical(source));
          const value=v=>result({result:v===undefined?{type:'undefined'}:{type:typeof v,value:v}});
          switch(op){
            case 'utility':result({result:object('utility')});break;
            case 'binding':if(args[0]?.value!=='internal'||!['__ariaQuerySelector','__ariaQuerySelectorAll'].includes(args[1]?.value)||args[2]?.value!=='puppeteer_')return reject('UNEXPECTED_BINDING');value();break;
            case 'document':result({result:object('document')});break;
            case 'query':if(args[1]?.value!=='a.hfpxzc'||ref(0)?.kind!=='document')return reject('UNEXPECTED_SELECTOR');result({result:object('list',(scenario?.candidates||[]).map((_,i)=>i))});break;
            case 'iterator':if(ref(0)?.kind!=='list')return reject('INVALID_ITERABLE');result({result:object('iterator',{items:ref(0).value,offset:0})});break;
            case 'array':{const iterator=ref(0);if(iterator?.kind!=='iterator'||!Number.isInteger(args[1]?.value))return reject('INVALID_ITERATOR');const values=iterator.value.items.slice(iterator.value.offset,iterator.value.offset+args[1].value);iterator.value.offset+=values.length;result({result:object('array',values)});break;}
            case 'connected':if(ref(0)?.kind!=='node')return reject('INVALID_ELEMENT');value();break;
            case 'svg':value(false);break;
            case 'visible':value(true);break;
            case 'rects':if(ref(0)?.kind!=='node')return reject('INVALID_ELEMENT');selected=ref(0).value;clicked=false;value([{x:10,y:10,width:100,height:30}]);break;
            case 'viewport':value({documentWidth:1000,documentHeight:800});break;
            case 'scroll':value();break;
            case 'extract':{
              const target=targets.get(frameId),current=target?.scenario||scenario,index=selected,candidate=current?.candidates[index];if(!candidate||!clicked)return reject('NO_CLICKED_CANDIDATE');clicked=false;
              const activity={scenarioId:current.id,candidateId:candidate.name,index:index+1,round:target?.round||0,targetId:frameId,at:Date.now()};extractionRequests.push(activity);
              try{current.beforeExtract?.({...activity});}catch{return reject('CDP_BARRIER_FAILED');}
              const requestedAt=performance.now();
              const task={targetId:frameId,cancelled:false,timer:null,cancel(){this.cancelled=true;clearTimeout(this.timer);timers.delete(this.timer);extractionTasks.delete(this);}};extractionTasks.add(task);
              const deliver=()=>{if(task.cancelled||!targets.has(frameId)||socket.readyState!==1){task.cancel();return;}const remaining=current.extractionDelayMs-(performance.now()-requestedAt);if(remaining>0){schedule(Math.ceil(remaining));return;}extractionTasks.delete(task);extractions.push({...activity,at:Date.now(),delayMs:current.extractionDelayMs,waitedMs:performance.now()-requestedAt});value(candidate);};
              const schedule=delay=>{const timer=setTimeout(()=>{timers.delete(timer);if(!closed)deliver();},delay);task.timer=timer;timers.add(timer);};schedule(current.extractionDelayMs);break;
            }
            default:reject('UNIMPLEMENTED_OPERATION',source);
          }break;
        }
        case 'Runtime.getProperties':{const item=objects.get(params.objectId);if(item?.kind!=='array')return reject('UNKNOWN_OBJECT');result({result:item.value.map((index,i)=>({name:String(i),enumerable:true,configurable:true,value:object('node',index)})),internalProperties:[]});break;}
        case 'DOM.describeNode':{const item=objects.get(params.objectId);if(!item||!['node','document'].includes(item.kind))return reject('UNKNOWN_NODE');result({node:{nodeId:1,backendNodeId:item.kind==='node'?item.value+2:1,nodeType:item.kind==='node'?1:9,nodeName:item.kind==='node'?'A':'#document',localName:'',nodeValue:''}});break;}
        case 'DOM.resolveNode':result({object:params.backendNodeId===1?object('document'):object('node',params.backendNodeId-2)});break;
        case 'Runtime.releaseObject':objects.delete(params.objectId);result();break;
        case 'Runtime.addBinding':if(!['puppeteer___ariaQuerySelector','puppeteer___ariaQuerySelectorAll'].includes(params.name))return reject('UNEXPECTED_BINDING');result();break;
        case 'Input.dispatchMouseEvent':if(!['mouseMoved','mousePressed','mouseReleased'].includes(params.type)||selected===null)return reject('UNEXPECTED_INPUT');if(params.type==='mouseReleased')clicked=true;result();break;
        case 'Target.closeTarget':if(!targets.has(params.targetId)){if(retiredTargets.has(params.targetId)){result({success:false});break;}return reject('UNKNOWN_TARGET');}for(const task of extractionTasks)if(task.targetId===params.targetId)task.cancel();result({success:true});targets.delete(params.targetId);retiredTargets.add(params.targetId);for(const [sid,tid] of sessions)if(tid===params.targetId){event('Target.detachedFromTarget',{sessionId:sid,targetId:tid});sessions.delete(sid);}event('Target.targetDestroyed',{targetId:params.targetId});break;
        case 'Runtime.runIfWaitingForDebugger':case 'Target.setDiscoverTargets':case 'Target.setAutoAttach':case 'Page.enable':case 'Page.setLifecycleEventsEnabled':case 'Network.enable':case 'Network.setCacheDisabled':case 'Network.setBypassServiceWorker':case 'Security.setIgnoreCertificateErrors':case 'Performance.enable':case 'Log.enable':case 'Emulation.setFocusEmulationEnabled':case 'Network.setUserAgentOverride':case 'Emulation.setIdleOverride':case 'Emulation.setEmulatedMedia':result();break;
        default:reject('UNEXPECTED_METHOD');
      }
    });
  });
  return {port,methods,violations,extractions,extractionRequests,navigations,scriptHashes,setScenario,assertHealthy,
    activity:()=>({createdTargets,searches:navigations.filter(n=>!n.blank).length,extractionRequests:extractionRequests.length,extractions:extractions.length,pendingExtractions:extractionTasks.size}),
    cancelPending(){for(const task of extractionTasks)task.cancel();},
    close:async()=>{if(closed)return;closed=true;for(const task of extractionTasks)task.cancel();for(const timer of timers)clearTimeout(timer);for(const client of wss.clients)client.terminate();await new Promise(resolve=>wss.close(resolve));await new Promise(resolve=>server.close(resolve));}};
}
module.exports={startSyntheticCdp,operationCatalog};
