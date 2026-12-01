const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {randomBytes}=require('node:crypto');
const {LocalConfig}=require('../src/platform/localConfig');
const {CredentialStore}=require('../src/platform/credentialStore');
const {LocalLogger}=require('../src/platform/logging');
const {cleanupLocal}=require('../src/platform/cleanup');
const {BrowserRuntime}=require('../src/browser/browserRuntime');
const {EventEmitter}=require('node:events');
const {SenderResourceError,failureReport}=require('../src/core/errors');

test('browser navigation timeout is not invalid-number evidence or a sender health failure',async t=>{
  const root=temporary(t),timeout=Object.assign(new Error('synthetic timeout'),{name:'TimeoutError'});
  const fakeBrowser=new EventEmitter();fakeBrowser.connected=true;
  fakeBrowser.newPage=async()=>({browser:()=>fakeBrowser,setDefaultTimeout(){},setDefaultNavigationTimeout(){},goto:async()=>{throw timeout;},close:async()=>{}});
  const browser=new BrowserRuntime({directory:root,config:{automation:{1:{mode:'launch',profileKey:'fixture'}}},detector:()=>'/synthetic',puppeteer:{launch:async()=>fakeBrowser}});
  await assert.rejects(browser.conversation({phone:'5511999999999',sendingNumberId:1},{live(){}}),error=>{
    assert.equal(error,timeout);assert.equal('localFailure' in failureReport(error),false);return true;
  });
  const missing=new BrowserRuntime({directory:root,config:{},detector:()=>null});
  await assert.rejects(missing.connection({mode:'launch',profileKey:'fixture'}),error=>error instanceof SenderResourceError && error.code==='CHROME_UNAVAILABLE');
});

function temporary(t){const root=fs.mkdtempSync(path.join(os.tmpdir(),'leadhunt-stage8-unit-'));t.after(()=>{if(path.dirname(root)!==path.resolve(os.tmpdir())||!path.basename(root).startsWith('leadhunt-stage8-'))throw new Error('unsafe');fs.rmSync(root,{recursive:true,force:true});});return root;}
test('local configuration rejects secrets, arbitrary paths/IDs and non-test HTTP; corrupt file is preserved',t=>{
  const root=temporary(t),store=new LocalConfig(root),config=store.load();store.save(config);assert.deepEqual(store.load(),config);
  for(const change of [{schemaVersion:2},{apiOrigin:'http://example.test'},{search:{mode:'launch',profileKey:'../escape'}},{automation:{admin:{mode:'launch',profileKey:'x'}}},{credential:'private'}])assert.throws(()=>store.save({...config,...change}));
  fs.writeFileSync(store.file,'{broken');assert.throws(()=>store.load());assert.equal(fs.readFileSync(store.file,'utf8'),'{broken');
});
test('credential store separates secret, binds origin, fails closed and removes credential',async t=>{
  const root=temporary(t),value=randomBytes(32).toString('base64url');let available=true;
  const storage={isAsyncEncryptionAvailable:async()=>available,encryptStringAsync:async text=>Buffer.from(text).reverse(),decryptStringAsync:async data=>({result:Buffer.from(data).reverse().toString()})};
  const store=new CredentialStore(root,storage);await assert.rejects(store.load('https://example.test'),{code:'CREDENTIAL_REQUIRED'});
  await store.save(value,'https://example.test');assert.equal(await store.load('https://example.test'),value);
  await assert.rejects(store.load('https://other.test'),{code:'CREDENTIAL_UNAVAILABLE'});
  available=false;await assert.rejects(store.save(value,'https://example.test'),{code:'CREDENTIAL_UNAVAILABLE'});store.clear();assert.equal(fs.existsSync(store.file),false);
});
test('support logs reject private values, rotate and expire; uninstall preserves preferences/profiles',t=>{
  const root=temporary(t),logger=new LocalLogger(root,{maxBytes:150,retentionMs:1000});
  for(let i=0;i<20;i++)logger.write('runtime_error',{code:'HTTP_TIMEOUT',credential:'secret',message:'private',headers:{authorization:'private'}});
  const names=fs.readdirSync(logger.directory);assert.ok(names.length<=5);
  for(const name of names){const file=path.join(logger.directory,name);assert.doesNotMatch(fs.readFileSync(file,'utf8'),/secret|private|headers/);fs.utimesSync(file,new Date(0),new Date(0));}
  logger.expire();assert.equal(fs.readdirSync(logger.directory).length,0);
  fs.writeFileSync(path.join(root,'config.json'),'{}');fs.writeFileSync(path.join(root,'device.bin'),'encrypted');fs.mkdirSync(path.join(root,'profiles','fixture'),{recursive:true});
  cleanupLocal(root);assert.ok(fs.existsSync(path.join(root,'config.json')));assert.ok(fs.existsSync(path.join(root,'profiles')));assert.equal(fs.existsSync(path.join(root,'device.bin')),false);
  cleanupLocal(root,true);assert.deepEqual(fs.readdirSync(root),[]);
});
test('no Chrome degrades only browser lanes and CDP discovery cannot escape loopback',async t=>{
  const root=temporary(t),config=new LocalConfig(root).load();const browser=new BrowserRuntime({directory:root,config,detector:()=>null});
  assert.deepEqual(await browser.health(),{lanes:[],reason:'CHROME_UNAVAILABLE'});
  let connects=0;browser.driver={connect:()=>{connects++;}};
  browser.fetch=async()=>new Response(JSON.stringify({webSocketDebuggerUrl:'ws://example.test:9222/browser'}));
  await assert.rejects(browser.connection({mode:'connect',port:9222,profileKey:'fixture'}),{code:'INVALID_RESPONSE'});assert.equal(connects,0);
});
test('browser shutdown closes only its own pages and never closes an externally connected Chrome',async t=>{
  const root=temporary(t),calls=[];
  const fake=owned=>{const browser=new EventEmitter();browser.newPage=async()=>({setDefaultTimeout(){},setDefaultNavigationTimeout(){},close:async()=>calls.push('page')});browser.close=async()=>calls.push(owned?'owned-browser':'EXTERNAL-CLOSE');browser.disconnect=async()=>calls.push('disconnect');return browser;};
  const browser=new BrowserRuntime({directory:root,config:{},detector:()=>'/fake',puppeteer:{launch:async()=>fake(true),connect:async()=>fake(false)},fetchImpl:async()=>new Response(JSON.stringify({webSocketDebuggerUrl:'ws://127.0.0.1:9222/devtools/browser/fixture'}))});
  await browser.page({mode:'launch',profileKey:'owned'});await browser.page({mode:'connect',profileKey:'external',port:9222});await browser.close();
  assert.equal(calls.filter(x=>x==='page').length,2);assert.ok(calls.includes('owned-browser'));assert.ok(calls.includes('disconnect'));assert.ok(!calls.includes('EXTERNAL-CLOSE'));
});
