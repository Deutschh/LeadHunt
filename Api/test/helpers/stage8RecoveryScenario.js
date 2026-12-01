require('./safeTestEnvironment');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function check(value,code){if(!value)throw new Error(code);}
const expected={a:{receipts:2,processed:33},b:{receipts:3,processed:65},c:{receipts:2,processed:33}};

function validateRecoveryEvidence(f){
  const {kind,deviceId,oldSessionId,newSessionId,job,attempts,receipts,leads,operations,staleAt,beforeReceipts,delta,staleCalls,events}=f;
  check(expected[kind]&&oldSessionId!==newSessionId,'RECOVERY_SESSION_INVALID');
  check(attempts.length===2,'RECOVERY_ATTEMPT_COUNT');const [old,fresh]=attempts;
  check(old.device_id===deviceId&&fresh.device_id===deviceId&&old.consumer_session_id===oldSessionId&&fresh.consumer_session_id===newSessionId,'RECOVERY_ATTEMPT_IDENTITY');
  check(old.status==='expired'&&old.error_code==='LEASE_EXPIRED'&&fresh.status==='completed','RECOVERY_ATTEMPT_STATE');
  check(job.status==='completed'&&job.current_attempt_id===fresh.id,'RECOVERY_NOT_COMPLETED');
  const expired=events.find(e=>e.name==='lease expired'&&e.attemptId===old.id),retry=events.find(e=>e.name==='retry scheduled'&&e.attemptId===old.id);
  check(expired&&retry,'RECOVERY_POLICY_NOT_OBSERVED');
  const backoff=Date.parse(job.available_at)-Date.parse(retry.updatedAt);
  check(backoff>=30000&&backoff<36000&&new Date(fresh.leased_at)>=new Date(job.available_at),'RECOVERY_BACKOFF_INVALID');
  const ops=operations.filter(o=>o.jobId===job.id),accepted=ops.filter(o=>o.status===200);
  check(!accepted.some(o=>o.sessionId===oldSessionId&&o.at>=staleAt),'OLD_SESSION_GRANTED_AUTHORITY');
  for(const action of ['claim','start','context','complete'])check(accepted.some(o=>o.action===action&&o.deviceId===deviceId&&o.sessionId===newSessionId&&o.attemptId===fresh.id),'RECOVERY_MISSING_'+action.toUpperCase());
  check(!accepted.some(o=>o.sessionId===newSessionId&&o.attemptId===old.id),'OLD_ATTEMPT_ADOPTED');
  check(receipts.length===expected[kind].receipts,'RECOVERY_RECEIPT_COUNT');
  receipts.forEach((r,i)=>check(r.ordinal===i&&r.status==='acknowledged'&&r.effect_key===`search:${job.id}:batch:${i}`&&r.attempt_id===(kind==='c'||kind==='b'&&i===0?old.id:fresh.id),'RECOVERY_RECEIPT_INVALID'));
  assert.deepEqual(receipts.slice(0,beforeReceipts.length),beforeReceipts,'CONFIRMED_RECEIPT_CHANGED');
  check(job.result_summary.savedCount===33&&job.result_summary.processedCount===expected[kind].processed,'RECOVERY_SUMMARY_INVALID');
  check(leads.length===33&&new Set(leads.map(l=>l.name)).size===33,'RECOVERY_DUPLICATED_RESULTS');
  assert.deepEqual(leads.map(l=>l.name).sort(),f.candidateIds.slice().sort(),'RECOVERY_RESULT_IDENTITY');
  const progress=accepted.find(o=>o.action==='context'&&o.attemptId===fresh.id)?.contextProgress;
  assert.deepEqual(progress,{nextBatchOrdinal:kind==='a'?0:kind==='b'?1:2,processedCount:kind==='a'?0:kind==='b'?32:33,savedCount:kind==='a'?0:kind==='b'?32:33},'RECOVERY_CONTEXT_INVALID');
  check(staleCalls.every(c=>c.deviceId===deviceId&&c.sessionId===oldSessionId&&(!c.jobId||c.jobId===job.id)&&(!c.attemptId||c.attemptId===old.id)&&c.state==='rejected'&&['DEVICE_OFFLINE','STALE_SESSION'].includes(c.errorCode)),'STALE_CALL_NOT_REJECTED');
  if(kind==='a')check(staleCalls.some(c=>c.action==='renew'),'OLD_RENEW_NOT_TESTED');
  if(kind==='c'){
    for(const key of ['createdTargets','searches','extractionRequests','extractions','newBatchRequests','newReceipts','submittedCandidates'])check(delta[key]===0,'RECOVERY_C_REPEATED_SEARCH');
    check(staleCalls.some(c=>c.action==='complete')&&staleCalls.some(c=>c.action==='heartbeat'),'RECOVERY_C_STALE_CALLS_MISSING');
  }
  const complete=accepted.find(o=>o.action==='complete'&&o.attemptId===fresh.id);
  return {kind,deviceId,oldSessionId,newSessionId,jobId:job.id,oldAttemptId:old.id,newAttemptId:fresh.id,
    jobStatus:job.status,oldAttemptStatus:old.status,newAttemptStatus:fresh.status,
    oldLeaseUntil:new Date(old.leased_until).toISOString(),newLeaseUntil:new Date(fresh.leased_until).toISOString(),availableAt:new Date(job.available_at).toISOString(),backoffMs:backoff,
    processedCount:job.result_summary.processedCount,savedCount:33,leadCount:leads.length,
    receipts:receipts.map(r=>({id:r.id,ordinal:r.ordinal,attemptId:r.attempt_id,...r.result_summary})),
    staleCalls,complete:{deviceId:complete.deviceId,sessionId:complete.sessionId,jobId:complete.jobId,attemptId:complete.attemptId,httpStatus:complete.status},
    ...(kind==='c'?{retryDelta:delta}:{})};
}

function createRecoveryScenarios({cloud,peer,deviceId,sessionId,restartTest,write=()=>{},assertProcess=()=>{},selection=['a','b','c'],signal}){
  check([['a'],['b'],['c'],['a','b','c']].some(order=>JSON.stringify(order)===JSON.stringify(selection)),'INVALID_RECOVERY_SELECTION');
  check(cloud.ensureRecovery()===cloud.recoveryLoop,'RECOVERY_LOOP_DUPLICATED');
  const states=new Map();let currentSessionId=sessionId,active=null,stopping=false;const flights=new Set();
  const rows=async(sql,params=[])=> (await cloud.db.query(sql,params)).rows;
  const status=()=>({active:active?.kind||null,currentSessionId,reaper:cloud.recoveryLoop.status(),suiteConfirmed:selection.every(k=>states.get(k)?.status==='passed'),scenarios:[...states.values()].map(s=>({kind:s.kind,phase:s.phase,status:s.status,jobId:s.jobId||null,evidence:s.evidence||null}))});
  function live(s){check(!stopping&&!signal?.aborted,'RECOVERY_CANCELLED');check(performance.now()<s.deadline,'RECOVERY_TIMEOUT');if(s.phase!=='TEST_AGENT_RESTARTING')assertProcess();if(peer.violations.length)write('[BLOCKED] CDP '+JSON.stringify(peer.violations));peer.assertHealthy();check(cloud.recoveryLoop.status().failures===0,'RECOVERY_LOOP_FAILED');}
  async function until(s,fn,{timeout=480000,code='RECOVERY_CHECKPOINT_TIMEOUT'}={}){const end=performance.now()+timeout;while(performance.now()<end){live(s);const result=await fn();if(result)return result;await sleep(100);}throw new Error(code);}
  function emit(s,phase,extra={}){s.phase=phase;write('[CHECKPOINT] '+phase+' '+JSON.stringify({kind:s.kind,deviceId,jobId:s.jobId,oldSessionId:s.oldSessionId,...extra}));}
  function cut(s){if(s.cutAt)return;s.cutAt=Date.now();cloud.gateway.cut();emit(s,'DISCONNECT_CONFIRMED');}
  async function presence(){return (await rows('SELECT session_id,connected,last_seen_at FROM public.worker_heartbeats WHERE workspace_id=1 AND device_id=$1',[deviceId]))[0];}
  const receiptRows=s=>rows('SELECT id,attempt_id,effect_key,ordinal,input_fingerprint,status,acknowledged_at,updated_at,result_summary FROM public.job_effects WHERE workspace_id=1 AND job_id=$1 ORDER BY ordinal',[s.jobId]);
  const attemptRows=s=>rows('SELECT * FROM public.job_attempts WHERE workspace_id=1 AND job_id=$1 ORDER BY attempt_number',[s.jobId]);
  const leadRows=s=>rows('SELECT id,name FROM public.leads WHERE workspace_id=1 AND name=ANY($1::text[]) ORDER BY name',[s.candidates.map(c=>c.name)]);
  async function reconnect(s){
    await until(s,async()=>{const h=await presence();return h?.session_id===s.oldSessionId&&!h.connected;},{timeout:15000,code:'OLD_SESSION_NOT_DISCONNECTED'});
    s.staleAt=Date.now();emit(s,'OLD_SESSION_STALE');s.beforeReceipts=await receiptRows(s);
    const expectedBefore=s.kind==='a'?0:s.kind==='b'?1:2;
    check(s.beforeReceipts.length===expectedBefore,'RECOVERY_CUT_POSITION_INVALID');
    const baselineLeads=await leadRows(s);check(baselineLeads.length===(s.kind==='a'?0:s.kind==='b'?32:33),'RECOVERY_CUT_RESULTS_INVALID');
    const beforeOld=(await attemptRows(s))[0];s.oldAttemptId=beforeOld.id;s.oldLease=beforeOld.leased_until;
    const offlineGateway=cloud.gateway.status(),offlineUntil=performance.now()+5000;
    await until(s,async()=>{assert.deepEqual(await receiptRows(s),s.beforeReceipts);assert.deepEqual(await leadRows(s),baselineLeads);return performance.now()>=offlineUntil;});
    const closedGateway=cloud.gateway.status();
    check(closedGateway.mode==='closed'&&closedGateway.httpForwarded===offlineGateway.httpForwarded&&closedGateway.upgradesForwarded===offlineGateway.upgradesForwarded,'OFFLINE_GATEWAY_FORWARDED');
    s.offlineProof={durationMs:Date.now()-s.staleAt,receiptCount:s.beforeReceipts.length,leadCount:baselineLeads.length,gateway:closedGateway};
    if(s.kind==='c'){
      s.cdpBaseline=peer.activity();emit(s,'TEST_AGENT_RESTARTING');s.restart=await restartTest();
    }
    assertProcess();emit(s,'RESTORING');cloud.gateway.restore();
    const next=await until(s,async()=>{const h=await presence();return h?.connected&&h.session_id!==s.oldSessionId?h:null;},{timeout:60000,code:'AGENT_NOT_RECONNECTED'});
    s.newSessionId=next.session_id;emit(s,'RECONNECTED',{newSessionId:s.newSessionId});
    await until(s,()=>cloud.observer.checkpoint(deviceId,s.newSessionId),{timeout:45000,code:'NEW_SESSION_NOT_READY'});
    currentSessionId=s.newSessionId;emit(s,'NEW_SESSION_READY',{newSessionId:s.newSessionId});
    const heartbeatBefore=cloud.observer.evidence(deviceId,s.newSessionId).heartbeatCount;
    for(const held of s.held){held.release();const terminal=await held.settled;check(terminal.state==='rejected'&&['DEVICE_OFFLINE','STALE_SESSION'].includes(terminal.errorCode),'OLD_CALL_GAINED_AUTHORITY');}
    if(s.kind==='a')check(new Date((await attemptRows(s))[0].leased_until).getTime()===new Date(s.oldLease).getTime(),'OLD_RENEW_EXTENDED_LEASE');
    if(s.kind==='c'){
      await until(s,()=>cloud.observer.evidence(deviceId,s.newSessionId).heartbeatCount>heartbeatBefore,{timeout:30000,code:'NEW_HEARTBEAT_LOST'});
      const h=await presence();check(h.connected&&h.session_id===s.newSessionId,'OLD_HEARTBEAT_REPLACED_NEW_SESSION');
    }
  }
  function cDelta(s,receipts){
    const now=peer.activity(),batchRequests=cloud.observer.operations.filter(o=>o.jobId===s.jobId&&o.sessionId===s.newSessionId&&o.action.startsWith('search-batches/'));
    return {...Object.fromEntries(['createdTargets','searches','extractionRequests','extractions'].map(k=>[k,now[k]-s.cdpBaseline[k]])),newBatchRequests:batchRequests.length,submittedCandidates:batchRequests.reduce((n,b)=>n+b.candidateIds.length,0),newReceipts:receipts.length-s.beforeReceipts.length};
  }
  async function execute(s){
    s.oldSessionId=currentSessionId;check(cloud.observer.checkpoint(deviceId,s.oldSessionId),'RECOVERY_SESSION_NOT_READY');
    peer.setScenario({id:s.kind,candidates:s.candidates,url:'https://www.google.com.br/maps/search/Synthetic%20em%20Synthetic',extractionDelayMs:1000,
      beforeExtract(activity){if(s.kind==='b'&&!s.cutAt&&activity.index===33){
        const batch=cloud.observer.operations.find(o=>o.jobId===s.jobId&&o.action==='search-batches/0'&&o.status===200);
        check(batch?.receipt?.savedCount===32,'FIRST_BATCH_NOT_CONFIRMED');emit(s,'RECOVERY_FIRST_BATCH_CONFIRMED',{ordinal:0});cut(s);
      }}});
    const job=await cloud.service.create({workspaceId:'1'},{type:'search',payload:{niche:'Synthetic',location:'Synthetic',limit:33,minRating:0,minReviews:0,websiteFilter:'any'},idempotencyKey:s.key});
    s.jobId=job.id;s.status='running';emit(s,'RECOVERY_JOB_CREATED');
    await until(s,()=>cloud.observer.operations.some(o=>o.jobId===s.jobId&&o.action==='context'&&o.status===200));
    const identity={deviceId,sessionId:s.oldSessionId,jobId:s.jobId};
    if(s.kind==='a'){
      const held=cloud.faults.arm('renew',identity);s.held.push(held);await held.entered;live(s);cut(s);
    }else if(s.kind==='b')await until(s,()=>s.cutAt);
    else{
      const complete=cloud.faults.arm('complete',identity);s.held.push(complete);await complete.entered;live(s);
      check((await receiptRows(s)).length===2&&(await leadRows(s)).length===33,'RECOVERY_C_NOT_PERSISTED');emit(s,'RECOVERY_FIRST_BATCH_CONFIRMED',{confirmedReceipts:2});
      const heartbeat=cloud.faults.arm('heartbeat',{deviceId,sessionId:s.oldSessionId});s.held.push(heartbeat);await heartbeat.entered;live(s);cut(s);
    }
    await reconnect(s);
    let expiredObserved=false,retryObserved=false;
    const completed=await until(s,async()=>{
      const attempts=await attemptRows(s),current=await cloud.service.read({workspaceId:'1'},s.jobId);
      if(attempts[0]?.status==='expired'&&!expiredObserved){expiredObserved=true;emit(s,'LEASE_EXPIRED',{oldAttemptId:s.oldAttemptId});emit(s,'RECOVERY_RECONCILED',{availableAt:current.available_at});}
      if(attempts.length===2&&!retryObserved){retryObserved=true;emit(s,'RETRY_CLAIMED',{newSessionId:s.newSessionId,newAttemptId:attempts[1].id});}
      check(attempts.length<=2&&!['failed','cancelled'].includes(current.status),'RECOVERY_TERMINAL_FAILURE');
      if(s.kind==='c'){const delta=cDelta(s,await receiptRows(s));check(Object.values(delta).every(n=>n===0),'RECOVERY_C_REPEATED_SEARCH');}
      const completeObserved=cloud.observer.operations.some(o=>o.jobId===s.jobId&&o.action==='complete'&&o.sessionId===s.newSessionId&&o.status===200);
      return current.status==='completed'&&completeObserved?{job:current,attempts}:null;
    });
    await cloud.observer.settled();const receipts=await receiptRows(s);
    const snapshots=cloud.observer.snapshots.filter(r=>r.sessionId===s.newSessionId);
    check(!snapshots.some(r=>r.active.some(a=>a.attemptId===s.oldAttemptId&&a.currentSession)),'OLD_ATTEMPT_ADOPTED');
    s.evidence=validateRecoveryEvidence({kind:s.kind,deviceId,oldSessionId:s.oldSessionId,newSessionId:s.newSessionId,...completed,receipts,leads:await leadRows(s),operations:cloud.observer.operations,
      staleAt:s.staleAt,beforeReceipts:s.beforeReceipts,delta:s.kind==='c'?cDelta(s,receipts):null,candidateIds:s.candidates.map(c=>c.name),events:cloud.observer.events.filter(e=>e.jobId===s.jobId),
      staleCalls:cloud.faults.evidence().filter(e=>e.sessionId===s.oldSessionId&&(!e.jobId||e.jobId===s.jobId))});
    s.evidence.newSessionReady=cloud.observer.evidence(deviceId,s.newSessionId);s.evidence.offline=s.offlineProof;if(s.restart)s.evidence.restart=s.restart;
    s.status='passed';emit(s,'RECOVERY_COMPLETED',{newSessionId:s.newSessionId,newAttemptId:s.evidence.newAttemptId});emit(s,'NO_DUPLICATION_CONFIRMED',{leadCount:33});write(JSON.stringify(s.evidence));return s.evidence;
  }
  function run(kind){
    check(selection.includes(kind),'INVALID_RECOVERY_COMMAND');check(!stopping,'RECOVERY_CANCELLED');if(states.has(kind))return states.get(kind).flight;
    check(!active,'RECOVERY_ALREADY_RUNNING');check(selection.slice(0,selection.indexOf(kind)).every(k=>states.get(k)?.status==='passed'),'RECOVERY_PREVIOUS_REQUIRED');
    const offset={a:1000,b:2000,c:3000}[kind],candidates=Array.from({length:33},(_,i)=>({name:`fixture-recovery-${kind}-${i+1}`,phone:'55119'+String(10000000+offset+i),hasWebsite:false,niche:'Synthetic',rating:4,neighborhood:'Fixture',reviewsCount:1}));
    const state={kind,candidates,key:randomUUID(),status:'creating',phase:'STARTING',deadline:performance.now()+480000,held:[]};states.set(kind,state);active=state;
    const flight=execute(state).catch(error=>{state.status='failed';state.error=/^[A-Z_]+$/.test(error.message)?error.message:'RECOVERY_ASSERTION_FAILED';throw new Error(state.error);}).finally(()=>{flights.delete(flight);active=null;if(status().suiteConfirmed)write('[CHECKPOINT] RECOVERY_SUITE_CONFIRMED; WAITING');});
    state.flight=flight;flights.add(flight);return flight;
  }
  async function allowedWork(){
    peer.assertHealthy();check(cloud.recoveryLoop.status().failures===0,'RECOVERY_LOOP_FAILED');
    // One MVCC snapshot: a job may be created/claimed while status is running.
    // Capture terminal expectations before the read, but include any scenario
    // registered during the read when validating the returned jobs.
    const finalExpected=status().suiteConfirmed;
    const [{jobs,attempts,effects,leads}]=await rows(`SELECT
      COALESCE((SELECT jsonb_agg(j) FROM (SELECT id,type,workspace_id,idempotency_key FROM public.jobs) j),'[]'::jsonb) AS jobs,
      COALESCE((SELECT jsonb_agg(a) FROM (SELECT job_id,device_id FROM public.job_attempts) a),'[]'::jsonb) AS attempts,
      COALESCE((SELECT jsonb_agg(e) FROM (SELECT job_id,status FROM public.job_effects) e),'[]'::jsonb) AS effects,
      COALESCE((SELECT jsonb_agg(l) FROM (SELECT name FROM public.leads) l),'[]'::jsonb) AS leads`);
    const keys=[...states.values()].map(s=>s.key);
    check(jobs.every(j=>String(j.workspace_id)==='1'&&j.type==='search'&&keys.includes(j.idempotency_key)),'UNEXPECTED_WORK');
    const ids=jobs.map(j=>j.id);
    check(attempts.every(a=>ids.includes(a.job_id)&&a.device_id===deviceId)&&ids.every(id=>attempts.filter(a=>a.job_id===id).length<=2),'UNEXPECTED_ATTEMPT');
    check(effects.every(e=>ids.includes(e.job_id)&&e.status==='acknowledged'),'UNEXPECTED_EFFECT');
    const names=[...states.values()].flatMap(s=>s.candidates.map(c=>c.name));check(leads.every(l=>names.includes(l.name)),'UNEXPECTED_RESULT');
    if(finalExpected){const n=selection.length;check(jobs.length===n&&attempts.length===2*n&&leads.length===33*n&&effects.length===selection.reduce((sum,k)=>sum+expected[k].receipts,0),'RECOVERY_FINAL_COUNTS_CHANGED');}
    return true;
  }
  async function stop(){stopping=true;cloud.gateway.cut();peer.cancelPending();await cloud.recoveryLoop.stop();await cloud.faults.drain();await Promise.allSettled([...flights]);check(cloud.faults.pending.size===0,'INSTRUMENTATION_NOT_DRAINED');}
  return {run,status,allowedWork,stop,sessionId:()=>currentSessionId};
}
module.exports={createRecoveryScenarios,validateRecoveryEvidence};
