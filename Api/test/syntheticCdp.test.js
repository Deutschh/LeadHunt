require('./helpers/safeTestEnvironment');
const test=require('node:test'),assert=require('node:assert/strict');
const {WebSocket}=require('ws');
const {startSyntheticCdp}=require('./helpers/syntheticCdp');
const {BrowserRuntime}=require('../../Agent/src/browser/browserRuntime');

test('real Puppeteer extracts a synthetic candidate; peer never evaluates code or navigates externally',async t=>{
  const peer=await startSyntheticCdp();
  const browser=new BrowserRuntime({directory:'.',config:{search:{mode:'connect',profileKey:'synthetic',port:peer.port},automation:{}}});
  t.after(async()=>{await browser.close();await peer.close();});
  const candidate={name:'fixture-1',phone:'5511900000001',hasWebsite:false,niche:'Synthetic',rating:4,neighborhood:'Fixture',reviewsCount:1};
  peer.setScenario({id:'unit',candidates:[candidate],url:'https://www.google.com.br/maps/search/Synthetic%20em%20Synthetic',extractionDelayMs:1000});
  const started=performance.now(),items=[];
  try{for await(const item of browser.search({search:{niche:'Synthetic',location:'Synthetic',minRating:0,minReviews:0,websiteFilter:'any'}},{live(){}}))items.push(item);}
  catch(error){t.diagnostic(JSON.stringify({violations:peer.violations,methods:peer.methods.slice(-25)}));throw error;}
  if(peer.violations.length)t.diagnostic(JSON.stringify(peer.violations));peer.assertHealthy();assert.deepEqual(items,[candidate]);assert.ok(performance.now()-started>=1000);
  assert.deepEqual(peer.extractions.map(e=>e.candidateId),['fixture-1']);
  assert.ok(peer.extractions[0].waitedMs>=1000);
});

test('owned page abort cancels the pending extraction and closes only its target',async t=>{
  const peer=await startSyntheticCdp(),controller=new AbortController();
  const browser=new BrowserRuntime({directory:'.',config:{search:{mode:'connect',profileKey:'synthetic',port:peer.port},automation:{}}});
  t.after(async()=>{await browser.close();await peer.close();});
  peer.setScenario({id:'abort',candidates:[{name:'abort',phone:'5511900000001',hasWebsite:false,niche:'Synthetic',rating:4,neighborhood:'Fixture',reviewsCount:1}],url:'https://www.google.com.br/maps/search/Synthetic%20em%20Synthetic',extractionDelayMs:1000,beforeExtract(){controller.abort();}});
  await assert.rejects(async()=>{for await(const _ of browser.search({search:{niche:'Synthetic',location:'Synthetic',minRating:0,minReviews:0,websiteFilter:'any'}},{live(){},signal:controller.signal}))assert.fail('aborted extraction yielded');});
  await new Promise(resolve=>setTimeout(resolve,100));
  if(peer.violations.length)t.diagnostic(JSON.stringify(peer.violations));peer.assertHealthy();assert.equal(peer.activity().pendingExtractions,0);assert.equal(peer.extractions.length,0);
});

for(const [name,message] of [
  ['unknown method',{method:'Browser.download',params:{}}],
  ['unknown target',{method:'Target.closeTarget',params:{targetId:'never-owned'}}],
  ['unimplemented function',{method:'Runtime.evaluate',params:{expression:'fetch("https://example.invalid")'}}],
  ['external navigation',{method:'Page.navigate',params:{url:'https://example.invalid'}}],
  ['real target',{method:'Target.createTarget',params:{url:'https://example.invalid'}}]
  ,['unsupported parameters',{method:'Browser.getVersion',params:{fallback:true}}]
  ,['unknown initialization',{method:'Page.addScriptToEvaluateOnNewDocument',params:{source:'fetch("https://example.invalid")'}}]
])test('CDP fails closed: '+name,async t=>{
  const peer=await startSyntheticCdp();t.after(()=>peer.close());
  const ws=new WebSocket(`ws://127.0.0.1:${peer.port}/devtools/browser/synthetic`);
  await new Promise((resolve,reject)=>{ws.once('open',resolve);ws.once('error',reject);});
  const response=new Promise(resolve=>ws.once('message',raw=>resolve(JSON.parse(raw))));ws.send(JSON.stringify({id:1,...message}));
  assert.ok((await response).error);assert.throws(()=>peer.assertHealthy(),/SYNTHETIC_CDP_VIOLATION/);ws.close();
});
