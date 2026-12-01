require('./helpers/safeTestEnvironment');
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {CheckpointObserver}=require('./helpers/stage8CloudFixture');
const {SmokeError,validateSmokeArgs,safeRoot,removeRoot,singleInstancePreflight,provisionPipe,startInstalledSmoke}=require('./helpers/stage8InstalledHarness');
const {postgresParent}=require('./helpers/localPostgres');

test('CLI accepts only explicit heartbeat/search/recovery checkpoints, including npm.ps1 argument forwarding',()=>{
  validateSmokeArgs(['--checkpoint','heartbeat'],{});
  validateSmokeArgs(['heartbeat'],{npm_lifecycle_event:'smoke:stage8:installed',npm_config_checkpoint:'true'});
  assert.equal(validateSmokeArgs(['--checkpoint','search'],{}),'search');
  assert.equal(validateSmokeArgs(['--checkpoint','recovery'],{}),'recovery');
  assert.equal(validateSmokeArgs(['search'],{npm_lifecycle_event:'smoke:stage8:installed',npm_config_checkpoint:'true'}),'search');
  for(const args of [[],['heartbeat'],['--checkpoint','job'],['--checkpoint','heartbeat','--device-token=x']])assert.throws(()=>validateSmokeArgs(args,{}),{code:'USAGE_CHECKPOINT_HEARTBEAT_REQUIRED'});
});

const {validateSearchEvidence,createSearchScenarios}=require('./helpers/stage8SearchScenario');
test('evidence refuses credential-shaped values, headers and raw job/candidate payloads',()=>{
  const {assertSafeEvidence}=require('./helpers/stage8InstalledHarness');
  assertSafeEvidence({deviceId:randomUUID(),sessionId:randomUUID(),sha256:'a'.repeat(64),processedCount:9});
  for(const value of [{nested:{value:'a'.repeat(43)}},{deviceToken:'fixture'},{credential:'fixture'},{Authorization:'Bearer fixture'},{headers:{}},{payload:{}},{candidates:[]},{phone:'fixture'}])assert.throws(()=>assertSafeEvidence(value),{code:'UNSAFE_EVIDENCE'});
});
function searchProof(kind='search'){
  const jobId=randomUUID(),attemptId=randomUUID(),deviceId=randomUUID(),sessionId=randomUUID();
  const n=kind==='search'?33:9,candidates=Array.from({length:n},(_,i)=>({name:'candidate-'+i,phone:String(i)}));
  const after=candidates.map((c,i)=>({id:i+1,...c})),before=kind==='search'?[]:after.slice(0,8);
  const base={jobId,attemptId,deviceId,sessionId,status:200};
  const ops=[{...base,action:'claim',at:1},{...base,action:'start',at:2,monotonicMs:0,leasedUntil:'2030-01-01T00:01:30.000Z'},
    {...base,action:'context',at:3},{...base,action:'renew',at:20002,leasedUntil:'2030-01-01T00:01:50.000Z',persistedLease:'2030-01-01T00:01:50.000Z'}];
  const batches=kind==='search'?[candidates.slice(0,32),candidates.slice(32)]:[candidates];
  const receipts=batches.map((batch,ordinal)=>({ordinal,status:'acknowledged',attempt_id:attemptId,effect_key:`search:${jobId}:batch:${ordinal}`,result_summary:{processedCount:batch.length,savedCount:kind==='search'?batch.length:1,outcome:'applied'}}));
  batches.forEach((batch,i)=>ops.push({...base,action:'search-batches/'+i,at:30000+i,ordinal:i,bytes:2000,candidateIds:batch.map(c=>c.name),receipt:receipts[i].result_summary}));
  ops.push({...base,action:'complete',at:40000,monotonicMs:40000,jobStatus:'completed'});
  return {kind,deviceId,sessionId,candidates,before,after,job:{id:jobId,status:'completed',result_summary:{processedCount:n,savedCount:kind==='search'?33:1}},
    attempts:[{id:attemptId,status:'completed',device_id:deviceId,consumer_session_id:sessionId}],receipts,operations:ops,
    extractions:candidates.map((c,i)=>({candidateId:c.name,index:i+1,delayMs:1000,waitedMs:1000})),available:[]};
}
test('search proof requires actual extended renew and a complete from the same continuous identity/attempt',()=>{
  assert.equal(validateSearchEvidence(searchProof()).savedCount,33);
  for(const mutate of [
    p=>{p.operations=p.operations.filter(o=>o.action!=='renew');},
    p=>{const r=p.operations.find(o=>o.action==='renew');r.leasedUntil=p.operations.find(o=>o.action==='start').leasedUntil;r.persistedLease=r.leasedUntil;},
    p=>{p.operations.find(o=>o.action==='renew').persistedLease=null;},
    p=>{p.operations.find(o=>o.action==='complete').sessionId=randomUUID();},
    p=>{p.operations.find(o=>o.action==='complete').attemptId=randomUUID();},
    p=>{p.operations=p.operations.filter(o=>o.action!=='complete');},
    p=>{p.operations.find(o=>o.action==='complete').monotonicMs=24999;},
    p=>{p.operations.find(o=>o.action.startsWith('search-batches/')).bytes=32769;},
    p=>{p.receipts[0].status='started';}
  ]){const proof=searchProof();mutate(proof);assert.throws(()=>validateSearchEvidence(proof));}
});
test('duplicate proof rejects missing/reordered extractions or an accepted candidate other than the ninth',()=>{
  assert.equal(validateSearchEvidence(searchProof('search-duplicates')).acceptedIds[0],'candidate-8');
  for(const mutate of [
    p=>p.extractions.shift(),p=>p.extractions.reverse(),p=>p.before.pop(),
    p=>{p.after[8]={...p.after[8],name:'other'};},
    p=>{p.operations.find(o=>o.action.startsWith('search-batches/')).candidateIds.shift();}
  ]){const proof=searchProof('search-duplicates');mutate(proof);assert.throws(()=>validateSearchEvidence(proof));}
});
test('scenario stop aborts only its pending task; commands cannot create concurrent or out-of-order scenarios',async()=>{
  const scenario=createSearchScenarios({deviceId:randomUUID(),sessionId:randomUUID(),peer:{assertHealthy(){},setScenario(){}},cloud:{observer:{settled:async()=>{},operations:[]},
    db:{query:async()=>({rows:[]})},service:{create:async()=>({id:randomUUID()}),read:async()=>({status:'queued'})}}});
  assert.throws(()=>scenario.run('search-duplicates'),/SEARCH_PRIMARY_REQUIRED/);
  assert.throws(()=>scenario.run('other'),/INVALID_SEARCH_COMMAND/);
  const flight=scenario.run('search');assert.equal(scenario.run('search'),flight);
  assert.throws(()=>scenario.run('search-duplicates'),/SEARCH_ALREADY_RUNNING/);
  const failure=assert.rejects(flight,/SEARCH_CANCELLED/);await scenario.stop();await failure;await scenario.stop();
});

test('checkpoint requires observed ready, persisted heartbeat and HTTP 200 for exactly the same live session',()=>{
  const observer=new CheckpointObserver(),a={deviceId:randomUUID(),sessionId:randomUUID()},b={...a,sessionId:randomUUID()};
  const heartbeat=ctx=>observer.heartbeat(ctx,{device_id:ctx.deviceId,session_id:ctx.sessionId,last_seen_at:new Date()});
  observer.connected(a);heartbeat(a);observer.http(a,200);
  assert.equal(observer.checkpoint(a.deviceId,a.sessionId),false,'heartbeat cannot substitute actual ready event');
  observer.outgoing(a,'runtime:ready',{sessionId:b.sessionId});
  assert.equal(observer.checkpoint(a.deviceId,a.sessionId),false,'mismatched ready must fail');
  observer.outgoing(a,'runtime:ready',{sessionId:a.sessionId});
  assert.equal(observer.checkpoint(a.deviceId,a.sessionId),true);
  observer.connected(b);observer.outgoing(b,'runtime:ready',{sessionId:b.sessionId});heartbeat(b);observer.http(b,401);
  assert.equal(observer.checkpoint(b.deviceId,b.sessionId),false,'provisioning HTTP cannot approve continuous session');
  observer.http(b,200);assert.equal(observer.checkpoint(b.deviceId,b.sessionId),true);
  assert.equal(observer.checkpoint(randomUUID(),b.sessionId),false,'other device must fail');
  observer.disconnected(b);assert.equal(observer.checkpoint(b.deviceId,b.sessionId),false);
  observer.connected(b);observer.heartbeat(b,{device_id:b.deviceId,session_id:b.sessionId,last_seen_at:new Date(0)});
  assert.equal(observer.checkpoint(b.deviceId,b.sessionId),false,'stale presence must fail');
});

test('temporary-root and PostgreSQL-parent guards refuse outside paths and junctions',()=>{
  const exact=path.join(os.tmpdir(),'leadhunt-stage8-installed-'+randomUUID());fs.mkdirSync(exact);
  const outside=fs.mkdtempSync(path.join(os.tmpdir(),'other-fixture-'));
  try {
    assert.equal(safeRoot(exact),path.resolve(exact));assert.equal(postgresParent(exact),path.resolve(exact));
    assert.throws(()=>safeRoot(outside),{code:'UNSAFE_SMOKE_ROOT'});
    assert.throws(()=>postgresParent(outside));assert.throws(()=>safeRoot(os.tmpdir()));
    const junction=path.join(os.tmpdir(),'leadhunt-stage8-installed-'+randomUUID());
    fs.symlinkSync(outside,junction,process.platform==='win32'?'junction':'dir');
    try{assert.throws(()=>safeRoot(junction));assert.throws(()=>postgresParent(junction));}finally{fs.unlinkSync(junction);}
  }finally{removeRoot(exact);fs.rmdirSync(outside);}
});

function fakeDriver({normal=[100],badNormalDuplicate=false,badTestDuplicate=false,coexist=true}={}){
  const calls=[];let next=200;
  const driver={calls,normalPids:async()=>normal,launch(_args=[],isNormal=false){const child={pid:next++,isNormal,live:!isNormal};calls.push(['launch',child]);return child;},
    alive:child=>child.live,visible:async()=>{if(!coexist)throw new SmokeError('NORMAL_TEST_COEXISTENCE_BLOCKED');return true;},
    exited:async(child,code)=>{if(child.isNormal&&badNormalDuplicate||!child.isNormal&&badTestDuplicate)throw new SmokeError(code);child.live=false;},
    shutdown:async child=>{assert.equal(child.isNormal,false,'never stop normal profile');calls.push(['shutdown',child]);child.live=false;}};
  return driver;
}
test('single-instance preflight explicitly verifies coexistence and both duplicate profiles',async()=>{
  const driver=fakeDriver();const proof=await singleInstancePreflight(driver);
  assert.deepEqual(proof,{normalPid:100,coexistence:true,normalDuplicateBlocked:true,testDuplicateBlocked:true});
  assert.equal(driver.calls.filter(([type])=>type==='shutdown').length,1);
});
test('single-instance failures stop before provisioning without relaxing or terminating the normal profile',async()=>{
  for(const [options,code] of [[{normal:[]},'OPEN_ONE_NORMAL_AGENT_FIRST'],[{coexist:false},'NORMAL_TEST_COEXISTENCE_BLOCKED'],[{badNormalDuplicate:true},'NORMAL_SINGLE_INSTANCE_BLOCKED'],[{badTestDuplicate:true},'TEST_SINGLE_INSTANCE_BLOCKED']]){
    const driver=fakeDriver(options);await assert.rejects(singleInstancePreflight(driver),{code});
    assert.ok(driver.calls.filter(([type])=>type==='shutdown').every(([,child])=>!child.isNormal));
  }
});

test('startup cancellation occurs before any installed-profile or fixture access',async()=>{
  const cancellation=new AbortController();cancellation.abort();
  await assert.rejects(startInstalledSmoke({signal:cancellation.signal}),{code:'SMOKE_CANCELLED'});
});

test('credential is delivered only through a one-use named pipe, never launch arguments; failure closes the pipe', {skip:process.platform!=='win32'},async()=>{
  const net=require('node:net'),credential=require('node:crypto').randomBytes(32).toString('base64url');let received;
  const driver={launch(args){
    assert.equal(args[0],'--provision-device');assert.ok(!JSON.stringify(args).includes(credential));
    const id=args[1].slice('--credential-pipe='.length);assert.match(id,/^[0-9a-f-]{36}$/);
    const socket=net.connect('\\\\.\\pipe\\LeadHunt.Agent.Provision.'+id);
    received=new Promise((resolve,reject)=>{let data='';socket.on('data',chunk=>data+=chunk);socket.once('end',()=>resolve(JSON.parse(data)));socket.once('error',reject);});return {};
  },async exited(){const value=await received;assert.equal(value.credential,credential);assert.equal(value.apiOrigin,'http://127.0.0.1:43210');}};
  await provisionPipe(driver,{credential,origin:'http://127.0.0.1:43210'});
  let failedPath;
  const failed={launch(args){failedPath='\\\\.\\pipe\\LeadHunt.Agent.Provision.'+args[1].slice('--credential-pipe='.length);return {};},async exited(){throw new SmokeError('AGENT_EXIT_FAILED');}};
  await assert.rejects(provisionPipe(failed,{credential,origin:'http://127.0.0.1:43210'}),{code:'PROVISION_FAILED'});
  await new Promise((resolve,reject)=>{const socket=net.connect(failedPath);socket.once('connect',()=>{socket.destroy();reject(new Error('pipe remained open'));});socket.once('error',()=>resolve());});
});
