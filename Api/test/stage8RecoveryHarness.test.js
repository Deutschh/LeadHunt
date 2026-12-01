require('./helpers/safeTestEnvironment');
const test=require('node:test'),assert=require('node:assert/strict'),http=require('node:http'),net=require('node:net');
const {WebSocketServer,WebSocket}=require('ws');
const {HeldCalls,ensureRecoveryLoop}=require('./helpers/stage8RecoveryControl');
const {startFaultGateway,fixedUpstream,allowedPath}=require('./helpers/stage8FaultGateway');
const {validateRecoveryEvidence,createRecoveryScenarios}=require('./helpers/stage8RecoveryScenario');
const {randomUUID}=require('node:crypto');
const tick=()=>new Promise(resolve=>setImmediate(resolve));

test('gateway has one fixed loopback upstream, blocks HTTP/polling/upgrades and destroys existing sockets',async t=>{
  for(const invalid of ['https://127.0.0.1:1234','http://example.test:1234','http://localhost:1234','http://127.0.0.1:1234/path','http://a:b@127.0.0.1:1234'])assert.throws(()=>fixedUpstream(invalid));
  for(const invalid of ['http://example.test/api/agent/runtime','//example.test/','/foo/../api/agent/runtime','/admin','/api/agent/../../admin','/api/agent/runtime?upstream=http://example.test'])assert.equal(allowedPath(invalid),false);
  let requests=0;const upstream=http.createServer((req,res)=>{requests++;res.setHeader('Content-Type','application/json');res.end('{"ok":true}');});
  const wss=new WebSocketServer({server:upstream});wss.on('connection',socket=>socket.on('message',data=>socket.send(data)));
  await new Promise(resolve=>upstream.listen(0,'127.0.0.1',resolve));
  const gateway=await startFaultGateway(`http://127.0.0.1:${upstream.address().port}`);
  t.after(async()=>{await gateway.close();for(const socket of wss.clients)socket.terminate();await new Promise(resolve=>wss.close(resolve));await new Promise(resolve=>upstream.close(resolve));});
  assert.equal((await fetch(gateway.origin+'/api/agent/runtime')).status,200);
  const socket=new WebSocket(gateway.origin.replace('http:','ws:')+'/socket.io/?EIO=4&transport=websocket');
  await new Promise((resolve,reject)=>{socket.once('open',resolve);socket.once('error',reject);});
  const echoed=new Promise(resolve=>socket.once('message',data=>resolve(data.toString())));socket.send('fixture');assert.equal(await echoed,'fixture');
  const closed=new Promise(resolve=>socket.once('close',resolve));gateway.cut();await closed;
  const baseline=requests;
  for(const endpoint of ['/api/agent/runtime','/socket.io/?EIO=4&transport=polling'])await assert.rejects(new Promise((resolve,reject)=>{http.get(gateway.origin+endpoint,{agent:false},resolve).once('error',reject);}));
  const blocked=new WebSocket(gateway.origin.replace('http:','ws:')+'/socket.io/?EIO=4&transport=websocket');await new Promise(resolve=>blocked.once('error',resolve));
  assert.equal(requests,baseline);assert.ok(gateway.status().blockedHttp>=2&&gateway.status().blockedUpgrades>=1);
  assert.doesNotMatch(JSON.stringify(gateway.status()),/authorization|cookie|deviceToken/i);
  gateway.restore();assert.equal((await fetch(gateway.origin+'/api/agent/runtime')).status,200);
  await gateway.close();await gateway.close();assert.throws(()=>gateway.restore(),/GATEWAY_STOPPING/);
});

function recoveryProof(kind='c'){
  const deviceId=randomUUID(),oldSessionId=randomUUID(),newSessionId=randomUUID(),id=randomUUID(),old=randomUUID(),fresh=randomUUID();
  const candidates=Array.from({length:33},(_,i)=>'candidate-'+i),base={jobId:id,deviceId,status:200};
  const receiptSizes=kind==='b'?[32,32,1]:[32,1],saved=kind==='b'?[32,0,1]:[32,1];
  const receipts=receiptSizes.map((n,i)=>({id:randomUUID(),ordinal:i,attempt_id:kind==='c'||kind==='b'&&i===0?old:fresh,effect_key:`search:${id}:batch:${i}`,status:'acknowledged',result_summary:{processedCount:n,savedCount:saved[i],outcome:'applied'}}));
  const oldOps=['claim','start','context'].map((action,i)=>({...base,action,sessionId:oldSessionId,attemptId:old,at:i+1}));
  const newOps=['claim','start','context','complete'].map((action,i)=>({...base,action,sessionId:newSessionId,attemptId:fresh,at:1000+i,contextProgress:{nextBatchOrdinal:kind==='a'?0:kind==='b'?1:2,processedCount:kind==='a'?0:kind==='b'?32:33,savedCount:kind==='a'?0:kind==='b'?32:33}}));
  return {kind,deviceId,oldSessionId,newSessionId,job:{id,status:'completed',current_attempt_id:fresh,available_at:'2030-01-01T00:02:05Z',result_summary:{savedCount:33,processedCount:kind==='b'?65:33}},
    attempts:[{id:old,device_id:deviceId,consumer_session_id:oldSessionId,status:'expired',error_code:'LEASE_EXPIRED',leased_until:'2030-01-01T00:01:30Z'},
      {id:fresh,device_id:deviceId,consumer_session_id:newSessionId,status:'completed',leased_at:'2030-01-01T00:02:05Z',leased_until:'2030-01-01T00:03:35Z'}],
    receipts,leads:candidates.map(name=>({name})),operations:[...oldOps,...newOps],staleAt:50,
    beforeReceipts:structuredClone(receipts.slice(0,kind==='a'?0:kind==='b'?1:2)),candidateIds:candidates,
    delta:{createdTargets:0,searches:0,extractionRequests:0,extractions:0,newBatchRequests:0,newReceipts:0,submittedCandidates:0},
    staleCalls:(kind==='a'?['renew']:kind==='c'?['heartbeat','complete']:[]).map(action=>({action,deviceId,sessionId:oldSessionId,jobId:id,attemptId:old,state:'rejected',errorCode:action==='heartbeat'?'STALE_SESSION':'DEVICE_OFFLINE'})),
    events:[{name:'lease expired',attemptId:old},{name:'retry scheduled',attemptId:old,updatedAt:'2030-01-01T00:01:35Z'}]};
}
test('A/B/C proof accepts independent history and rejects wrong identities, changed receipt and skipped real backoff',()=>{
  for(const kind of ['a','b','c'])assert.equal(validateRecoveryEvidence(recoveryProof(kind)).leadCount,33);
  for(const mutate of [
    f=>{f.newSessionId=f.oldSessionId;},f=>{f.attempts[1].consumer_session_id=f.oldSessionId;},
    f=>{f.operations.find(o=>o.action==='complete').attemptId=f.attempts[0].id;},
    f=>{f.receipts[0].id=randomUUID();},f=>{f.leads.push(f.leads[0]);},
    f=>{f.job.available_at='2030-01-01T00:01:35Z';},
    f=>{f.staleCalls[0].state='fulfilled';},f=>{f.staleCalls[0].sessionId=f.newSessionId;}
  ]){const proof=recoveryProof();mutate(proof);assert.throws(()=>validateRecoveryEvidence(proof));}
});
test('C fails for any new extraction, target, navigation, candidate, batch or receipt, even if no lead was inserted',()=>{
  for(const key of ['createdTargets','searches','extractionRequests','extractions','newBatchRequests','newReceipts','submittedCandidates']){const proof=recoveryProof();proof.delta[key]=1;assert.throws(()=>validateRecoveryEvidence(proof),/RECOVERY_C_REPEATED_SEARCH/);}
});

test('monitor uses a consistent snapshot when a legitimate create/claim commits during status, and still rejects unrelated work',async()=>{
  const deviceId=randomUUID(),sessionId=randomUUID(),jobId=randomUUID();let releaseRead,finishCreate,reads=0;
  let current={jobs:[],attempts:[],effects:[],leads:[]};
  const loop={status:()=>({failures:0}),stop:async()=>{}};
  const cloud={recoveryLoop:loop,ensureRecovery:()=>loop,gateway:{cut(){}},faults:{drain:async()=>{},pending:new Set()},
    observer:{checkpoint:()=>true,operations:[]},
    db:{query(sql){reads++;const before=structuredClone(current);if(reads===1)return new Promise(resolve=>{releaseRead=()=>resolve({rows:sql.includes('jsonb_agg')?[before]:before.jobs});});
      if(sql.includes('jsonb_agg'))return Promise.resolve({rows:[structuredClone(current)]});
      return Promise.resolve({rows:sql.includes('job_attempts')?current.attempts:sql.includes('job_effects')?current.effects:current.leads});}},
    service:{create(ctx,input){current={jobs:[{id:jobId,workspace_id:1,type:'search',idempotency_key:input.idempotencyKey}],attempts:[{job_id:jobId,device_id:deviceId}],effects:[],leads:[]};return new Promise(resolve=>{finishCreate=()=>resolve({id:jobId});});}}};
  const scenario=createRecoveryScenarios({cloud,peer:{assertHealthy(){},setScenario(){},cancelPending(){}},deviceId,sessionId});
  const checking=scenario.allowedWork(),flight=scenario.run('a'),cancelled=assert.rejects(flight,/RECOVERY_CANCELLED/);
  try{releaseRead();await checking;assert.equal(reads,1);
    assert.equal(await scenario.allowedWork(),true);
    current.jobs.push({id:randomUUID(),workspace_id:1,type:'search',idempotency_key:randomUUID()});
    await assert.rejects(scenario.allowedWork(),/UNEXPECTED_WORK/);
  }finally{finishCreate();await scenario.stop();await cancelled;}
});

test('exactly one recovery timer per fixture/service, real 5000ms schedule, no overlap and stop drains',async()=>{
  let callback,created=0,removed=0,release;
  const service={recover:()=>new Promise(resolve=>{release=resolve;})};
  const options={schedule(fn,ms){assert.equal(ms,5000);created++;callback=fn;return {};},unschedule(){removed++;}};
  const loop=ensureRecoveryLoop(service,options);assert.equal(ensureRecoveryLoop(service,options),loop);assert.equal(created,1);
  callback();await tick();callback();assert.equal(loop.status().inFlight,1);assert.equal(loop.status().overlapSkips,1);
  let stopped=false;const stopping=loop.stop().then(()=>{stopped=true;});await tick();assert.equal(stopped,false);release();await stopping;
  callback();await loop.stop();assert.equal(removed,1);assert.equal(loop.status().ticks,1);assert.equal(loop.status().inFlight,0);
});

test('held real calls release once and reject through the original delegate; duplicate calls cannot bypass',async()=>{
  const calls=new HeldCalls(),ctx={deviceId:'fixture-device',sessionId:'old'},held=calls.arm('renew',ctx);let entered=0;
  const operation=calls.run('renew',ctx,{jobId:'job',attemptId:'attempt'},async()=>{entered++;throw Object.assign(new Error('stale'),{code:'DEVICE_OFFLINE'});});
  const rejected=assert.rejects(operation,{code:'DEVICE_OFFLINE'});await held.entered;
  await assert.rejects(calls.run('renew',ctx,{},()=>{entered++;}),{code:'HARNESS_CALL_HELD'});assert.equal(entered,0);
  held.release();assert.throws(()=>held.release(),/CALL_NOT_HELD/);await rejected;assert.equal((await held.settled).state,'rejected');assert.equal(entered,1);
  await calls.drain();assert.equal(calls.pending.size,0);assert.equal(calls.evidence()[0].errorCode,'DEVICE_OFFLINE');
});

test('cleanup cancels armed/held calls and drains delegates already running before services can close',async()=>{
  const calls=new HeldCalls(),ctx={deviceId:'device',sessionId:'session'},held=calls.arm('complete',ctx),armed=calls.arm('heartbeat',ctx);let invoked=0,release;
  const operation=calls.run('complete',ctx,{},()=>{invoked++;});const cancelled=assert.rejects(operation,{code:'HARNESS_CALL_CANCELLED'});await held.entered;
  const running=calls.run('renew',ctx,{},()=>new Promise(resolve=>{release=resolve;}));
  let drained=false;const draining=calls.drain().then(()=>{drained=true;});await tick();assert.equal(drained,false);assert.equal(invoked,0);
  assert.equal((await held.settled).state,'cancelled');assert.equal((await armed.settled).state,'cancelled');release();await running;await draining;await cancelled;
  assert.equal(calls.pending.size,0);await calls.drain();await assert.rejects(calls.run('renew',ctx,{},()=>{invoked++;}),{code:'HARNESS_CALL_CANCELLED'});assert.equal(invoked,0);
});

test('cancel racing release cannot invoke a held delegate after drain begins',async()=>{
  const calls=new HeldCalls(),ctx={deviceId:'device',sessionId:'session'},held=calls.arm('complete',ctx);let invoked=0;
  const task=calls.run('complete',ctx,{},()=>{invoked++;});const failure=assert.rejects(task,{code:'HARNESS_CALL_CANCELLED'});await held.entered;held.release();await calls.drain();await failure;assert.equal(invoked,0);
});
