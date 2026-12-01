require('./safeTestEnvironment');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function check(value,code){if(!value)throw new Error(code);}

// Only fixture identifiers/counters leave this helper. No headers, raw payloads
// or credentials are retained. Production services remain the only writers.
function validateSearchEvidence({kind,deviceId,sessionId,job,attempts,receipts,operations,extractions,candidates,before,after,available}){
  const expectedIds=candidates.map(c=>c.name),ops=operations.filter(o=>o.jobId===job.id);
  check(ops.length>0&&ops.every(o=>o.deviceId===deviceId&&o.sessionId===sessionId),'SEARCH_SESSION_MISMATCH');
  check(attempts.length===1,'SEARCH_ATTEMPT_COUNT');const attempt=attempts[0];
  check(attempt.device_id===deviceId&&attempt.consumer_session_id===sessionId&&attempt.status==='completed','SEARCH_ATTEMPT_MISMATCH');
  check(ops.every(o=>o.attemptId===attempt.id),'SEARCH_ATTEMPT_MISMATCH');
  const one=action=>{const row=ops.find(o=>o.action===action&&o.status===200);check(row,'SEARCH_MISSING_'+action.toUpperCase());return row;};
  const claim=one('claim'),start=one('start'),context=one('context'),complete=one('complete');
  check(claim.at<=start.at&&start.at<=context.at&&context.at<=complete.at,'SEARCH_ORDER_INVALID');
  check(job.status==='completed'&&complete.jobStatus==='completed','SEARCH_NOT_COMPLETED');
  assert.deepEqual(extractions.map(e=>e.candidateId),expectedIds,'SEARCH_EXTRACTION_ORDER');
  assert.deepEqual(extractions.map(e=>e.index),expectedIds.map((_,i)=>i+1),'SEARCH_EXTRACTION_INDEX');
  const batches=ops.filter(o=>o.action.startsWith('search-batches/'));
  check(batches.length>0&&batches.every(o=>o.status===200&&o.bytes<=32768&&o.candidateIds.length<=32&&o.ordinal<8),'SEARCH_BATCH_INVALID');
  const unique=[];
  for(const batch of batches){const previous=unique.find(b=>b.ordinal===batch.ordinal);if(previous){assert.deepEqual(batch.candidateIds,previous.candidateIds,'SEARCH_REPLAY_CHANGED');assert.deepEqual(batch.receipt,previous.receipt,'SEARCH_RECEIPT_CHANGED');}else unique.push(batch);}
  assert.deepEqual(unique.map(b=>b.ordinal),unique.map((_,i)=>i),'SEARCH_BATCH_ORDER');
  assert.deepEqual(unique.flatMap(b=>b.candidateIds),expectedIds,'SEARCH_SUBMITTED_ORDER');
  check(expectedIds.length<=250&&unique.length<=8,'SEARCH_PROTOCOL_LIMIT');
  const saved=kind==='search'?33:1;
  check(job.result_summary?.processedCount===candidates.length&&job.result_summary?.savedCount===saved,'SEARCH_SUMMARY_MISMATCH');
  check(receipts.length===unique.length,'SEARCH_RECEIPT_COUNT');
  receipts.forEach((r,i)=>{
    check(r.ordinal===i&&r.status==='acknowledged'&&r.attempt_id===attempt.id&&r.effect_key===`search:${job.id}:batch:${i}`,'SEARCH_RECEIPT_MISMATCH');
    assert.deepEqual(r.result_summary,unique[i].receipt,'SEARCH_RECEIPT_NOT_PERSISTED');
  });
  check(after.length===candidates.length&&new Set(after.map(r=>r.phone)).size===after.length,'SEARCH_PERSISTENCE_MISMATCH');
  const accepted=after.filter(r=>!before.some(old=>old.id===r.id));
  check(accepted.length===saved,'SEARCH_ACCEPTED_COUNT');
  assert.deepEqual(accepted.map(r=>r.name).sort(),(kind==='search'?expectedIds:[expectedIds[8]]).slice().sort(),'SEARCH_ACCEPTED_IDENTITY');
  for(const old of before){const row=after.find(r=>r.id===old.id);assert.deepEqual(row,old,'SEARCH_DUPLICATE_CHANGED');}
  const renewals=ops.filter(o=>o.action==='renew'&&o.status===200);let previous=start.leasedUntil;
  for(const renew of renewals){check(Date.parse(renew.leasedUntil)>Date.parse(previous)&&renew.persistedLease===new Date(renew.leasedUntil).toISOString(),'SEARCH_LEASE_NOT_EXTENDED');previous=renew.leasedUntil;}
  if(kind==='search'){check(renewals.length>0,'SEARCH_RENEW_REQUIRED');check(complete.monotonicMs-start.monotonicMs>=25000,'SEARCH_DURATION_TOO_SHORT');check(extractions.every(e=>e.delayMs===1000&&e.waitedMs>=1000),'SEARCH_PACING_MISSING');assert.deepEqual(unique.map(b=>b.candidateIds.length),[32,1]);}
  return {jobId:job.id,attemptId:attempt.id,deviceId,sessionId,status:job.status,
    dispatch:available.some(e=>e.deviceId===deviceId&&e.sessionId===sessionId&&e.at<=claim.at)?'notification-observed-and-real-claim':'real-polling-claim',
    examinedOrder:expectedIds,submittedOrder:unique.flatMap(b=>b.candidateIds),acceptedIds:accepted.map(r=>r.name),
    duplicateIds:before.map(r=>r.name),processedCount:candidates.length,savedCount:saved,
    receipts:receipts.map(r=>({ordinal:r.ordinal,...r.result_summary})),renewals:renewals.map(r=>({leasedUntil:r.leasedUntil,persistedLease:r.persistedLease})),
    extractionWaitTotalMs:extractions.reduce((sum,e)=>sum+e.waitedMs,0),
    complete:{deviceId:complete.deviceId,sessionId:complete.sessionId,jobId:complete.jobId,attemptId:complete.attemptId,httpStatus:complete.status},durationMs:complete.monotonicMs-start.monotonicMs};
}

function createSearchScenarios({cloud,peer,deviceId,sessionId,write=()=>{},changed=()=>{},assertLive=()=>{}}){
  const states=new Map();let active=null,stopping=false;const flights=new Set();
  const status=()=>({active,scenarios:[...states.values()].map(s=>({kind:s.kind,jobId:s.jobId||null,status:s.status,evidence:s.evidence||null})),suiteConfirmed:states.get('search')?.status==='passed'&&states.get('search-duplicates')?.status==='passed'});
  async function allowedWork(){
    peer.assertHealthy();
    const jobs=(await cloud.db.query('SELECT id,type,status FROM public.jobs')).rows;
    const ids=[...states.values()].map(s=>s.jobId).filter(Boolean);
    // A create transaction may commit before service.create returns (notification).
    if(![...states.values()].some(s=>s.status==='creating'))check(jobs.every(j=>ids.includes(j.id)&&j.type==='search'),'UNEXPECTED_WORK');
    const attempts=(await cloud.db.query('SELECT job_id,device_id,consumer_session_id FROM public.job_attempts')).rows;
    check(attempts.length<=states.size&&attempts.every(a=>(ids.includes(a.job_id)||active&&states.get(active)?.status==='creating')&&a.device_id===deviceId&&a.consumer_session_id===sessionId),'UNEXPECTED_ATTEMPT');
    const effects=(await cloud.db.query('SELECT job_id,status FROM public.job_effects')).rows;
    check(effects.length<=3&&effects.every(e=>ids.includes(e.job_id)&&e.status==='acknowledged'),'UNEXPECTED_EFFECT');
    const expected=[...states.values()].flatMap(s=>s.candidates||[]);
    const leads=(await cloud.db.query('SELECT workspace_id,phone FROM public.leads')).rows;
    check(leads.every(l=>String(l.workspace_id)==='1'&&expected.some(c=>c.phone===l.phone)),'UNEXPECTED_RESULT');
    if(status().suiteConfirmed)check(jobs.length===2&&jobs.every(j=>j.status==='completed')&&attempts.length===2&&effects.length===3&&leads.length===42,'SEARCH_FINAL_COUNTS_CHANGED');
    return true;
  }
  async function execute(state){
    const {kind,candidates}=state;assertLive();peer.assertHealthy();
    if(kind==='search-duplicates')for(const c of candidates.slice(0,8))await cloud.db.query('INSERT INTO public.leads(workspace_id,name,phone) VALUES(1,$1,$2)',[c.name,c.phone]);
    const select=()=>cloud.db.query('SELECT id,name,phone FROM public.leads WHERE workspace_id=1 AND phone=ANY($1::text[]) ORDER BY phone',[candidates.map(c=>c.phone)]).then(r=>r.rows);
    const before=await select();check(before.length===(kind==='search'?0:8),'SEARCH_BASELINE_INVALID');
    const payload={niche:'Synthetic',location:'Synthetic',limit:kind==='search'?33:1,minRating:0,minReviews:0,websiteFilter:'any'};
    peer.setScenario({id:kind,candidates,url:'https://www.google.com.br/maps/search/'+encodeURIComponent(payload.niche+' em '+payload.location),extractionDelayMs:kind==='search'?1000:0});
    const job=await cloud.service.create({workspaceId:'1'},{type:'search',payload,idempotencyKey:state.key});
    state.jobId=job.id;state.status='running';write('[CHECKPOINT] SEARCH_JOB_CREATED '+job.id);changed();
    const seen=new Set(),deadline=performance.now()+150000;
    while(performance.now()<deadline){
      check(!stopping,'SEARCH_CANCELLED');assertLive();peer.assertHealthy();await cloud.observer.settled();
      const ops=cloud.observer.operations.filter(o=>o.jobId===job.id&&o.status===200);
      for(const op of ops){const checkpoint=({claim:'SEARCH_CLAIMED',start:'SEARCH_STARTED',context:'SEARCH_CONTEXT_CONFIRMED',renew:'SEARCH_RENEW_CONFIRMED'})[op.action]||(op.action.startsWith('search-batches/')?'SEARCH_BATCH_RECEIPT_CONFIRMED':null);
        const key=checkpoint+':'+(op.ordinal??'');if(checkpoint&&!seen.has(key)){
          if(op.action==='renew'){const start=ops.find(o=>o.action==='start');if(!start||Date.parse(op.leasedUntil)<=Date.parse(start.leasedUntil)||op.persistedLease!==new Date(op.leasedUntil).toISOString())continue;}
          seen.add(key);write('[CHECKPOINT] '+checkpoint+' '+JSON.stringify({jobId:job.id,attemptId:op.attemptId,deviceId:op.deviceId,sessionId:op.sessionId,...(op.ordinal!==undefined?{ordinal:op.ordinal,receipt:op.receipt}:{})}));changed();}}
      const current=await cloud.service.read({workspaceId:'1'},job.id);
      if(['failed','cancelled'].includes(current.status))throw new Error('SEARCH_TERMINAL_FAILURE');
      if(current.status==='completed'){
        await cloud.observer.settled();
        const attempts=(await cloud.db.query('SELECT * FROM public.job_attempts WHERE workspace_id=1 AND job_id=$1',[job.id])).rows;
        const receipts=(await cloud.db.query('SELECT * FROM public.job_effects WHERE workspace_id=1 AND job_id=$1 ORDER BY ordinal',[job.id])).rows;
        state.evidence=validateSearchEvidence({kind,deviceId,sessionId,job:current,attempts,receipts,operations:cloud.observer.operations,
          extractions:peer.extractions.filter(e=>e.scenarioId===kind),candidates,before,after:await select(),available:cloud.observer.available});
        state.status='passed';write('[CHECKPOINT] SEARCH_COMPLETED '+JSON.stringify(state.evidence));changed();return state.evidence;
      }
      const start=ops.find(o=>o.action==='start');if(kind==='search'&&start&&performance.now()-start.monotonicMs>40000)check(ops.some(o=>o.action==='renew'&&o.persistedLease),'SEARCH_RENEW_REQUIRED');
      await pause(200);
    }throw new Error('SEARCH_TIMEOUT');
  }
  function run(kind){
    check(['search','search-duplicates'].includes(kind),'INVALID_SEARCH_COMMAND');check(!stopping,'SEARCH_CANCELLED');
    if(states.has(kind))return states.get(kind).flight;
    check(!active,'SEARCH_ALREADY_RUNNING');if(kind==='search-duplicates')check(states.get('search')?.status==='passed','SEARCH_PRIMARY_REQUIRED');
    const count=kind==='search'?33:9,offset=kind==='search'?0:100;
    const candidates=Array.from({length:count},(_,i)=>({name:`fixture-${kind}-${i+1}`,phone:'55119'+String(10000000+offset+i).padStart(8,'0'),hasWebsite:false,niche:'Synthetic',rating:4,neighborhood:'Fixture',reviewsCount:1}));
    const state={kind,key:randomUUID(),status:'creating',candidates};states.set(kind,state);active=kind;
    const flight=execute(state).catch(error=>{state.status='failed';state.error=/^[A-Z_]+$/.test(error.message)?error.message:'SEARCH_ASSERTION_FAILED';throw new Error(state.error);}).finally(()=>{active=null;flights.delete(flight);if(status().suiteConfirmed)write('[CHECKPOINT] SEARCH_SUITE_CONFIRMED; WAITING');changed();});
    state.flight=flight;flights.add(flight);return flight;
  }
  async function stop(){stopping=true;await Promise.allSettled([...flights]);}
  return {run,status,allowedWork,stop};
}
module.exports={createSearchScenarios,validateSearchEvidence};
